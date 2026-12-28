import { atom, Badge, Button, Collapsible, EmptyState, List, ListItem, read, Row, set, Skeleton, Stack, Text } from 'orca'
import type { OrcaRelayAgent, OrcaRelaySession, RelayInboxMessage } from '../bridge/protocol'

const DELIVERY = {
  queued: { text: 'Queued', tone: 'neutral' },
  admitted: { text: 'Delivered to Orca', tone: 'success' },
  unconfirmed: { text: 'Delivery unconfirmed', tone: 'warning' },
  ignored: { text: 'Ignored', tone: 'neutral' }
} as const

const inboxSelection = atom<{ sessionId: string; key: string | null } | null>(null)

type MessageAction = { onMessage?: (recipient: string) => void }

export function Inbox({
  session,
  messages,
  sent,
  onMessage
}: {
  session: OrcaRelaySession | undefined
  messages: RelayInboxMessage[] | undefined
  sent: { id: string; recipient: string; text: string }[]
} & MessageAction) {
  if (!session) return <EmptyState title="Choose a local session to see its inbox" />
  if (session.route === 'native') {
    return <EmptyState title="Inbox managed by Agent Relay Desktop" description="Open the native chat or Agent Relay Desktop to read its messages." />
  }
  if (!messages) return <Skeleton label="Loading Relay inbox" />
  if (!messages.length && !sent.length) return <EmptyState title="No Relay messages" />
  return (
    <Stack gap="sm">
      {[...sent.map((message) => ({ ...message, direction: 'sent' as const })),
        ...messages.map((message) => ({ ...message, direction: 'received' as const }))].map((message, index) => {
        const key = `${message.direction}-${message.id}`
        const selection = read(inboxSelection)
        const open = selection?.sessionId === session.id ? selection.key === key : index === 0
        const incoming = message.direction === 'received'
        const sender = incoming ? message.sender : null
        const senderAddress = incoming ? message.senderAddress : null
        const status = incoming ? DELIVERY[message.delivery] : { text: 'Queued on Relay', tone: 'success' as const }
        return (
          <Collapsible
            key={key}
            title={incoming ? sender || 'Relay participant' : `To ${message.recipient}`}
            description={status.text}
            open={open}
            onChange={(expanded) => set(inboxSelection, { sessionId: session.id, key: expanded ? key : null })}
          >
            {open ? (
              <Stack gap="xs">
                <Text>{message.text}</Text>
                <Row gap="xs" wrap>
                  <Badge tone={status.tone}>{status.text}</Badge>
                  {incoming && message.shortened ? <Text muted size="xs">Excerpt</Text> : null}
                  {senderAddress && onMessage ? (
                    <Button variant="outline" onPress={() => onMessage(senderAddress)}>Message sender</Button>
                  ) : null}
                </Row>
              </Stack>
            ) : null}
          </Collapsible>
        )
      })}
    </Stack>
  )
}

export function Roster({ agents, onMessage }: { agents: OrcaRelayAgent[] } & MessageAction) {
  if (!agents.length) return <EmptyState title="No other Orca sessions on Relay" />
  return (
    <List label="Orca sessions on Relay">
      {agents.map((agent) => (
        <ListItem
          key={agent.id}
          title={agent.name || agent.address}
          description={[agent.provider, agent.status].filter(Boolean).join(' · ')}
          icon="agent"
        >
          {agent.name !== agent.address ? <Text size="xs" muted>{agent.address}</Text> : null}
          {onMessage ? (
            <Button variant="outline" onPress={() => onMessage(agent.address)}>
              Message {agent.name || agent.address}
            </Button>
          ) : null}
        </ListItem>
      ))}
    </List>
  )
}
