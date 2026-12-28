import {
  atom,
  Badge,
  Button,
  Callout,
  EmptyState,
  IconButton,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  set,
  Skeleton,
  Stack,
  Tab,
  Tabs,
  update,
  type PanelContext
} from 'orca'
import { RELAY_PAGE_SIZE } from '../bridge/protocol'
import type {
  BridgeStatus,
  OrcaRelayAgent,
  OrcaRelayHistory,
  OrcaRelaySession,
  RelayInboxMessage,
  RelaySend,
  RelaySendReceipt
} from '../bridge/protocol'
import { Relationships, SessionHistory, sessionTitle } from './history'
import { Composer } from './compose'
import { Inbox, Roster } from './relay-views'
import { activeSession, teammates } from './selection'

type Overview = {
  status: BridgeStatus
  sessions: OrcaRelaySession[]
  roster: OrcaRelayAgent[]
  sessionOffset: number
  rosterOffset: number
}

type SessionDetail = {
  id: string
  history: OrcaRelayHistory | null
  messages: RelayInboxMessage[]
}

type Draft = Omit<RelaySend, 'requestId'> & {
  requestId: string | null
  pending: boolean
  error: string | null
}

type SentMessage = RelaySendReceipt & Pick<RelaySend, 'sessionId' | 'recipient' | 'text'>

const draftMessage = atom<Draft | null>(null)
const sentMessages = atom<SentMessage[]>([])

const overview = atom<Overview | null>(null)
const details = atom<SessionDetail | null>(null)
const selectedId = atom('')
const sessionPage = atom(0)
const rosterPage = atom(0)
const activeTab = atom('history')
const refreshError = atom(false)
const refreshAction = atom(() => {})
const STATUS = {
  connecting: { label: 'Connecting', tone: 'neutral' },
  unconfigured: { label: 'Setup required', tone: 'warning' },
  degraded: { label: 'Needs attention', tone: 'warning' },
  ready: { label: 'Connected', tone: 'success' }
} as const

export function setup(ctx: PanelContext) {
  let loading = false
  let reload = false
  let running = true
  const options = { signal: ctx.signal, timeoutMs: 5_000 }

  async function refresh() {
    if (!running || ctx.signal.aborted) return
    if (loading) {
      reload = true
      return
    }
    loading = true
    try {
      const sessionOffset = read(sessionPage)
      const rosterOffset = read(rosterPage)
      const [status, sessions, roster] = await Promise.all([
        plugin.request('relay.status', {}, options),
        plugin.request('relay.sessions', { offset: sessionOffset }, options),
        plugin.request('relay.roster', { offset: rosterOffset }, options)
      ])
      if (ctx.signal.aborted) return
      set(overview, { status, sessions, roster, sessionOffset, rosterOffset })
      const session = activeSession(sessions, read(selectedId))
      if (!session) {
        set(details, null)
      } else {
        const input = { sessionId: session.id }
        const [history, messages] = await Promise.all([
          plugin.request('relay.history', input, options),
          plugin.request('relay.inbox', input, options)
        ])
        if (ctx.signal.aborted) return
        if (activeSession(sessions, read(selectedId))?.id === session.id) {
          set(details, { id: session.id, history, messages })
        }
      }
      set(refreshError, false)
    } catch {
      if (!ctx.signal.aborted) set(refreshError, true)
    } finally {
      loading = false
      if (reload) {
        reload = false
        void refresh()
      }
    }
  }

  function requestRefresh() {
    void refresh()
  }

  set(refreshAction, requestRefresh)
  requestRefresh()
  const interval = setInterval(() => {
    if (read(ctx.visible)) requestRefresh()
  }, 4_000)
  return () => {
    running = false
    clearInterval(interval)
  }
}

function selectSession(id: string) {
  set(selectedId, id)
  read(refreshAction)()
}

function compose(session: OrcaRelaySession, recipient: string) {
  if (read(draftMessage)) return
  set(draftMessage, { sessionId: session.id, recipient, text: '', requestId: null, pending: false, error: null })
}

async function sendDraft() {
  const draft = read(draftMessage)
  if (!draft || draft.pending || !draft.text.trim()) return
  const { sessionId, recipient, text } = draft
  const requestId = draft.requestId ?? globalThis.crypto.randomUUID()
  set(draftMessage, { ...draft, pending: true, requestId, error: null })
  try {
    const receipt = await plugin.request('relay.send', { sessionId, recipient, text: text.trim(), requestId })
    update(sentMessages, (messages) => [{ ...receipt, sessionId, recipient, text: text.trim() }, ...messages].slice(0, 30))
    set(draftMessage, null)
    set(activeTab, 'inbox')
  } catch {
    set(draftMessage, {
      ...draft,
      pending: false,
      requestId,
      error: 'Relay did not confirm the send. Retry this draft to use the same request.'
    })
  }
}

