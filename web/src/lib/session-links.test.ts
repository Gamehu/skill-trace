import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sessionApiPath, sessionPath } from './session-links.ts'

test('an agent-prefixed session id survives the wouter route-to-API handoff', () => {
  const id = 'claude-code:demo-plain-conversation'
  // wouter uses decodeURI, which deliberately leaves an encoded colon untouched.
  const routedId = decodeURI(sessionPath(id)).slice('/sessions/'.length)
  assert.equal(routedId, id)
  assert.equal(
    sessionApiPath(routedId, 'payment failed'),
    '/api/sessions/claude-code:demo-plain-conversation?q=payment%20failed',
  )
})
