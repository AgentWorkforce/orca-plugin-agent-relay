const source = 'orca-agent-relay';
const pageSize = 100;

export function relayBase(raw) {
  const url = new URL(raw);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
    url.username || url.password || url.search || url.hash
  ) {
    throw new Error('Relay base URL must be HTTPS or loopback HTTP');
  }
  return url.href.replace(/\/+$/, '');
}

function array(value) {
  if (!Array.isArray(value)) {
    throw new Error('Invalid Relay collection');
  }
  return value;
}

export class RelayClient {
  constructor(base, workspaceKey) {
    this.base = relayBase(base);
    this.workspaceKey = workspaceKey;
  }

  async request(path, { token = this.workspaceKey, method = 'GET', body } = {}) {
    const response = await fetch(`${this.base}/v1${path}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 204) {
      return;
    }
    const payload = await response.json();
    if (!response.ok || payload?.ok !== true) {
      // The upstream error body can contain credentials or message text.
      throw new Error(`Relay request failed (HTTP ${response.status})`);
    }
    return payload.data;
  }

  async register(name, provider) {
    const registration = await this.request('/agents', {
      method: 'POST',
      body: { name, type: 'agent', auto_join_general: false, metadata: { source, provider } },
    });
    if (registration?.name !== name || typeof registration.id !== 'string' ||
        typeof registration.token !== 'string' || !registration.token) {
      throw new Error('Invalid Relay registration');
    }
    return { id: registration.id, address: name, token: registration.token };
  }

  async roster() {
    const agents = array(await this.request('/agents?status=all'));
    return agents.filter((agent) => agent?.metadata?.source === source).map((agent) => ({
      id: agent.id,
      address: agent.name,
      name: agent.name,
      status: agent.status,
      provider: typeof agent.metadata.provider === 'string' ? agent.metadata.provider.slice(0, 128) : null,
    }));
  }

  async heartbeat(token) {
    await this.request('/agents/heartbeat', { token, method: 'POST', body: {} });
  }

  async disconnect(token) {
    await this.request('/agents/disconnect', { token, method: 'POST', body: {} });
  }

  async unread(agent) {
    const inbox = await this.request('/inbox', { token: agent.token });
    return array(inbox?.unread_dms);
  }

  async messages(agent, summary, after) {
    const { conversation_id: conversationId } = summary;
    if (typeof conversationId !== 'string') {
      throw new Error('Invalid Relay inbox summary');
    }
    const messages = [];
    const highWater = summary.last_message?.id;
    if (!/^[0-9]{1,20}$/.test(highWater ?? '')) {
      throw new Error('Invalid Relay inbox watermark');
    }
    if (after && BigInt(after) >= BigInt(highWater)) return messages;

    // The engine reads unread counts and latest IDs separately. Walk the
    // ordered range from our own durable cursor so a new DM cannot hide an older one.
    let before = (BigInt(highWater) + 1n).toString().padStart(highWater.length, '0');
    for (;;) {
      const params = new URLSearchParams({ limit: String(pageSize), before });
      if (after) params.set('after', after);
      const page = array(await this.request(
        `/dm/${encodeURIComponent(conversationId)}/messages?${params}`, { token: agent.token },
      ));
      for (const message of page) {
        if (!/^[0-9]{1,20}$/.test(message.id ?? '') || BigInt(message.id) >= BigInt(before) ||
            (after && BigInt(message.id) <= BigInt(after)) ||
            typeof message.agent_id !== 'string' || typeof message.text !== 'string') {
          throw new Error('Invalid Relay DM page');
        }
        before = message.id;
        if (message.agent_id !== agent.id) {
          messages.push({ id: message.id, conversationId, sender: message.agent_name ?? '', text: message.text });
        }
      }
      if (page.length < pageSize) break;
    }
    return messages.reverse();
  }

  async acknowledge(token, id) {
    await this.request(`/messages/${encodeURIComponent(id)}/read`, { token, method: 'POST' });
  }
}
