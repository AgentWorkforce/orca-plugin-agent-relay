import type { BridgeStatus, OrcaRelayAgent, OrcaRelayHistory, OrcaRelaySession, RelayInboxMessage } from '../bridge/protocol'

export const status: BridgeStatus = {
  phase: 'ready',
  updatedAt: '2026-12-28T08:00:00.000Z',
  problems: []
}

export const sessions: OrcaRelaySession[] = [
  {
    id: 'session-plan',
    title: 'Plan the settings change',
    provider: 'claude',
    workspace: 'relay-worktree',
    worktreeId: 'worktree-relay',
    status: 'idle',
    route: 'bridge',
    address: 'orca-planner'
  },
  {
    id: 'session-review',
    title: 'Review the settings change',
    provider: 'codex',
    workspace: 'relay-worktree',
    worktreeId: 'worktree-relay',
    status: 'idle',
    route: 'native',
    address: null
  },
  {
    id: 'session-other',
    title: 'Other workspace',
    provider: 'claude',
    workspace: 'another-worktree',
    worktreeId: 'worktree-other',
    status: 'idle',
    route: 'bridge',
    address: 'orca-other'
  }
]

export const roster: OrcaRelayAgent[] = [
  { id: 'agent-local', address: 'orca-planner', name: 'Local planner', status: 'online', provider: 'claude' },
  { id: 'agent-remote', address: 'orca-teammate', name: 'Remote teammate', status: 'online', provider: 'codex' }
]

export const history: OrcaRelayHistory = {
  limited: true,
  entries: [
    { kind: 'message', key: 'history-1', role: 'assistant', text: 'The settings panel is ready.', origin: 'orca', shortened: false },
    { kind: 'message', key: 'history-2', role: 'user', text: 'Please review the settings panel.', origin: 'relay', shortened: false, relayId: '101' }
  ]
}

export const messages: RelayInboxMessage[] = [
  {
    id: '101',
    conversationId: 'conversation-remote',
    sender: 'orca-teammate',
    senderAddress: 'orca-teammate',
    text: 'Please review the settings panel.',
    delivery: 'admitted'
  }
]
