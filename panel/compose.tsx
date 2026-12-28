import { Button, Callout, Card, Text, Textarea } from 'orca'

import { MAX_RELAY_MESSAGE_LENGTH } from '../bridge/protocol'

type ComposerProps = {
  recipient: string
  sender: string
  draft: string
  pending: boolean
  available: boolean
  unconfirmed: boolean
  onChange: (draft: string) => void
  onSend: () => void
  onCancel: () => void
}

export function Composer({
  recipient,
  sender,
  draft,
  pending,
  available,
  unconfirmed,
  onChange,
  onSend,
  onCancel
}: ComposerProps) {
  const canSend = available && !pending && !unconfirmed && draft.trim().length > 0 && draft.length <= MAX_RELAY_MESSAGE_LENGTH
  return (
    <Card title={`Message ${recipient}`} description={`From ${sender}`}>
      <Textarea
        label="Message"
        labelHidden
        rows={3}
        maxLength={MAX_RELAY_MESSAGE_LENGTH}
        placeholder="Write a message"
        value={draft}
        disabled={pending || unconfirmed}
        onChange={onChange}
        onSubmit={() => {
          if (canSend) onSend()
        }}
      />
      {unconfirmed ? (
        <Callout tone="warning" title="Delivery unconfirmed">
          Check the Relay conversation before composing another DM.
        </Callout>
      ) : null}
      {!available && !unconfirmed ? <Text muted size="sm">Connect to Relay to send this draft.</Text> : null}
      <Button disabled={!canSend} onPress={onSend}>
        {pending ? 'Sending…' : 'Send'}
      </Button>
      <Button variant="ghost" disabled={pending} onPress={onCancel}>{unconfirmed ? 'Close' : 'Cancel'}</Button>
    </Card>
  )
}
