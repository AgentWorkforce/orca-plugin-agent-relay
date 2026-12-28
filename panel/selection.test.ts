import { assert, test } from 'orca/testing'
import { roster, sessions } from './fixtures'
import { activeSession, teammates } from './selection'

test('preserves a valid session selection and falls back when it disappears', () => {
  assert.equal(activeSession(sessions, 'session-review')?.id, 'session-review')
  assert.equal(activeSession(sessions, 'disconnected')?.id, 'session-plan')
  assert.equal(activeSession([], 'session-plan'), undefined)
})

test('filters reachable roster entries belonging to local sessions', () => {
  assert.deepEqual(teammates(roster, sessions), [roster[1]])
})
