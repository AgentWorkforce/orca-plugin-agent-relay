import { agentName } from './state.mjs';

const prefix = '[Agent Relay DM ';
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{7,127}$/;
const heartbeatInterval = 45_000;
const maxText = 12_000;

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
          if (needsAttention) problems.push(`Orca delivery unconfirmed for ${id}`);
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
      const messages = await this.relay.messages(registration, summary);
      let blocked = false;
      for (const message of messages) {
        if (this.stopping) return needsAttention;
        const result = blocked ? 'queued' : await this.deliver(id, registration.token, message);
        if (result !== 'admitted' && result !== 'ignored') blocked = true;
        if (result === 'unconfirmed') needsAttention = true;
        inbox.set(message.id, { ...message, text: message.text.slice(0, maxText), delivery: result });
        this.inboxes.set(id, [...inbox.values()]
          .sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1)
          .slice(0, 50));
      }
    }
    return needsAttention;
  }

  async deliver(id, token, message) {
    const { conversationId, id: messageId } = message;
    const key = `dm:${conversationId}`;
    const conversation = () => this.getSession(id).conversations[key];
    const save = (change) => this.update(id, (session) => {
      session.conversations[key] ??= { admittedThrough: null, pending: null };
      change(session.conversations[key]);
    });

    const previous = conversation();
    if (previous?.admittedThrough && BigInt(messageId) <= BigInt(previous.admittedThrough)) {
      await this.relay.acknowledge(token, messageId);
      return 'admitted';
    }
    if (!message.text.trim() || message.text.startsWith(prefix)) {
      // Ignore an empty DM or one containing a copy of the bridge's own envelope.
      await this.relay.acknowledge(token, messageId);
      return 'ignored';
    }
    const retry = previous?.pending;
    // Never issue a fresh send after losing its result. Orca can replay a receipt
    // if the CLI returned its request ID before stopping.
    if (retry && (retry.id !== messageId || !retry.request)) return 'unconfirmed';
    await save((current) => { current.pending = { id: messageId, request: retry?.request ?? null }; });
    try {
      await this.orca.deliver(id, formatMessage(message), retry?.request);
    } catch (error) {
      if (error.retryRequest && !retry) {
        await save((current) => { current.pending.request = error.retryRequest; });
      }
      return 'unconfirmed';
    }
    await save((current) => {
      current.admittedThrough = messageId;
      current.pending = null;
    });
    await this.relay.acknowledge(token, messageId);
    return 'admitted';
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
