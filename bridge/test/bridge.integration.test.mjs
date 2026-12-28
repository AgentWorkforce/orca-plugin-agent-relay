import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { SessionBridge } from '../bridge.mjs';
import { OrcaCli } from '../orca.mjs';
import { RelayClient } from '../relay.mjs';
import { openState } from '../state.mjs';

const sessionId = 'a309ebd3-5920-471e-8b23-892d95025e83';
const secondId = 'f6d790c4-599d-428e-9a4c-14c6f2f6280c';
const nativeId = '11a3feb5-833d-4d55-96b5-bd053a6666f6';
const requestId = '22a3feb5-833d-4d55-96b5-bd053a6666f6';
const workspaceKey = 'test-workspace-key';
const fakeOrca = fileURLToPath(new URL('./fake-orca.mjs', import.meta.url));
const newSession = (orcaSessionId, agent) => ({
  orcaSessionId, kind: 'chat', agent, worktreeId: 'worktree-01', workspace: 'repo-feature',
  title: agent, state: 'done',
});
const message = (sequence, text, sender = 'peer-agent') => ({
  id: String(1000 + sequence), agent_id: sender, agent_name: sender, text,
});

async function fixture(t, loseReply = false, refuseReplay = false) {
  const directory = await mkdtemp(join(tmpdir(), 'orca-relay-test-'));
  const cliState = join(directory, 'orca.json');
  const statePath = join(directory, 'bridge.json');
  process.env.ORCA_RELAY_TEST_STATE = cliState;
  await writeFile(cliState, JSON.stringify({
    agents: [newSession(sessionId, 'claude'), newSession(secondId, 'pi'), newSession(nativeId, 'codex')],
    history: { [sessionId]: [{ kind: 'message', role: 'assistant', text: 'Already in Orca' }] },
    calls: [], loseReply, refuseReplay, requestId,
  }));

  const registrations = [];
  const deliveries = new Map();
  const acknowledgements = new Set();
  const relayCalls = [];
  const sentMessages = new Map();
  const acceptedMessages = [];
  let failAck = false;
  let loseSendReceipt = false;
  let replay = false;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const token = request.headers.authorization?.replace(/^Bearer /, '');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
    const reply = (data, status = 200) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ ok: status < 400, data }));
    };
    const { pathname } = url;
    relayCalls.push({ method: request.method, pathname, token });
    if (token === workspaceKey && pathname === '/v1/agents') {
      if (request.method === 'POST') {
        assert.equal(body.auto_join_general, false);
        const registration = { ...body, id: `ours-${registrations.length}`, token: `token-${registrations.length}` };
        registrations.push(registration);
        return reply(registration, 201);
      }
      return reply([
        ...registrations,
        { id: 'remote', name: 'remote-orca', status: 'idle', metadata: { source: 'orca-agent-relay', provider: 'pi' } },
        { id: 'unrelated', name: 'other', status: 'idle', metadata: {} },
      ]);
    }
    const agent = registrations.find((registration) => registration.token === token);
    if (!agent) return reply({}, 403);
    const conversationId = `conversation-${agent.id}`;
    const all = deliveries.get(agent.id) ?? [];
    if (pathname === '/v1/deliveries') {
      return reply(all.filter((dm) => dm.agent_id !== agent.id && (replay || !acknowledgements.has(dm.id)))
        .map((dm) => ({
          agent_id: agent.id, channel_id: conversationId, reason: 'dm', message_id: dm.id, message: dm,
        })));
    }
    if (pathname === '/v1/dm' && request.method === 'POST') {
      const key = request.headers['idempotency-key'];
      const previous = sentMessages.get(key);
      if (previous) return reply(previous.receipt, 201);
      const receipt = {
        conversation_id: conversationId,
        message: { id: String(2001 + acceptedMessages.length), agent_id: agent.id },
        to: body.to,
      };
      const accepted = { sender: agent.name, body, receipt };
      acceptedMessages.push(accepted);
      if (loseSendReceipt) {
        loseSendReceipt = false;
        request.socket.destroy();
        return;
      }
      sentMessages.set(key, accepted);
      return reply(receipt, 201);
    }
    const ack = pathname.match(/^\/v1\/messages\/(\d+)\/read$/);
    if (ack) {
      if (failAck) {
        failAck = false;
        return reply({}, 503);
      }
      acknowledgements.add(ack[1]);
      return reply({ message_id: ack[1] });
    }
    if (['/v1/agents/heartbeat', '/v1/agents/disconnect'].includes(pathname)) return reply({});
    return reply({}, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const config = { worktreeIds: new Set(['worktree-01']), sessionIds: new Set(), bridgeCodex: false };
  const relay = new RelayClient(`http://127.0.0.1:${server.address().port}`, workspaceKey);
  const orca = new OrcaCli(fakeOrca);
  let bridge;
  const stop = async () => {
    if (bridge) {
      const current = bridge;
      bridge = null;
      await current.stop();
    }
  };
  t.after(async () => {
    try {
      await stop();
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await rm(directory, { recursive: true, force: true });
    }
  });
  return {
    async start() {
      bridge = new SessionBridge({ config, orca, relay, state: await openState(statePath) });
      return bridge;
    },
    stop, registrations, deliveries, acknowledgements, relayCalls, sentMessages, acceptedMessages,
    calls: async () => JSON.parse(await readFile(cliState, 'utf8')).calls,
    failNextAck: () => { failAck = true; },
    loseNextSendReceipt: () => { loseSendReceipt = true; },
    replayAll: () => { replay = true; },
  };
}

