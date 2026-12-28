import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { relayBase } from '../relay.mjs';
import { agentName, configFrom, openState } from '../state.mjs';

test('validates Relay host boundaries', () => {
  assert.equal(relayBase('https://relay.example/api/'), 'https://relay.example/api');
  assert.equal(relayBase('http://127.0.0.1:7000'), 'http://127.0.0.1:7000');
  assert.throws(() => relayBase('http://relay.example'));
  assert.throws(() => relayBase('https://name:password@relay.example'));
  assert.throws(() => relayBase('https://relay.example/?key=value'));
});

test('requires a private config and prevents a second writer', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-relay-state-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'config.json');
  assert.equal(await configFrom(path), null);
  const input = JSON.stringify({ baseUrl: 'https://relay.example', workspaceKey: 'example-key' });
  await writeFile(path, input, { mode: 0o600 });
  const config = await configFrom(path);
  assert.deepEqual([...config.sessionIds], []);
  assert.equal(config.bridgeCodex, false);

  const state = await openState(config.statePath);
  try {
    await assert.rejects(openState(config.statePath), /Another bridge owns/);
    assert.equal((await stat(config.statePath)).mode & 0o077, 0);
  } finally {
    await state.close();
  }
  const next = await openState(config.statePath);
  try {
    assert.equal(next.data.installation, state.data.installation);
    assert.match(agentName(next.data.installation, 'session-id'), /^orca-[0-9a-f]{28}$/);
  } finally {
    await next.close();
  }
});
