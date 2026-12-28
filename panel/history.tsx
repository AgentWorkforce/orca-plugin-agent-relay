import { atom, Badge, Button, Card, Collapsible, EmptyState, Heading, read, Row, set, Stack, Text } from 'orca'
import type { OrcaRelayHistory as History, OrcaRelaySession as Session } from '../bridge/protocol'

export function Relationships({
  session,
  sessions,
  selectSession,
  selectionDisabled
}: {
  session: Session
  sessions: Session[]
  selectSession: (id: string) => void
  selectionDisabled: boolean
}) {
  // Worktree IDs distinguish two checkouts of the same repository.
  const related = sessions.filter((candidate) =>
    Boolean(session.worktreeId) && candidate.id !== session.id && candidate.worktreeId === session.worktreeId
  )
  return (
    <Card title="Development context">
      <Stack gap="sm">
        {session.repo ? <Text size="sm" muted>{session.repo}</Text> : null}
        <Text>{session.workspace || 'Workspace unavailable'}</Text>
        {related.length ? (
          <Stack gap="xs">
            <Heading level={3}>Sessions in this worktree</Heading>
            {related.map((candidate) => (
              <Button
                key={candidate.id}
                disabled={selectionDisabled}
                variant="outline"
                onPress={() => selectSession(candidate.id)}
              >
                {sessionTitle(candidate)}
              </Button>
            ))}
          </Stack>
        ) : <Text muted size="sm">No other sessions in this worktree.</Text>}
      </Stack>
    </Card>
  )
}

export function sessionTitle(session: Session) {
  return session.title || session.provider || session.id
}

const historySelection = atom<{ sessionId: string; key: string | null } | null>(null)

export function SessionHistory({ history, sessionId }: { history: History | undefined; sessionId: string }) {
  if (!history?.entries.length) {
    return <EmptyState title="No session messages" description="Messages from this session appear here." />
  }
  const messages = history.entries.filter((entry) => entry.kind === 'message')
  return (
    <Stack gap="xs">
      <Heading level={2}>Session history</Heading>
      {history.limited ? <Text muted size="sm">Showing recent messages.</Text> : null}
      {messages.length === 0 ? <Text muted>No session messages.</Text> : null}
      {messages.slice().reverse().map((entry, index) => {
        const key = `history-${index}-${entry.relayId ?? entry.role}`
        const selection = read(historySelection)
        const open = selection?.sessionId === sessionId ? selection.key === key : index === 0
        return (
          <Collapsible
            key={key}
            title={entry.origin === 'relay' ? 'Agent Relay' : entry.role === 'user' ? 'You' : 'Agent'}
            description={entry.text.split('\n', 1)[0]?.slice(0, 96)}
            open={open}
            onChange={(expanded) => set(historySelection, { sessionId, key: expanded ? key : null })}
          >
            {open ? (
              <Stack gap="xs">
                <Text>{entry.text}</Text>
                <Row gap="xs" wrap>
                  {entry.relayId ? <Badge>Relay message {entry.relayId}</Badge> : null}
                  {entry.shortened ? <Text muted size="xs">Excerpt</Text> : null}
                </Row>
              </Stack>
            ) : null}
          </Collapsible>
        )
      })}
    </Stack>
  )
}