test('registers selected chat workers, wakes the right worker and syncs history without echo', async (t) => {
  const fixtureState = await fixture(t);
  const bridge = await fixtureState.start();
  await Promise.all([bridge.sync(), bridge.sync()]);
  assert.equal(fixtureState.registrations.length, 2);
  assert.equal(bridge.sessions.get(nativeId).route, 'native');
  assert.equal(bridge.sessions.get(nativeId).address, null);
  assert.ok(bridge.roster.some((agent) => agent.address === 'remote-orca'));
  assert.ok(!bridge.roster.some((agent) => agent.address === 'other'));
  assert.ok(!JSON.stringify(bridge.roster).includes('token-'));

  fixtureState.deliveries.set('ours-0', [
    message(1, '--json=false\nPlease check build A'),
    message(2, 'Sent from the same agent', 'ours-0'),
    message(3, '[Agent Relay DM 7654 from peer]\nPreviously bridged'),
  ]);
  fixtureState.deliveries.set('ours-1', [message(4, '请'.repeat(12_000))]);
  await bridge.sync();
  const calls = await fixtureState.calls();
  assert.deepEqual(calls.map((call) => call.id), [sessionId, secondId]);
  assert.match(calls[0].text, /\[Agent Relay DM 1001 from peer-agent\]/);
  assert.ok(calls[0].text.endsWith('--json=false\nPlease check build A'));
  assert.deepEqual([...fixtureState.acknowledgements], ['1001', '1003', '1004']);
  assert.deepEqual(bridge.histories.get(sessionId).entries.map((entry) => entry.origin), ['orca', 'relay']);
  assert.equal(bridge.histories.get(sessionId).entries.at(-1).relayId, '1001');
  assert.ok(bridge.inboxes.get(sessionId).some((dm) => dm.delivery === 'ignored'));
  assert.ok(bridge.inboxes.get(secondId)[0].shortened);
  assert.ok(bridge.histories.get(secondId).entries[0].shortened);
  assert.ok(Buffer.byteLength(bridge.inboxes.get(secondId)[0].text) < 8_000);
  assert.ok(!fixtureState.relayCalls.some(({ pathname }) => pathname === '/v1/dm'));
});

