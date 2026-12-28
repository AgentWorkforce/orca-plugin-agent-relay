import { RELAY_PAGE_SIZE } from '../bridge/protocol'
import type { RelaySend } from '../bridge/protocol'
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './index'
import { history, messages, roster, sessions, status } from './fixtures'

test('shows Relay history and navigates to the related Orca session', async () => {
  const requested: string[] = []
  const view = await mount(panel, {
    host: mockHost({
      requests: {
        'relay.status': status,
        'relay.sessions': sessions,
        'relay.roster': roster,
        'relay.history': ({ sessionId }) => {
          requested.push(sessionId)
          return sessionId === sessions[0].id ? history : null
        },
        'relay.inbox': []
      }
    })
  })
  try {
    assert.ok(view.find({ label: 'Development context' }))
    assert.ok(view.find({ text: 'Sessions in this worktree' }))
    assert.ok(view.find({ text: 'Relay message 101' }))
    assert.equal(view.find({ role: 'button', text: 'Other workspace' }), null)
    await view.press({ role: 'button', text: 'Review the settings change' })
    assert.ok(view.find({ label: 'No session messages' }))
    assert.deepEqual(requested, ['session-plan', 'session-review'])
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
  } finally {
    await view.unmount()
  }
})

test('shows inbox delivery and excludes the local roster entry', async () => {
  const view = await mount(panel, {
    host: mockHost({
      requests: {
        'relay.status': status,
        'relay.sessions': sessions,
        'relay.roster': roster,
        'relay.history': history,
        'relay.inbox': messages
      }
    })
  })
  try {
    await view.select({ label: 'Agent Relay views' }, 'inbox')
    assert.ok(view.find({ text: 'Delivered to Orca' }))
    await view.press({ label: 'Reload Relay view' })
    assert.ok(view.find({ text: 'Please review the settings panel.' }))
    await view.select({ label: 'Agent Relay views' }, 'roster')
    assert.ok(view.find({ label: 'Remote teammate' }))
    assert.equal(view.find({ label: 'Local planner' }), null)
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
  } finally {
    await view.unmount()
  }
})

test('keeps the last successful data visible after a bridge error', async () => {
  let calls = 0
  const view = await mount(panel, {
    host: mockHost({
      requests: {
        'relay.status': () => {
          if (++calls > 1) throw new Error('unavailable')
          return status
        },
        'relay.sessions': sessions,
        'relay.roster': roster,
        'relay.history': history,
        'relay.inbox': messages
      }
    })
  })
  try {
    await view.press({ label: 'Reload Relay view' })
    assert.ok(view.find({ label: 'Could not refresh Agent Relay' }))
    assert.ok(view.find({ text: 'Relay message 101' }))
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
  } finally {
    await view.unmount()
  }
})

test('sends from the selected registration and retries an uncertain send with its original request ID', async () => {
  const sent: RelaySend[] = []
  const view = await mount(panel, {
    host: mockHost({
      requests: {
        'relay.status': status,
        'relay.sessions': sessions,
        'relay.roster': roster,
        'relay.history': history,
        'relay.inbox': messages,
        'relay.send': (input) => {
          sent.push(input)
          if (sent.length === 1) throw new Error('connection interrupted')
          return { id: '102', conversationId: 'conversation-remote' }
        }
      }
    })
  })
  try {
    await view.select({ label: 'Agent Relay views' }, 'roster')
    await view.press({ role: 'button', text: 'Message Remote teammate' })
    await view.type({ label: 'Message' }, '  I can review this.  ')
    await view.press({ role: 'button', text: 'Send' })
    assert.equal(view.valueOf({ label: 'Message' }), '  I can review this.  ')
    assert.equal(sent.length, 1)
    await view.press({ role: 'button', text: 'Send' })
    assert.deepEqual(sent, [sent[0], sent[0]])
    assert.equal(sent[0].sessionId, sessions[0].id)
    assert.equal(sent[0].recipient, 'orca-teammate')
    assert.equal(sent[0].text, 'I can review this.')
    assert.ok(view.find({ text: 'Queued on Relay' }))
    assert.ok(view.find({ text: 'I can review this.' }))
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
  } finally {
    await view.unmount()
  }
})

test('keeps full text for only the expanded history entry', async () => {
  const transcript = Array.from({ length: 50 }, (_, index) => ({
    kind: 'message' as const,
    role: 'assistant',
    origin: 'orca' as const,
    shortened: true,
    text: `Session update ${index}\n${'界'.repeat(2490)}`
  }))
  const view = await mount(panel, {
    host: mockHost({
      requests: {
        'relay.status': status,
        'relay.sessions': sessions,
        'relay.roster': roster,
        'relay.history': { limited: true, entries: transcript },
        'relay.inbox': []
      }
    })
  })
  try {
    assert.ok(view.find({ type: 'Text', text: transcript[49].text }))
    assert.equal(view.find({ type: 'Text', text: transcript[48].text }), null)
    const entries = view.findAll({ type: 'Collapsible' })
    assert.equal(entries.length, 50)
    await view.toggle(entries[1])
    assert.ok(view.find({ type: 'Text', text: transcript[48].text }))
    assert.equal(view.find({ type: 'Text', text: transcript[49].text }), null)
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
  } finally {
    await view.unmount()
  }
})

test('can browse Orca peers beyond the first roster page', async () => {
  const firstPage = Array.from({ length: RELAY_PAGE_SIZE }, (_, index) => ({
    ...roster[1],
    id: `agent-${index}`,
    address: `orca-remote-${index}`,
    name: `Teammate ${index}`
  }))
  const view = await mount(panel, {
    host: mockHost({
      requests: {
        'relay.status': status,
        'relay.sessions': sessions,
        'relay.roster': ({ offset }) => offset === 0 ? firstPage : [roster[1]],
        'relay.history': history,
        'relay.inbox': messages
      }
    })
  })
  try {
    await view.select({ label: 'Agent Relay views' }, 'roster')
    assert.ok(view.find({ label: 'Teammate 199' }))
    await view.press({ role: 'button', text: 'Next roster page' })
    assert.ok(view.find({ label: 'Remote teammate' }))
    assert.equal(view.find({ label: 'Teammate 199' }), null)
    await view.press({ role: 'button', text: 'Previous roster page' })
    assert.ok(view.find({ label: 'Teammate 199' }))
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
  } finally {
    await view.unmount()
  }
})
