import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SessionEvent } from './types.ts'
import { findSessionMatches } from './session-search.ts'

const events: SessionEvent[] = [
  { type: 'message', id: 'u1', at: 1, role: 'user', text: 'Find the NEEDLE in the transcript. A needle here shares one location.' },
  { type: 'message', id: 'a1', at: 2, role: 'assistant', text: 'Nothing relevant.' },
  {
    type: 'tool', id: 't1', at: 3, end: 4, name: 'needle_search', input: '{"query":"Needle"}',
    output: `${'x'.repeat(300)} needle near the end`, isError: false,
  },
]

test('session search is case-insensitive and covers messages, names, inputs and outputs', () => {
  const result = findSessionMatches(events, 'needle')
  assert.equal(result.total, 4)
  assert.deepEqual(result.matches.map((m) => [m.eventId, m.field]), [
    ['u1', 'text'],
    ['t1', 'name'],
    ['t1', 'input'],
    ['t1', 'output'],
  ])
  assert.match(result.matches[0].snippet, /NEEDLE/)
  assert.match(result.matches[3].snippet, /^…/)
  assert.match(result.matches[3].snippet, /needle near the end/)
})

test('session search caps preview locations without changing the total', () => {
  const result = findSessionMatches(events, 'needle', 2)
  assert.equal(result.total, 4)
  assert.equal(result.matches.length, 2)
  assert.deepEqual(findSessionMatches(events, 'missing'), { matches: [], total: 0 })
  assert.deepEqual(findSessionMatches(events, '  '), { matches: [], total: 0 })
})