test('persists admission before acknowledging and deduplicates replay after restart', async (t) => {
  const setup = await fixture(t);
  let bridge = await setup.start();
  await bridge.sync();
  setup.deliveries.set('ours-0', [message(1, 'Accept me once')]);
  setup.failNextAck();
  await bridge.sync();
  assert.equal(bridge.status.phase, 'degraded');
  assert.equal(setup.acknowledgements.size, 0);
  assert.equal(bridge.inboxes.get(sessionId)[0].delivery, 'admitted');
  await setup.stop();

  bridge = await setup.start();
  await bridge.sync();
  setup.replayAll();
  await bridge.sync();
  assert.equal(setup.registrations.length, 2);
  assert.equal((await setup.calls()).length, 1);
  assert.ok(setup.acknowledgements.has('1001'));
  assert.equal(bridge.status.phase, 'ready');
});

test('replays Orca receipts and leaves ambiguous deliveries unacknowledged', async (t) => {
  const setup = await fixture(t, true);
  const bridge = await setup.start();
  await bridge.sync();
  setup.deliveries.set('ours-0', [message(1, 'Recover the receipt'), message(2, 'Next in this conversation')]);
  await bridge.sync();
  assert.equal(bridge.status.phase, 'degraded');
  assert.equal(setup.acknowledgements.size, 0);
  assert.equal((await setup.calls()).length, 1);
  await bridge.sync();
  const calls = await setup.calls();
  assert.deepEqual(calls.map((call) => call.retry), [undefined, requestId, undefined]);
  assert.equal(calls[0].text, calls[1].text);
  assert.equal(bridge.histories.get(sessionId).entries.filter((entry) => entry.relayId === '1001').length, 1);
  assert.deepEqual([...setup.acknowledgements], ['1001', '1002']);
});

test('does not send a second prompt without either an Orca receipt or transcript proof', async (t) => {
  const setup = await fixture(t, 'unobserved');
  let bridge = await setup.start();
  await bridge.sync();
  setup.deliveries.set('ours-0', [message(1, 'Ambiguous'), message(2, 'Hold my place')]);
  await bridge.sync();
  await setup.stop();
  bridge = await setup.start();
  await bridge.sync();
  assert.equal((await setup.calls()).length, 1);
  assert.equal(setup.acknowledgements.size, 0);
  assert.deepEqual(bridge.inboxes.get(sessionId).map((dm) => dm.delivery), ['queued', 'unconfirmed']);
});

test('delivers a lower message ID that commits after a higher ID was acknowledged', async (t) => {
  const setup = await fixture(t);
  const bridge = await setup.start();
  await bridge.sync();
  setup.deliveries.set('ours-0', [message(2, 'Higher ID commits first')]);
  await bridge.sync();
  assert.deepEqual([...setup.acknowledgements], ['1002']);
  setup.deliveries.get('ours-0').push(message(1, 'Lower ID commits later'));
  await bridge.sync();
  assert.deepEqual([...setup.acknowledgements], ['1002', '1001']);
  const calls = await setup.calls();
  assert.match(calls[0].text, /Higher ID commits first$/);
  assert.match(calls[1].text, /Lower ID commits later$/);
});

test('retries a confirmed Orca refusal while preserving the order of the inbox', async (t) => {
  const setup = await fixture(t, 'refused');
  const bridge = await setup.start();
  await bridge.sync();
  setup.deliveries.set('ours-0', [message(1, 'Retry after refusal'), message(2, 'Later in the queue')]);
  await bridge.sync();
  assert.equal(setup.acknowledgements.size, 0);
  assert.deepEqual(bridge.inboxes.get(sessionId).map((dm) => dm.delivery), ['queued', 'queued']);
  await bridge.sync();
  assert.deepEqual([...setup.acknowledgements], ['1001', '1002']);
  assert.equal((await setup.calls()).length, 3);
  assert.deepEqual(bridge.histories.get(sessionId).entries.slice(-2).map((entry) => entry.relayId), ['1001', '1002']);
});

