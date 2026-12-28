export type BridgeStatus = {
  phase: 'connecting' | 'unconfigured' | 'degraded' | 'ready'
  updatedAt: string | null
  problems: string[]
}

export type OrcaRelaySession = {
  id: string
  title: string | null
  provider: string | null
  workspace: string
  worktreeId: string
  status: string
  route: 'bridge' | 'native'
  address: string | null
}

export type OrcaRelayAgent = {
  id: string
  address: string
  name: string
  status: string
  provider: string | null
}

export type RelayInboxMessage = {
  id: string
  conversationId: string
  sender: string
  text: string
  shortened?: boolean
  delivery: 'queued' | 'admitted' | 'unconfirmed' | 'ignored'
}

export type OrcaRelayHistory = {
  limited: boolean
  entries: (
    | { kind: 'message'; role: string; text: string; shortened: boolean; origin: 'orca' | 'relay'; relayId?: string }
    | { kind: 'tool' | 'approval' | 'question' | 'error' }
  )[]
}

declare module 'orca' {
  interface PluginRequests {
    'relay.status': { input: Record<string, never>; output: BridgeStatus }
    'relay.sessions': { input: { offset?: number }; output: OrcaRelaySession[] }
    'relay.roster': { input: { offset?: number }; output: OrcaRelayAgent[] }
    'relay.inbox': { input: { sessionId: string }; output: RelayInboxMessage[] }
    'relay.history': { input: { sessionId: string }; output: OrcaRelayHistory | null }
  }
}
