import { defineCheck } from 'orca/testing'
import { history, messages, roster, sessions, status } from './fixtures'

export default defineCheck({
  'needs setup': {
    requests: {
      'relay.status': { phase: 'unconfigured', updatedAt: null, problems: [] },
      'relay.sessions': [],
      'relay.roster': []
    }
  },
  connected: {
    requests: {
      'relay.status': status,
      'relay.sessions': sessions,
      'relay.roster': roster,
      'relay.history': history,
      'relay.inbox': messages
    }
  }
})