function PageControls({
  label, offset, length, pending, onPage
}: {
  label: string
  offset: number
  length: number
  pending: boolean
  onPage: (offset: number) => void
}) {
  if (offset === 0 && length < RELAY_PAGE_SIZE) return null
  return (
    <Row gap="xs" justify="between" wrap>
      <Button disabled={pending || offset === 0} variant="ghost" onPress={() => onPage(offset - RELAY_PAGE_SIZE)}>
        Previous {label}
      </Button>
      <Button disabled={pending || length < RELAY_PAGE_SIZE} variant="ghost" onPress={() => onPage(offset + RELAY_PAGE_SIZE)}>
        Next {label}
      </Button>
    </Row>
  )
}

export default function RelayPanel() {
  const data = read(overview)
  const session = activeSession(data?.sessions ?? [], read(selectedId))
  const draft = read(draftMessage)
  const sender = draft ? data?.sessions.find((item) => item.id === draft.sessionId) : undefined
  const sent = read(sentMessages).filter((message) => message.sessionId === session?.id)
  const canCompose = !draft && session?.route === 'bridge' && Boolean(session.address)
  const openComposer = canCompose && session ? (recipient: string) => compose(session, recipient) : undefined
  const current = read(details)
  const detail = session && current?.id === session.id ? current : null
  const status = data ? STATUS[data.status.phase] : STATUS.connecting
  const updatedAt = Date.parse(data?.status.updatedAt ?? '')
  const failed = read(refreshError)
  return (
    <Stack gap="md">
      <Row justify="between" gap="sm">
        <Row gap="sm" align="center" wrap>
          <Badge tone={failed ? 'warning' : status.tone}>{failed ? 'Unavailable' : status.label}</Badge>
          {Number.isFinite(updatedAt) ? <RelativeTime at={updatedAt} muted /> : null}
        </Row>
        <IconButton label="Reload Relay view" icon="refresh" variant="ghost" onPress={read(refreshAction)} />
      </Row>
      {failed ? (
        <Callout tone="warning" title="Could not refresh Agent Relay">
          {data ? 'Showing the last data received.' : 'Retry to reconnect to the plugin worker.'}
        </Callout>
      ) : null}
      {data?.status.phase === 'unconfigured' ? (
        <Callout title="Connect Agent Relay">
          Set up the bridge and select the Orca chats you want to connect. See the plugin README for configuration.
        </Callout>
      ) : null}
      {data?.status.problems.map((problem) => (
        <Callout key={problem} tone="warning" title={problem} />
      ))}
      {!data && !failed ? <Skeleton label="Loading Agent Relay" /> : null}
      {session && data ? (
        <Select
          label="Local session"
          value={session.id}
          options={data.sessions.map((item) => ({ value: item.id, label: sessionTitle(item) }))}
          disabled={Boolean(draft)}
          onChange={selectSession}
        />
      ) : null}
      {data ? (
        <PageControls
          label="local sessions"
          offset={data.sessionOffset}
          length={data.sessions.length}
          pending={Boolean(draft) || (!failed && data.sessionOffset !== read(sessionPage))}
          onPage={(offset) => {
            set(sessionPage, offset)
            selectSession('')
          }}
        />
      ) : null}
      {draft && data ? (
        <Composer
          recipient={draft.recipient}
          sender={sender ? sessionTitle(sender) : draft.sessionId}
          draft={draft.text}
          pending={draft.pending}
          available={session?.id === draft.sessionId && Boolean(session.address) && !failed}
          error={draft.error}
          onChange={(text) => set(draftMessage, {
            ...draft,
            text,
            requestId: text.trim() === draft.text.trim() ? draft.requestId : null,
            error: null
          })}
          onSend={() => void sendDraft()}
          onCancel={() => set(draftMessage, null)}
        />
      ) : null}
      <Tabs label="Agent Relay views" value={read(activeTab)} onChange={(tab) => set(activeTab, tab)}>
        <Tab value="history" label="History">
          {session && data ? (
            <Stack gap="md">
              <Relationships
                session={session}
                sessions={data.sessions}
                selectSession={selectSession}
                selectionDisabled={Boolean(draft)}
              />
              {detail ? <SessionHistory history={detail.history ?? undefined} sessionId={session.id} /> : <Skeleton label="Loading session history" />}
            </Stack>
          ) : <EmptyState title="No local sessions" />}
        </Tab>
        <Tab value="inbox" label="Inbox">
          <Inbox session={session} messages={detail?.messages} sent={sent} onMessage={openComposer} />
        </Tab>
        <Tab value="roster" label="Roster">
          <Stack gap="sm">
            <Roster agents={teammates(data?.roster ?? [], data?.sessions ?? [])} onMessage={openComposer} />
            {data ? (
              <PageControls
                label="roster page"
                offset={data.rosterOffset}
                length={data.roster.length}
                pending={!failed && data.rosterOffset !== read(rosterPage)}
                onPage={(offset) => {
                  set(rosterPage, offset)
                  read(refreshAction)()
                }}
              />
            ) : null}
          </Stack>
        </Tab>
      </Tabs>
    </Stack>
  )
}
