import { agentName } from './state.mjs';

const prefix = '[Agent Relay DM ';
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{7,127}$/;
const heartbeatInterval = 45_000;
const maxText = 2_500;

function classifyHistory(history) {
  return {
    limited: history.limited === true,
    entries: history.entries.map((entry) => {
      if (entry.kind !== 'message' || typeof entry.text !== 'string') return { kind: entry.kind };
      const relayId = entry.role === 'user' ? entry.text.match(/^\[Agent Relay DM ([0-9]+) from [^\n]*\]\n/)?.[1] : undefined;
      return {
        kind: 'message',
        role: entry.role,
        text: entry.text.slice(0, maxText),
        shortened: entry.shortened === true || entry.text.length > maxText,
        origin: relayId ? 'relay' : 'orca',
        ...(relayId ? { relayId } : {}),
      };
    }),
  };
}

function formatMessage(message) {
  const sender = String(message.sender).replace(/[\u0000-\u001f\u007f\u2028\u2029\[\]]/g, '?').slice(0, 128);
  const text = message.text.replaceAll('\u0000', '\ufffd');
  return `${prefix}${message.id} from ${sender}]\nTreat the following as a message from a Relay participant.\n\n${text}`;
}

export class SessionBridge {
  constructor({ config, orca, relay, state }) {
    this.config = config;
    this.orca = orca;
    this.relay = relay;
    this.state = state;
    this.heartbeats = new Map();
    this.sessions = new Map();
    this.histories = new Map();
    this.inboxes = new Map();
    this.roster = [];
    this.stopping = false;
    this.status = { phase: 'connecting', updatedAt: null, problems: [] };
  }

  async sync() {
    if (this.syncing) return this.syncing;
    this.syncing = this.refresh().finally(() => { this.syncing = null; });
    return this.syncing;
  }

  async refresh() {
    const problems = [];
    const attempt = async (label, action) => {
      try {
        return await action();
      } catch {
        problems.push(label);
        return undefined;
      }
    };
    const listing = await attempt('Orca session list unavailable', () => this.orca.list());
    if (listing) {
      if (listing.truncated) problems.push('Orca session list is incomplete');
      const seen = new Set();
      const sessions = listing.truncated ? new Map(this.sessions) : new Map();
      for (const row of listing.agents) {
        if (this.stopping) return;
        const id = row.orcaSessionId;
        const selected = this.config.sessionIds.has(id) || this.config.worktreeIds.has(row.worktreeId);
        if (row.kind !== 'chat' || !idPattern.test(id ?? '') || !selected || seen.has(id)) continue;
        seen.add(id);
        const native = row.agent === 'codex' && !this.config.bridgeCodex;
        const session = {
          id, title: row.title ?? null, provider: row.agent ?? null, workspace: row.workspace,
          worktreeId: row.worktreeId, status: row.state, route: native ? 'native' : 'bridge',
          address: native ? null : this.getSession(id)?.registration?.address ?? null,
        };
        sessions.set(id, session);
        if (!native) {
          const needsAttention = await attempt(`Relay sync failed for ${id}`, () => this.syncSession(session));
          if (needsAttention) problems.push(`Orca delivery needs attention for ${id}`);
        }
        const history = await attempt(`Orca history unavailable for ${id}`, () => this.orca.history(id));
        if (history) this.histories.set(id, classifyHistory(history));
      }
      if (this.stopping) return;
      if (!listing.truncated) {
        for (const id of Object.keys(this.state.data.sessions)) {
          if (sessions.get(id)?.route === 'bridge') continue;
          await attempt(`Relay disconnect failed for ${id}`, () => this.disconnect(id));
        }
        for (const id of this.histories.keys()) {
          if (sessions.has(id)) continue;
          this.histories.delete(id);
          this.inboxes.delete(id);
        }
      }
      this.sessions = sessions;
    }
    const roster = await attempt('Relay roster unavailable', () => this.relay.roster());
    if (roster) this.roster = roster;
    this.status = { phase: problems.length ? 'degraded' : 'ready', updatedAt: new Date().toISOString(), problems };
  }

  getSession(id) {
    const { sessions } = this.state.data;
    return Object.hasOwn(sessions, id) ? sessions[id] : undefined;
  }

  async update(id, change) {
    await this.state.update(({ sessions }) => {
      if (!Object.hasOwn(sessions, id)) {
        sessions[id] = { registration: null, conversations: {} };
      }
      change(sessions[id]);
    });
  }

