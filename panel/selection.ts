import type { OrcaRelayAgent, OrcaRelaySession } from '../bridge/protocol'

export function activeSession(sessions: OrcaRelaySession[], preferredId: string) {
  return sessions.find((session) => session.id === preferredId) ?? sessions[0]
}

export function teammates(roster: OrcaRelayAgent[], sessions: OrcaRelaySession[]) {
  const localAddresses = new Set(sessions.map((session) => session.address))
  return roster.filter((agent) => !localAddresses.has(agent.address))
}
