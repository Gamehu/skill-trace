import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

// The store reads the settings in effect, which come from the home folder and the environment.
const home = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-trace-store-'))
after(() => fs.rm(home, { recursive: true, force: true }))
process.env.HOME = home
process.env.SKILL_TRACE_CONFIG = path.join(home, 'config.json')
for (const name of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'SKILL_TRACE_CLAUDE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']) delete process.env[name]
const { loadSettings } = await import('./settings.ts')
const { store } = await import('./store.ts')

const T0 = Date.parse('2026-10-20T08:00:00Z')
const at = (s: number) => new Date(T0 + s * 1000).toISOString()
const claudeLog = path.join(home, '.claude', 'projects', 'app', 'claude-1.jsonl')
const plainClaudeLog = path.join(home, '.claude', 'projects', 'plain', 'plain.jsonl')
const codexLog = path.join(home, '.codex', 'sessions', '2026', '10', '20', 'rollout-1.jsonl')
const piLog = path.join(home, '.pi', 'agent', 'sessions', '--work-app--', 'pi-1.jsonl')
const opencodeDir = path.join(home, '.local', 'share', 'opencode')

const claudeRun = [
  { type: 'user', timestamp: at(0), uuid: 'u0', cwd: '/work/app', message: { role: 'user', content: 'tidy up' } },
  { type: 'assistant', timestamp: at(1), uuid: 'a1', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Skill', input: { skill: 'mystery' } }], stop_reason: 'tool_use' } },
  { type: 'user', timestamp: at(2), uuid: 'u2', isMeta: true, message: { role: 'user', content: [{ type: 'text', text: 'Base directory for this skill: /gone/mystery\n\n# Mystery' }] } },
]
const plainClaudeRun = [
  { type: 'user', timestamp: at(40), uuid: 'pu0', cwd: '/work/plain', message: { role: 'user', content: 'ordinary-needle without any skill' } },
  { type: 'assistant', timestamp: at(41), uuid: 'pa0', message: { id: 'pm0', role: 'assistant', content: [{ type: 'text', text: 'A plain assistant reply.' }] } },
]
const codexRun = (callId: string, s: number) => [
  { timestamp: at(s), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: `request ${callId}` }] } },
  { timestamp: at(s + 1), type: 'response_item', payload: { type: 'function_call', call_id: callId, name: 'exec_command', arguments: '{"cmd":"cat /gone/skills/mystery/SKILL.md"}' } },
]
const jsonl = (recs: unknown[]) => recs.map((r) => JSON.stringify(r)).join('\n') + '\n'

const piRun = [
  { type: 'session', version: 3, id: 'pi-1', timestamp: at(0), cwd: '/work/app' },
  { type: 'message', id: 'u0', parentId: null, timestamp: at(30), message: { role: 'user', content: [{ type: 'text', text: 'request p1' }] } },
  { type: 'message', id: 'a0', parentId: 'u0', timestamp: at(31), message: { role: 'assistant', content: [{ type: 'toolCall', id: 'r1', name: 'read', arguments: { path: '/gone/skills/mystery/SKILL.md' } }] } },
]

await fs.mkdir(path.dirname(claudeLog), { recursive: true })
await fs.mkdir(path.dirname(plainClaudeLog), { recursive: true })
await fs.mkdir(path.dirname(codexLog), { recursive: true })
await fs.mkdir(path.dirname(piLog), { recursive: true })
await fs.writeFile(claudeLog, jsonl(claudeRun))
await fs.writeFile(plainClaudeLog, jsonl(plainClaudeRun))
await fs.writeFile(codexLog, jsonl(codexRun('c1', 10)))
await fs.writeFile(piLog, jsonl(piRun))
await loadSettings()
await store.reload()