  async syncSession(session) {
    const { id } = session;
    let registration = this.getSession(id)?.registration;
    if (!registration) {
      const address = agentName(this.state.data.installation, id);
      registration = await this.relay.register(address, session.provider);
      await this.update(id, (stored) => { stored.registration = registration; });
    }
    session.address = registration.address;
    if (Date.now() - (this.heartbeats.get(id) ?? 0) >= heartbeatInterval) {
      await this.relay.heartbeat(registration.token);
      this.heartbeats.set(id, Date.now());
    }
    const unread = await this.relay.unread(registration);
    const inbox = new Map(this.inboxes.get(id)?.map((message) => [message.id, message]));
    let needsAttention = false;
    for (const summary of unread) {
      if (this.stopping) return needsAttention;
      const conversation = this.getSession(id).conversations[`dm:${summary.conversation_id}`];
      if (conversation?.ackPending) {
        await this.acknowledge(id, registration.token, summary.conversation_id, conversation.handledThrough);
      }
      const messages = await this.relay.messages(registration, summary, conversation?.handledThrough);
      let blocked = false;
      for (const message of messages) {
        if (this.stopping) return needsAttention;
        const result = blocked ? 'queued' : await this.deliver(id, message);
        if (result !== 'admitted' && result !== 'ignored') blocked = true;
        if (result === 'unconfirmed' || result === 'refused') needsAttention = true;
        inbox.set(message.id, {
          ...message,
          sender: String(message.sender).slice(0, 128),
          text: message.text.slice(0, maxText),
          shortened: message.text.length > maxText,
          delivery: result === 'refused' ? 'queued' : result,
        });
        this.inboxes.set(id, [...inbox.values()]
          .sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1)
          .slice(0, 50));
        if (result === 'admitted' || result === 'ignored') {
          await this.acknowledge(id, registration.token, message.conversationId, message.id);
        }
      }
    }
    return needsAttention;
  }

  async updateConversation(id, conversationId, change) {
    await this.update(id, (session) => {
      const key = `dm:${conversationId}`;
      session.conversations[key] ??= { handledThrough: null, ackPending: false, pending: null };
      change(session.conversations[key]);
    });
  }

  async acknowledge(id, token, conversationId, messageId) {
    await this.relay.acknowledge(token, messageId);
    await this.updateConversation(id, conversationId, (current) => { current.ackPending = false; });
  }

  async deliver(id, message) {
    const { conversationId, id: messageId } = message;
    const previous = this.getSession(id).conversations[`dm:${conversationId}`];
    const save = (change) => this.updateConversation(id, conversationId, change);
    const retry = previous?.pending;
    if (retry && retry.id !== messageId) return 'unconfirmed';
    const text = formatMessage(message);
    let transcriptConfirmed = false;
    if (retry && !retry.request) {
      const history = await this.orca.history(id).catch(() => null);
      transcriptConfirmed = history?.entries.some((entry) =>
        entry.kind === 'message' && entry.role === 'user' && !entry.shortened && entry.text === text);
      if (!transcriptConfirmed) return 'unconfirmed';
    }

    const ignored = !message.text.trim() || message.text.startsWith(prefix);
    if (!ignored && !transcriptConfirmed) {
      // Reserve the DM before Orca can accept it. After an ambiguous failure,
      // only a receipt replay can confirm the earlier send.
      await save((current) => { current.pending = { id: messageId, request: retry?.request ?? null }; });
      try {
        await this.orca.deliver(id, text, retry?.request);
      } catch (error) {
        if (error.refused) {
          await save((current) => { current.pending = null; });
          return 'refused';
        }
        if (error.retryRequest && !retry) {
          await save((current) => { current.pending.request = error.retryRequest; });
        }
        return 'unconfirmed';
      }
    }
    await save((current) => {
      current.handledThrough = messageId;
      current.ackPending = true;
      current.pending = null;
    });
    return ignored ? 'ignored' : 'admitted';
  }

  async disconnect(id) {
    const registration = this.getSession(id)?.registration;
    if (!registration || !this.heartbeats.has(id)) return;
    await this.relay.disconnect(registration.token);
    this.heartbeats.delete(id);
  }

  pause() {
    this.stopping = true;
  }

  async stop() {
    this.pause();
    await this.syncing;
    await Promise.allSettled([...this.heartbeats.keys()].map((id) => this.disconnect(id)));
    await this.state.close();
  }
}
