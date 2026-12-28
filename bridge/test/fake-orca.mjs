#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';

const path = process.env.ORCA_RELAY_TEST_STATE;
const state = JSON.parse(readFileSync(path, 'utf8'));
const [command, verb, ...args] = process.argv.slice(2);
const read = (flag) => args.find((arg) => arg.startsWith(`--${flag}=`))?.split('=').slice(1).join('=');
const id = read('id')?.replace(/^orca_session_id:/, '');
if (command !== 'agent' || !args.includes('--json') || args.indexOf('--environment') === -1 ||
    args[args.indexOf('--environment') + 1] !== 'local') process.exit(3);

const respond = (result) => console.log(JSON.stringify({ ok: true, result }));
if (verb === 'list') {
  respond({ agents: state.agents, truncated: false });
} else if (verb === 'read' && id) {
  respond({ orcaSessionId: id, limited: false, entries: state.history[id] ?? [] });
} else if (verb === 'send' && id) {
  const text = read('text');
  const retry = read('retry-request');
  state.calls.push({ id, text, retry });
  if (state.loseReply === 'refused') {
    state.loseReply = false;
    writeFileSync(path, JSON.stringify(state));
    console.log(JSON.stringify({
      ok: false, error: { code: 'agent_unavailable', message: 'The chat is reopening. Nothing was sent.' },
    }));
    process.exit(1);
  }
  if (retry && state.refuseReplay) {
    console.log(JSON.stringify({
      ok: false, error: { code: 'incompatible_runtime', message: 'The replay is unsupported. Nothing was sent.' },
    }));
    writeFileSync(path, JSON.stringify(state));
    process.exit(1);
  }
  if (!retry && state.loseReply !== 'unobserved') {
    (state.history[id] ??= []).push({ kind: 'message', role: 'user', text });
  }
  const simulateLoss = !retry && state.loseReply;
  const untracked = ['unknown', 'unobserved'].includes(state.loseReply);
  state.loseReply = false;
  writeFileSync(path, JSON.stringify(state));
  if (simulateLoss) {
    if (untracked) process.exit(1);
    console.log(JSON.stringify({
      ok: false,
      error: { code: 'operation_unknown', data: { orchestrationRequestId: state.requestId } },
    }));
    process.exitCode = 1;
  } else {
    if (retry && retry !== state.requestId) process.exit(2);
    respond({ status: 'accepted', receipt: { orcaSessionId: id } });
  }
} else {
  process.exit(3);
}