test('a changed file is routed to the session log it belongs to', () => {
  assert.deepEqual(store.sessionSource(claudeLog), { agent: 'claude-code', file: claudeLog })
  assert.deepEqual(store.sessionSource(codexLog), { agent: 'codex', file: codexLog })
  assert.deepEqual(store.sessionSource(piLog), { agent: 'pi', file: piLog })
  // Subagent logs one level deeper are not Claude Code sessions.
  assert.equal(store.sessionSource(path.join(path.dirname(claudeLog), 'claude-1', 'subagents', 'a.jsonl')), null)
  const db = path.join(opencodeDir, 'opencode.db')
  assert.deepEqual(store.sessionSource(`${db}-wal`), { agent: 'opencode', file: db })
  assert.equal(store.sessionSource(path.join(opencodeDir, 'xopencode.db')), null)
  assert.equal(store.sessionSource(path.join(home, 'notes.jsonl')), null)
})

test('an unscanned skill run by three agents is one entry listing all of them', () => {
  const mystery = store.listSkills().filter((s) => s.name === 'mystery')
  assert.equal(mystery.length, 1)
  assert.deepEqual([...mystery[0].agents].sort(), ['claude-code', 'codex', 'pi'])
  assert.equal(mystery[0].stats.runs, 3)
})

test('refreshing a Codex rollout reports its session only when its runs changed', async () => {
  const source = store.sessionSource(codexLog)!
  assert.deepEqual(await store.refreshSession(source), [])
  await fs.appendFile(codexLog, jsonl(codexRun('c2', 20)))
  assert.deepEqual(await store.refreshSession(source), ['rollout-1'])
  assert.equal(store.listRuns({}).filter((r) => r.agent === 'codex').length, 2)
})

test('run lists carry only audit summaries while run details retain evidence', () => {
  const summary = store.listRuns({})[0]
  const detail = store.getRun(summary.id)
  assert.deepEqual(Object.keys(summary.audit).sort(), ['counts', 'total'])
  assert.equal(summary.audit.total, detail?.audit.total)
  assert.ok(Array.isArray(detail?.audit.findings))
})

test('session search includes ordinary conversations and returns navigable detail matches', () => {
  const result = store.listSessions({ query: 'ORDINARY-NEEDLE' })
  assert.equal(result.totalSessions, 1)
  assert.equal(result.totalMatches, 1)
  assert.equal(result.sessions[0].session.id, 'claude-code:plain')
  assert.equal(result.sessions[0].session.runCount, 0)
  assert.equal(result.sessions[0].matches[0].field, 'text')
  const detail = store.getSession('claude-code:plain', 'ordinary-needle')
  assert.equal(detail?.events.length, 2)
  assert.equal(detail?.matches[0].eventId, 'pu0')
  assert.equal(store.listSessions({ query: 'ordinary-needle', scope: 'codex' }).totalSessions, 0)
})

test('refreshing a session replaces a run when text changes without a new event or timestamp', async () => {
  const source = store.sessionSource(codexLog)!
  const reply = (text: string) => JSON.stringify({ timestamp: at(22), type: 'response_item', payload: {
    type: 'message', role: 'assistant', content: [{ text }],
  } })
  await fs.appendFile(codexLog, `${reply('First answer')}\n`)
  assert.deepEqual(await store.refreshSession(source), ['rollout-1'])
  const before = await fs.readFile(codexLog, 'utf8')
  await fs.writeFile(codexLog, before.replace(reply('First answer'), reply('Revised answer')))
  assert.deepEqual(await store.refreshSession(source), ['rollout-1'])
  assert.equal(store.getRun('codex:rollout-1:c2:mystery')?.result, 'Revised answer')
})

test('a conversation-only refresh notifies search without changing skill runs', async () => {
  const before = store.listRuns({}).length
  await fs.appendFile(plainClaudeLog, jsonl([
    { type: 'assistant', timestamp: at(42), uuid: 'pa1', message: { id: 'pm1', role: 'assistant', content: [{ type: 'text', text: 'later-keyword in an ordinary reply' }] } },
  ]))
  assert.deepEqual(await store.refreshSession({ agent: 'claude-code', file: plainClaudeLog }), ['plain'])
  assert.equal(store.listRuns({}).length, before)
  assert.equal(store.listSessions({ query: 'later-keyword' }).totalSessions, 1)
  assert.equal(store.getSession('claude-code:plain', 'later-keyword')?.matches[0].eventId, 'pa1-t0')
})