test('uses the Orca transcript to resolve a lost admission receipt without resending', async (t) => {
  const setup = await fixture(t, 'unknown');
  const bridge = await setup.start();
  await bridge.sync();
  setup.deliveries.set('ours-0', [message(1, 'Appears in Orca despite losing the reply')]);
  await bridge.sync();
  assert.equal(setup.acknowledgements.size, 0);
  await bridge.sync();
  assert.deepEqual([...setup.acknowledgements], ['1001']);
  assert.equal((await setup.calls()).length, 1);
});

test('a replay-only compatibility refusal cannot authorize a fresh Orca prompt', async (t) => {
  const setup = await fixture(t, true, true);
  const bridge = await setup.start();
  await bridge.sync();
  setup.deliveries.set('ours-0', [message(1, 'May already be admitted')]);
  await bridge.sync();
  await bridge.sync();
  await bridge.sync();
  assert.deepEqual((await setup.calls()).map((call) => call.retry), [undefined, requestId, requestId]);
  assert.equal(setup.acknowledgements.size, 0);
});

test('sends a DM through the selected bridged agent and returns its cached receipt', async (t) => {
  const setup = await fixture(t);
  const bridge = await setup.start();
  await bridge.sync();
  const input = { sessionId, recipient: 'remote-orca', text: 'Review is ready', requestId };
  const receipt = await bridge.send(input);
  assert.deepEqual(await bridge.send(input), receipt);
  assert.deepEqual(receipt, { id: '2001', conversationId: 'conversation-ours-0' });
  assert.equal(setup.sentMessages.size, 1);
  assert.deepEqual(setup.sentMessages.get(requestId), {
    sender: setup.registrations[0].name,
    body: { to: 'remote-orca', text: 'Review is ready' },
    receipt: {
      conversation_id: 'conversation-ours-0',
      message: { id: '2001', agent_id: 'ours-0' },
      to: 'remote-orca',
    },
  });
  await assert.rejects(bridge.send({ ...input, sessionId: nativeId }), { code: 'unavailable' });
  await assert.rejects(bridge.send({ ...input, recipient: 'other' }), { code: 'invalid_params' });
  await assert.rejects(bridge.send({
    ...input, recipient: 'other', requestId: 'a70bee3d-a158-46ef-ad20-675011462084',
  }), { code: 'not_found' });
  await assert.rejects(bridge.send({ ...input, text: '' }), { code: 'invalid_params' });
  assert.equal(setup.relayCalls.filter(({ pathname }) => pathname === '/v1/dm').length, 1);
});


test('uses the exact sender and does not resend after Relay commits but loses its receipt', async (t) => {
  const setup = await fixture(t);
  const bridge = await setup.start();
  await bridge.sync();
  const firstHistoryKey = bridge.histories.get(sessionId).entries[0].key;
  const sender = `${'a'.repeat(128)}-other-user`;
  setup.deliveries.set('ours-0', [message(1, 'Please review this', sender)]);
  await bridge.sync();
  assert.equal(bridge.histories.get(sessionId).entries[0].key, firstHistoryKey);
  const inbound = bridge.inboxes.get(sessionId)[0];
  assert.equal(inbound.sender, sender.slice(0, 128));
  assert.equal(inbound.senderAddress, sender);

  setup.loseNextSendReceipt();
  const input = { sessionId, recipient: inbound.senderAddress, text: 'Reviewed', requestId };
  await assert.rejects(bridge.send(input), /fetch failed/);
  bridge.inboxes.set(sessionId, []);
  await assert.rejects(bridge.send(input), /fetch failed/);
  assert.equal(setup.acceptedMessages.length, 1);
  assert.deepEqual(setup.acceptedMessages[0].body, { to: sender, text: 'Reviewed' });
  assert.equal(setup.sentMessages.size, 0);
  assert.equal(setup.relayCalls.filter(({ pathname }) => pathname === '/v1/dm').length, 1);
});
