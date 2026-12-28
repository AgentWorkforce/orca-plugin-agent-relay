import { createHash } from 'node:crypto';
import { agentName } from './state.mjs';
import { MAX_RELAY_MESSAGE_LENGTH } from './protocol.ts';

const prefix = '[Agent Relay DM ';
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{7,127}$/;
const heartbeatInterval = 45_000;
const maxText = 2_500;
const maxAddress = 256;
const recentAcknowledgements = 512;

function classifyHistory(history) {
  const occurrences = new Map();
  return {
    limited: history.limited === true,
    entries: history.entries.map((entry) => {
      if (entry.kind !== 'message' || typeof entry.text !== 'string') return { kind: entry.kind };
      const relayId = entry.role === 'user' ? entry.text.match(/^\[Agent Relay DM ([0-9]+) from [^\n]*\]\n/)?.[1] : undefined;
      const identity = createHash('sha256').update(JSON.stringify([entry.role, entry.text])).digest('hex');
      const occurrence = (occurrences.get(identity) ?? 0) + 1;
      occurrences.set(identity, occurrence);
      return {
        kind: 'message',
        key: `${identity}-${occurrence}`,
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
    this.outboundSends = new Map();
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
          worktreeId: row.worktreeId, ...(typeof row.repo === 'string' ? { repo: row.repo } : {}), status: row.state, route: native ? 'native' : 'bridge',
          address: native ? null : this.getSession(id)?.registration?.address ?? null,
        };
        sessions.set(id, session);
        if (!native) {
          const needsAttention = await attempt(`Relay sync failed for ${id}`, () => this.syncSession(session));
          if (needsAttention) problems.push(`Orca delivery was declined for ${id}`);
          for (const [key, pending] of Object.entries(this.getSession(id)?.pending ?? {})) {
            problems.push(`Unconfirmed Relay DM ${pending.id} in channel ${key.slice(3)} for Orca session ${id}`);
          }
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
        sessions[id] = { registration: null, pending: {}, settled: {} };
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
    for (const [messageId, record] of Object.entries(this.getSession(id).settled)) {
      if (this.stopping) return false;
      if (!record.acked) await this.acknowledge(id, registration.token, messageId);
    }
    const messages = await this.relay.deliveries(registration);
    const inbox = new Map(this.inboxes.get(id)?.map((message) => [message.id, message]));
    const blocked = new Set();
    let refused = false;
    for (const message of messages) {
      if (this.stopping) break;
      const { conversationId } = message;
      const result = blocked.has(conversationId) ? 'queued' : await this.deliver(id, message);
      if (result === 'unconfirmed' || result === 'refused') blocked.add(conversationId);
      if (result === 'refused') refused = true;
      inbox.set(message.id, {
        ...message,
        sender: typeof message.sender === 'string' ? message.sender.slice(0, 128) : '',
        senderAddress: typeof message.sender === 'string' && message.sender.length <= maxAddress ? message.sender : null,
        text: message.text.slice(0, maxText),
        shortened: message.text.length > maxText,
        delivery: result === 'refused' ? 'queued' : result,
      });
      this.inboxes.set(id, [...inbox.values()]
        .sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1)
        .slice(0, 50));
      if (result === 'admitted' || result === 'ignored') {
        await this.acknowledge(id, registration.token, message.id);
      }
    }
    return refused;
  }

  async acknowledge(id, token, messageId) {
    if (this.getSession(id).settled[messageId].acked) return;
    try {
      await this.relay.acknowledge(token, messageId);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    await this.update(id, ({ settled }) => {
      settled[messageId].acked = Date.now();
      const acknowledged = Object.entries(settled).filter(([, delivery]) => delivery.acked);
      if (acknowledged.length > recentAcknowledgements) {
        acknowledged.sort(([, a], [, b]) => b.acked - a.acked);
        for (const [oldMessageId] of acknowledged.slice(recentAcknowledgements)) delete settled[oldMessageId];
      }
    });
  }

  async deliver(id, message) {
    const { conversationId, id: messageId } = message;
    const session = this.getSession(id);
    if (Object.hasOwn(session.settled, messageId)) return session.settled[messageId].status;

    const key = `dm:${conversationId}`;
    const retry = session.pending[key];
    if (retry && retry.id !== messageId) return 'queued';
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
      // only a receipt replay or an exact transcript match can confirm the send.
      await this.update(id, ({ pending }) => {
        pending[key] = { id: messageId, request: retry?.request ?? null };
      });
      try {
        await this.orca.deliver(id, text, retry?.request);
      } catch (error) {
        if (error.refused) {
          await this.update(id, ({ pending }) => { delete pending[key]; });
          return 'refused';
        }
        if (error.retryRequest && !retry) {
          await this.update(id, ({ pending }) => { pending[key].request = error.retryRequest; });
        }
        return 'unconfirmed';
      }
    }
    const result = ignored ? 'ignored' : 'admitted';
    await this.update(id, ({ pending, settled }) => {
      settled[messageId] = { status: result, acked: false };
      delete pending[key];
    });
    return result;
  }

  async send(input) {
    const { sessionId, recipient, text, requestId } = input ?? {};
    if (typeof sessionId !== 'string') {
      throw Object.assign(new Error('Missing Orca session ID'), { code: 'invalid_params' });
    }
    const session = this.sessions.get(sessionId);
    const registration = this.getSession(sessionId)?.registration;
    if (this.stopping || session?.route !== 'bridge' || !registration) {
      throw Object.assign(new Error('Select a registered Orca session'), { code: 'unavailable' });
    }
    if (typeof recipient !== 'string' || !recipient || recipient.length > maxAddress || recipient === registration.address ||
        typeof text !== 'string' || !text.trim() || text.length > MAX_RELAY_MESSAGE_LENGTH ||
        typeof requestId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(requestId)) {
      throw Object.assign(new Error('Invalid Relay message'), { code: 'invalid_params' });
    }
    const fingerprint = createHash('sha256').update(JSON.stringify([sessionId, recipient, text])).digest('hex');
    const previous = this.outboundSends.get(requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) {
        throw Object.assign(new Error('Request ID already used for a different Relay message'), { code: 'invalid_params' });
      }
      return previous.result;
    }
    const reachable = this.roster.some((entry) => entry.address === recipient) ||
      this.inboxes.get(sessionId)?.some((message) => message.senderAddress === recipient);
    if (!reachable) {
      throw Object.assign(new Error('Recipient is unavailable'), { code: 'not_found' });
    }
    // Relay can accept a DM before saving its replay receipt. One request ID
    // gets one POST from this worker, including when the receipt is lost.
    const result = this.relay.send(registration, { recipient, text, requestId });
    this.outboundSends.set(requestId, { fingerprint, result });
    return result;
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
