const source = 'orca-agent-relay';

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

  async request(path, { token = this.workspaceKey, method = 'GET', body, idempotencyKey } = {}) {
    const response = await fetch(`${this.base}/v1${path}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${token}`,
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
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
      const error = new Error(`Relay request failed (HTTP ${response.status})`);
      error.status = response.status;
      throw error;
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

  async deliveries(agent) {
    // Relay's durable queue keeps individual deliveries pending until they are
    // acknowledged. Messages can commit out of order, so inbox cursors cannot
    // substitute for the queue.
    const pending = array(await this.request('/deliveries?limit=50', { token: agent.token }));
    return pending.filter((item) => item.reason === 'dm').map((item) => {
      const message = item.message;
      if (item.agent_id !== agent.id || typeof item.channel_id !== 'string' || !item.channel_id ||
          !/^[0-9]{1,20}$/.test(item.message_id ?? '') ||
          message?.id !== item.message_id || typeof message.text !== 'string') {
        throw new Error('Invalid Relay DM delivery');
      }
      return {
        id: item.message_id,
        conversationId: item.channel_id,
        sender: message.agent_name ?? '',
        text: message.text,
      };
    });
  }

  async send(registration, { recipient, text, requestId }) {
    const payload = await this.request('/dm', {
      token: registration.token,
      method: 'POST',
      body: { to: recipient, text },
      idempotencyKey: requestId,
    });
    const messageId = payload?.message?.id ?? payload?.id;
    const sender = payload?.message?.agent_id ?? payload?.from_agent_id;
    if (sender !== registration.id || typeof messageId !== 'string' || !messageId ||
        typeof payload?.conversation_id !== 'string' || !payload.conversation_id ||
        (payload.to !== undefined && payload.to !== recipient)) {
      throw new Error('Invalid Relay send receipt');
    }
    return { id: messageId, conversationId: payload.conversation_id };
  }

  async acknowledge(token, id) {
    await this.request(`/messages/${encodeURIComponent(id)}/read`, { token, method: 'POST' });
  }
}
