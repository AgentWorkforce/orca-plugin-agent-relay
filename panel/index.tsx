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
  rosterOffset: number
}

type SessionDetail = {
  id: string
  history: OrcaRelayHistory | null
  messages: RelayInboxMessage[]
}

type Draft = Omit<RelaySend, 'requestId'> & {
  pending: boolean
  unconfirmed: boolean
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

function localSession(sessions: OrcaRelaySession[]) {
  const offset = read(sessionPage)
  return activeSession(sessions.slice(offset, offset + RELAY_PAGE_SIZE), read(selectedId))
}

async function loadSessions(options: { signal: AbortSignal; timeoutMs: number }) {
  const sessions = new Map<string, OrcaRelaySession>()
  for (let offset = 0; ; offset += RELAY_PAGE_SIZE) {
    const page = await plugin.request('relay.sessions', { offset }, options)
    const previous = sessions.size
    for (const session of page) sessions.set(session.id, session)
    if (page.length < RELAY_PAGE_SIZE || sessions.size === previous) break
  }
  return [...sessions.values()]
}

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
      const rosterOffset = read(rosterPage)
      const [status, sessions, roster] = await Promise.all([
        plugin.request('relay.status', {}, options),
        loadSessions(options),
        plugin.request('relay.roster', { offset: rosterOffset }, options)
      ])
      if (ctx.signal.aborted) return
      set(overview, { status, sessions, roster, rosterOffset })
      const preferred = read(selectedId)
      const selectedIndex = sessions.findIndex((session) => session.id === preferred)
      const lastPage = Math.floor(Math.max(0, sessions.length - 1) / RELAY_PAGE_SIZE) * RELAY_PAGE_SIZE
      set(sessionPage, selectedIndex < 0
        ? Math.min(read(sessionPage), lastPage)
        : Math.floor(selectedIndex / RELAY_PAGE_SIZE) * RELAY_PAGE_SIZE)
      const session = localSession(sessions)
      if (!session) {
        set(details, null)
      } else {
        const input = { sessionId: session.id }
        const [history, messages] = await Promise.all([
          plugin.request('relay.history', input, options),
          plugin.request('relay.inbox', input, options)
        ])
        if (ctx.signal.aborted) return
        if (localSession(sessions)?.id === session.id) {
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
  if (read(draftMessage)) return
  const index = read(overview)?.sessions.findIndex((session) => session.id === id) ?? -1
  if (index >= 0) set(sessionPage, Math.floor(index / RELAY_PAGE_SIZE) * RELAY_PAGE_SIZE)
  set(selectedId, id)
  read(refreshAction)()
}

function compose(session: OrcaRelaySession, recipient: string) {
  if (read(draftMessage)) return
  set(draftMessage, { sessionId: session.id, recipient, text: '', pending: false, unconfirmed: false })
}

async function sendDraft() {
  const draft = read(draftMessage)
  if (!draft || draft.pending || draft.unconfirmed || !draft.text.trim()) return
  const { sessionId, recipient, text } = draft
  const requestId = globalThis.crypto.randomUUID()
  set(draftMessage, { ...draft, pending: true })
  try {
    const receipt = await plugin.request('relay.send', { sessionId, recipient, text: text.trim(), requestId })
    update(sentMessages, (messages) => [{ ...receipt, sessionId, recipient, text: text.trim() }, ...messages].slice(0, 30))
    set(draftMessage, null)
    set(activeTab, 'inbox')
  } catch {
    set(draftMessage, { ...draft, pending: false, unconfirmed: true })
  }
}

function PageControls({
  label, offset, hasNext, pending, onPage
}: {
  label: string
  offset: number
  hasNext: boolean
  pending: boolean
  onPage: (offset: number) => void
}) {
  if (offset === 0 && !hasNext) return null
  return (
    <Row gap="xs" justify="between" wrap>
      <Button disabled={pending || offset === 0} variant="ghost" onPress={() => onPage(offset - RELAY_PAGE_SIZE)}>
        Previous {label}
      </Button>
      <Button disabled={pending || !hasNext} variant="ghost" onPress={() => onPage(offset + RELAY_PAGE_SIZE)}>
        Next {label}
      </Button>
    </Row>
  )
}

export default function RelayPanel() {
  const data = read(overview)
  const sessionOffset = read(sessionPage)
  const localOptions = data?.sessions.slice(sessionOffset, sessionOffset + RELAY_PAGE_SIZE) ?? []
  const session = activeSession(localOptions, read(selectedId))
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
          options={localOptions.map((item) => ({ value: item.id, label: sessionTitle(item) }))}
          disabled={Boolean(draft)}
          onChange={selectSession}
        />
      ) : null}
      {data ? (
        <PageControls
          label="local sessions"
          offset={sessionOffset}
          hasNext={data.sessions.length > sessionOffset + RELAY_PAGE_SIZE}
          pending={Boolean(draft)}
          onPage={(offset) => {
            if (read(draftMessage)) return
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
          unconfirmed={draft.unconfirmed}
          onChange={(text) => update(draftMessage, (current) =>
            !current || current.pending || current.unconfirmed ? current : { ...current, text }
          )}
          onSend={() => void sendDraft()}
          onCancel={() => update(draftMessage, (current) => current?.pending ? current : null)}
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
                hasNext={data.roster.length === RELAY_PAGE_SIZE}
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
