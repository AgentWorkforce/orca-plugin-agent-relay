import { Badge, Button, Card, EmptyState, List, ListItem, Row, Skeleton, Stack, Text } from 'orca'
import type { OrcaRelayAgent, OrcaRelaySession, RelayInboxMessage } from '../bridge/protocol'

const DELIVERY = {
  queued: { text: 'Queued', tone: 'neutral' },
  admitted: { text: 'Delivered to Orca', tone: 'success' },
  unconfirmed: { text: 'Delivery unconfirmed', tone: 'warning' },
  ignored: { text: 'Ignored', tone: 'neutral' }
} as const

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
      {sent.map((message) => (
        <Card key={`sent-${message.id}`} title={`To ${message.recipient}`}>
          <Stack gap="xs">
            <Text>{message.text}</Text>
            <Row><Badge tone="success">Queued on Relay</Badge></Row>
          </Stack>
        </Card>
      ))}
      {messages.map((message) => (
        <Card key={message.id} title={message.sender || 'Relay participant'}>
          <Stack gap="xs">
            <Text>{message.text}</Text>
            <Row gap="xs" wrap>
              <Badge tone={DELIVERY[message.delivery].tone}>{DELIVERY[message.delivery].text}</Badge>
              {message.sender && onMessage ? (
                <Button variant="outline" onPress={() => onMessage(message.sender)}>Message sender</Button>
              ) : null}
            </Row>
          </Stack>
        </Card>
      ))}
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
