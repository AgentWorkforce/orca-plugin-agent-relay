import { SessionBridge } from './bridge.mjs';
import { OrcaCli } from './orca.mjs';
import { RELAY_PAGE_SIZE } from './protocol.ts';
import { RelayClient } from './relay.mjs';
import { configFrom, openState } from './state.mjs';

const interval = 10_000;
let worker;

export default function activate(orca) {
  let bridge;
  let loop;
  let timer;
  let stopped = false;
  let status = { phase: 'connecting', updatedAt: null, problems: [] };
  const selected = (map, input) => typeof input?.sessionId === 'string' ? map?.get(input.sessionId) : undefined;

  orca.panels.handle('relay.status', () => bridge?.status ?? status);
  const page = (items, input) => {
    const offset = Number.isSafeInteger(input?.offset) && input.offset >= 0 ? input.offset : 0;
    return items.slice(offset, offset + RELAY_PAGE_SIZE);
  };
  orca.panels.handle('relay.sessions', (input) => page([...(bridge?.sessions.values() ?? [])], input));
  orca.panels.handle('relay.roster', (input) => {
    const local = new Set([...(bridge?.sessions.values() ?? [])].map((session) => session.address));
    return page((bridge?.roster ?? []).filter((agent) => !local.has(agent.address)), input);
  });
  orca.panels.handle('relay.inbox', (input) => selected(bridge?.inboxes, input) ?? []);
  orca.panels.handle('relay.send', (input) => {
    if (!bridge) throw Object.assign(new Error('Agent Relay is not connected'), { code: 'unavailable' });
    return bridge.send(input);
  });
  orca.panels.handle('relay.history', (input) => selected(bridge?.histories, input) ?? null);

  async function tick() {
    try {
      if (!bridge) {
        const path = await orca.settings.get('configPath');
        const config = await configFrom(typeof path === 'string' && path.trim() ? path.trim() : undefined);
        if (config) {
          const state = await openState(config.statePath);
          bridge = new SessionBridge({
            config, state, orca: new OrcaCli(config.orcaCommand),
            relay: new RelayClient(config.base, config.workspaceKey),
          });
        }
      }
      if (!stopped && bridge) await bridge.sync();
      status = bridge?.status ?? { phase: 'unconfigured', updatedAt: null, problems: [] };
    } catch {
      status = { phase: 'degraded', updatedAt: null, problems: ['Bridge configuration or state unavailable'] };
      if (bridge) bridge.status = status;
    }

    const text = {
      connecting: 'Agent Relay: connecting',
      unconfigured: 'Agent Relay: setup',
      degraded: 'Agent Relay: attention',
      ready: 'Agent Relay',
    }[status.phase];
    await orca.host.call('statusBar.update', {
      id: 'relay-status', text,
      tooltip: status.problems[0] ?? 'Agent Relay bridge',
      tone: status.phase === 'degraded' ? 'warning' : 'neutral',
    }).catch(() => {});
  }

  function schedule() {
    loop = tick().finally(() => {
      if (!stopped) timer = setTimeout(schedule, interval);
    });
  }
  schedule();
  worker = async () => {
    stopped = true;
    clearTimeout(timer);
    bridge?.pause();
    await loop;
    await bridge?.stop();
  };
}

export async function deactivate() {
  await worker?.();
}
