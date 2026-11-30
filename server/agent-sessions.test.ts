import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { loadCodexSessions, loadOpenCodeDb, loadPiSessions, parseCodexConversation, parseCodexTranscript, parseOpenCodeRows, parsePiConversation, parsePiTranscript, type OpenCodeRow } from './agent-sessions.ts'
import { findSessionMatches } from './session-search.ts'

const T0 = Date.parse('2026-10-20T08:00:00Z')
const timestamp = (seconds: number) => new Date(T0 + seconds * 1000).toISOString()
const codex = (seconds: number, type: string, payload: unknown) => JSON.stringify({ timestamp: timestamp(seconds), type, payload })
const user = (seconds: number, text: string) => codex(seconds, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] })
const said = (seconds: number, text: string) => codex(seconds, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
const event = (seconds: number, type: string) => codex(seconds, 'event_msg', { type })
const readSkill = (seconds: number, callId: string, skill: string) =>
  codex(seconds, 'response_item', { type: 'function_call', call_id: callId, name: 'exec_command', arguments: `{"cmd":"cat /home/me/.codex/skills/${skill}/SKILL.md"}` })
const output = (seconds: number, callId: string, text: unknown) => codex(seconds, 'response_item', { type: 'function_call_output', call_id: callId, output: text })
const usage = (seconds: number, input: number, out: number) => codex(seconds, 'token_usage_record', { turn_token_usage: { input_tokens: input, output_tokens: out } })

test('Codex SKILL.md read starts a run with following tools and answer', () => {
  const raw = [
    codex(0, 'session_meta', { cwd: '/work/app' }),
    user(1, 'review this change'),
    codex(2, 'response_item', { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: 'await tools.exec_command({cmd:"cat /home/me/.codex/skills/review/SKILL.md"})' }),
    codex(3, 'response_item', { type: 'custom_tool_call_output', call_id: 'c1', output: '# Review' }),
    codex(4, 'response_item', { type: 'function_call', call_id: 'c2', name: 'exec_command', arguments: '{"cmd":"git diff"}' }),
    output(5, 'c2', 'one changed file'),
    said(6, 'Looks good.'),
    event(7, 'task_complete'),
  ].join('\n')
  const { cwd, runs } = parseCodexTranscript(raw, { sessionId: 's1', mtimeMs: T0, now: T0 + 60_000 })
  assert.equal(cwd, '/work/app')
  assert.equal(runs.length, 1)
  assert.equal(runs[0].skill, 'review')
  assert.equal(runs[0].baseDir, '/home/me/.codex/skills/review')
  assert.equal(runs[0].prompt, 'review this change')
  assert.equal(runs[0].status, 'done')
  assert.equal(runs[0].toolCalls, 2)
  assert.equal(runs[0].result, 'Looks good.')
  assert.deepEqual(runs[0].audit.coverage, ['instructions-unavailable', 'exec-opaque'])
  const tool = runs[0].events.find((e) => e.type === 'tool' && e.id === 'c2')
  assert.equal(tool?.type === 'tool' ? tool.output : null, 'one changed file')
})

test('Codex does not count a SKILL.md path written into a patch as a run', () => {
  const raw = [
    user(0, 'add a fixture'),
    codex(1, 'response_item', { type: 'custom_tool_call', call_id: 'patch', name: 'exec', input: 'await tools.apply_patch("+ await tools.exec_command({cmd: cat /home/me/.codex/skills/review/SKILL.md})")' }),
    output(2, 'patch', 'Done'),
    event(3, 'task_complete'),
  ].join('\n')
  assert.equal(parseCodexTranscript(raw, { sessionId: 'fixture', mtimeMs: T0, now: T0 + 60_000 }).runs.length, 0)
})

test('Codex does not count a SKILL.md path far from the read command in a shell script', () => {
  const script = `cat notes.txt; python3 - <<'EOF'\n# ${'x'.repeat(300)}\nprint("/home/me/.codex/skills/review/SKILL.md")\nEOF`
  const raw = [
    user(0, 'tidy the notes'),
    codex(1, 'response_item', { type: 'function_call', call_id: 'c1', name: 'exec_command', arguments: JSON.stringify({ cmd: script }) }),
    output(2, 'c1', 'ok'),
  ].join('\n')
  assert.equal(parseCodexTranscript(raw, { sessionId: 'script', mtimeMs: T0, now: T0 + 60_000 }).runs.length, 0)
})

test('Codex gives each skill read in one call a run holding that read, and the following work to the last', () => {
  const read = (skill: string) => `tools.exec_command({cmd:"cat /home/me/.codex/skills/${skill}/SKILL.md"})`
  const result = (skill: string) => JSON.stringify({ status: 'fulfilled', value: { output: `---\nname: ${skill}\n---\n# ${skill}` } })
  const raw = [
    user(0, 'design the page'),
    codex(1, 'response_item', { type: 'custom_tool_call', call_id: 'both', name: 'exec', input: `await Promise.allSettled([\n${read('brainstorm')},\n${read('frontend')}\n])` }),
    output(2, 'both', [{ type: 'input_text', text: 'Script completed\nOutput:\n' }, { type: 'input_text', text: `${result('brainstorm')}\n${result('frontend')}` }]),
    codex(3, 'response_item', { type: 'function_call', call_id: 'build', name: 'exec_command', arguments: '{"cmd":"npm run build"}' }),
    output(4, 'build', 'built'),
    said(5, 'Page designed.'),
    event(6, 'task_complete'),
  ].join('\n')
  const { runs } = parseCodexTranscript(raw, { sessionId: 'batch', mtimeMs: T0, now: T0 + 3600_000 })
  assert.deepEqual(
    runs.map((r) => [r.skill, r.toolCalls, r.status, r.loaded, r.endedAt - T0]),
    [
      ['brainstorm', 1, 'done', '---\nname: brainstorm\n---\n# brainstorm', 2000],
      ['frontend', 2, 'done', '---\nname: frontend\n---\n# frontend', 6000],
    ],
  )
})

test('Codex keeps tool work after an assistant message inside the same request', () => {
  const raw = [
    user(0, 'investigate'),
    codex(1, 'response_item', { type: 'custom_tool_call', call_id: 'read', name: 'exec', input: 'await tools.exec_command({cmd:"cat /home/me/.codex/skills/investigate/SKILL.md"})' }),
    said(2, 'First finding.'),
    codex(3, 'response_item', { type: 'function_call', call_id: 'more', name: 'exec_command', arguments: '{"cmd":"git status"}' }),
    output(4, 'more', 'clean'),
    user(10, 'next request'),
  ].join('\n')
  const { runs } = parseCodexTranscript(raw, { sessionId: 'followup', mtimeMs: T0, now: T0 + 60_000 })
  assert.equal(runs.length, 1)
  assert.equal(runs[0].endedAt, T0 + 4000)
  assert.equal(runs[0].toolCalls, 2)
})

test('Codex skips the context it sends as user messages and keeps a reply to the run’s question in the run', () => {
  const raw = [
    codex(0, 'session_meta', { cwd: '/work/app' }),
    event(1, 'task_started'),
    user(1, '# AGENTS.md instructions for /work/app\n\n<INSTRUCTIONS>\nBe brief.\n</INSTRUCTIONS>'),
    user(1, '<environment_context>\n  <cwd>/work/app</cwd>\n</environment_context>'),
    user(2, '<in-app-browser-context>\nOne tab.\n</in-app-browser-context>\n\n## My request:\nplan the release'),
    usage(3, 100, 10),
    readSkill(4, 'c1', 'plan'),
    output(5, 'c1', [{ type: 'input_text', text: 'Script completed\nOutput:\n' }, { type: 'input_text', text: JSON.stringify({ value: { output: '---\nname: plan\n---\n# Plan\nSteps.' } }) }]),
    codex(6, 'response_item', { type: 'function_call', call_id: 'c2', name: 'mcp__github__search_issues', arguments: '{"q":"release"}' }),
    output(6, 'c2', '[]'),
    said(7, 'Which release should I plan?'),
    usage(7, 150, 30),
    event(8, 'task_complete'),
    event(9, 'task_started'),
    user(9, '2'),
    said(10, 'Planned release 2.'),
    usage(10, 40, 5),
    event(11, 'task_complete'),
    event(20, 'task_started'),
    user(20, 'something else entirely'),
  ].join('\n')
  const { runs } = parseCodexTranscript(raw, { sessionId: 'reply', mtimeMs: T0 + 20_000, now: T0 + 21_000 })
  assert.equal(runs.length, 1)
  const run = runs[0]
  assert.equal(run.prompt, 'plan the release')
  assert.equal(run.loaded, '---\nname: plan\n---\n# Plan\nSteps.')
  assert.equal(run.status, 'done')
  assert.equal(run.humanTurns, 1)
  assert.deepEqual(run.events.filter((e) => e.type === 'human').map((e) => e.type === 'human' && [e.kind, e.text]), [['reply', '2']])
  assert.equal(run.result, 'Planned release 2.')
  // Usage before the skill was read belongs to the request, not the run; each turn's totals start again from zero.
  assert.deepEqual(run.tokens, { input: 90, output: 25, cacheRead: 0, cacheWrite: 0 })
  const kinds = run.events.flatMap((e) => (e.type === 'tool' ? [e.kind] : []))
  assert.deepEqual(kinds, ['exec', 'mcp'])
})

test('Codex records a structured question reply even when the assistant did not ask in its last message', () => {
  const reply = '<send_user_message_question_reply>\n' + JSON.stringify([{ questionItemId: 'q1', answer: 'Both agents' }]) + '\n</send_user_message_question_reply>'
  const raw = [
    user(0, 'check the agents'),
    readSkill(1, 'read', 'investigate'),
    output(2, 'read', '# Investigate'),
    event(3, 'task_complete'),
    user(4, reply),
    said(5, 'Both agents checked.'),
    event(6, 'task_complete'),
  ].join('\n')
  const [run] = parseCodexTranscript(raw, { sessionId: 'structured-reply', mtimeMs: T0, now: T0 + 60_000 }).runs
  assert.equal(run.humanTurns, 1)
  assert.deepEqual(run.events.filter((e) => e.type === 'human').map((e) => e.type === 'human' && [e.kind, e.text]), [['reply', 'Both agents']])
  assert.equal(run.result, 'Both agents checked.')
})

test('Codex records files named by a successful apply_patch call', () => {
  const raw = [
    codex(0, 'session_meta', { cwd: '/work/app' }),
    user(0, 'add a page'),
    readSkill(1, 'read', 'frontend'),
    output(2, 'read', '# Frontend'),
    codex(3, 'response_item', { type: 'function_call', call_id: 'patch', name: 'apply_patch', arguments: '*** Begin Patch\n*** Add File: /work/app/page.tsx\n+export default function Page() {}\n*** End Patch' }),
    output(4, 'patch', 'Success.'),
    event(5, 'task_complete'),
  ].join('\n')
  const [run] = parseCodexTranscript(raw, { sessionId: 'files', mtimeMs: T0, now: T0 + 60_000 }).runs
  assert.equal(run.filesChanged, 1)
  assert.deepEqual(run.outcome.files.map((file) => [file.path, file.op]), [['page.tsx', 'create']])
})

test('Codex run status at the end of the log follows the turn and the file’s age', () => {
  const start = [event(0, 'task_started'), user(0, 'review'), readSkill(1, 'c1', 'review'), output(2, 'c1', 'ok')]
  const status = (lines: string[], mtimeMs: number) => parseCodexTranscript(lines.join('\n'), { sessionId: 's', mtimeMs, now: T0 + 30_000 }).runs[0]

  const steered = status([...start, user(3, 'also check the tests'), said(4, 'Done.'), event(5, 'task_complete')], T0 + 5000)
  assert.equal(steered.status, 'done')
  assert.deepEqual(steered.events.filter((e) => e.type === 'human').map((e) => e.type === 'human' && e.kind), ['steer'])

  assert.equal(status(start, T0 + 25_000).status, 'running')
  assert.equal(status(start, T0 - 3600_000).status, 'interrupted')
  assert.equal(status([...start, said(3, 'Should I fix it?'), event(4, 'task_complete')], T0 + 25_000).status, 'waiting')
  assert.equal(status([...start, event(3, 'turn_aborted')], T0 + 25_000).status, 'interrupted')
})

test('Codex rollouts that cannot be read are skipped', { skip: process.getuid?.() === 0 && 'root can read any file' }, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-trace-codex-'))
  const readable = path.join(root, 'rollout-a.jsonl')
  const locked = path.join(root, 'rollout-b.jsonl')
  await fs.writeFile(readable, user(0, 'hello'))
  await fs.writeFile(locked, user(0, 'hello'))
  await fs.chmod(locked, 0o000)
  t.after(async () => {
    await fs.chmod(locked, 0o600)
    await fs.rm(root, { recursive: true, force: true })
  })
  const sessions = await loadCodexSessions([root])
  assert.deepEqual(sessions.map((s) => s.file), [readable])
})

test('a complete Codex conversation includes ordinary messages and untruncated tool output', () => {
  const longOutput = `${'y'.repeat(20_100)} codex needle`
  const { cwd, events } = parseCodexConversation([
    codex(0, 'session_meta', { cwd: '/work/plain' }),
    user(1, 'find the timeout'),
    codex(2, 'response_item', { type: 'function_call', call_id: 'search', name: 'exec_command', arguments: '{"cmd":"rg timeout"}' }),
    output(3, 'search', longOutput),
    said(4, 'Found it.'),
  ].join('\n'))
  assert.equal(cwd, '/work/plain')
  assert.deepEqual(events.map((e) => e.type), ['message', 'tool', 'message'])
  const tool = events[1]
  assert.equal(tool.type, 'tool')
  if (tool.type === 'tool') {
    assert.equal(tool.output, longOutput)
    assert.equal(tool.end, T0 + 3000)
  }
})

const row = (seconds: number, overrides: Partial<OpenCodeRow>): OpenCodeRow => ({
  sessionId: 's1', id: `p${seconds}`, messageId: `m${seconds}`, at: T0 + seconds * 1000,
  cwd: '/work/app', role: 'assistant', type: 'text', tool: null, name: null, title: null,
  input: null, filePath: null, output: null, text: null, synthetic: null, status: null, start: null, end: null,
  model: 'test-model', completed: null, finish: null,
  inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null,
  ...overrides,
})
const skillCall = (seconds: number, overrides: Partial<OpenCodeRow> = {}) =>
  row(seconds, { id: `skill${seconds}`, type: 'tool', tool: 'skill', name: 'charts', start: T0 + seconds * 1000, output: '# Charts', status: 'completed', ...overrides })

test('OpenCode conversations without skills retain complete searchable events', () => {
  const longOutput = `${'o'.repeat(20_100)} opencode needle`
  const [session] = parseOpenCodeRows([
    row(0, { role: 'user', text: 'find the build error' }),
    row(1, { type: 'tool', tool: 'bash', input: '{"command":"npm test"}', output: longOutput, status: 'completed' }),
    row(2, { text: 'Found the failure.' }),
  ], '/data/opencode.db', T0)
  assert.equal(session.agent, 'opencode')
  assert.equal(session.runs.length, 0)
  assert.deepEqual(session.events.map((e) => e.type), ['message', 'tool', 'message'])
  const tool = session.events[1]
  assert.equal(tool.type, 'tool')
  if (tool.type === 'tool') assert.equal(tool.output, longOutput)
})

test('OpenCode skill tool starts a run and stops at its last event before the next request', () => {
  const rows = [
    row(0, { role: 'user', text: 'make a chart' }),
    skillCall(1, { end: T0 + 1100 }),
    row(2, { type: 'tool', tool: 'bash', title: 'Build chart', input: '{"command":"make"}', output: 'ok', start: T0 + 2000, end: T0 + 2500,
      inputTokens: 10, outputTokens: 5 }),
    row(3, { text: 'Chart created.', inputTokens: 4, outputTokens: 6 }),
    row(3600, { role: 'user', text: 'unrelated request' }),
  ]
  const sessions = parseOpenCodeRows(rows, '/data/opencode.db', T0, T0 + 7200_000)
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].runs.length, 1)
  const run = sessions[0].runs[0]
  assert.equal(run.skill, 'charts')
  assert.equal(run.status, 'done')
  assert.equal(run.prompt, 'make a chart')
  assert.equal(run.toolCalls, 1)
  assert.equal(run.result, 'Chart created.')
  assert.equal(run.endedAt, T0 + 3000)
  assert.equal(run.events[0].type === 'tool' && run.events[0].kind, 'exec')
  assert.deepEqual(run.tokens, { input: 14, output: 11, cacheRead: 0, cacheWrite: 0 })
})

test('OpenCode counts the skill message tokens once and records files written by tools', () => {
  const rows = [
    row(0, { role: 'user', text: 'make a page' }),
    skillCall(1, { messageId: 'assistant-1', inputTokens: 12, outputTokens: 3 }),
    row(2, { messageId: 'assistant-1', text: 'Using the page skill.', inputTokens: 12, outputTokens: 3 }),
    row(3, { type: 'tool', tool: 'write', input: JSON.stringify({ filePath: '/work/app/page.tsx', content: 'export default function Page() {}' }),
      status: 'completed', start: T0 + 3000, end: T0 + 3500, inputTokens: 4, outputTokens: 2 }),
  ]
  const [run] = parseOpenCodeRows(rows, '/data/opencode.db', T0, T0 + 3600_000)[0].runs
  assert.deepEqual(run.tokens, { input: 16, output: 5, cacheRead: 0, cacheWrite: 0 })
  assert.equal(run.filesChanged, 1)
  assert.equal(run.audit.counts.low, 1)
  assert.deepEqual(run.outcome.files.map((file) => file.path), ['page.tsx'])
})

test('OpenCode counts one assistant message only once when it calls two skills', () => {
  const rows = [
    row(0, { role: 'user', text: 'compare two skills' }),
    skillCall(1, { messageId: 'assistant-1', inputTokens: 12_722, outputTokens: 289 }),
    skillCall(2, { messageId: 'assistant-1', name: 'tables', inputTokens: 12_722, outputTokens: 289 }),
  ]
  const runs = parseOpenCodeRows(rows, '/data/opencode.db', T0, T0 + 3600_000)[0].runs
  assert.equal(runs.length, 2)
  assert.equal(runs.reduce((sum, run) => sum + run.tokens.input, 0), 12_722)
  assert.equal(runs.reduce((sum, run) => sum + run.tokens.output, 0), 289)
})

test('OpenCode keeps a write path extracted before a long tool input is truncated', () => {
  const rows = [
    row(0, { role: 'user', text: 'write a large file' }),
    skillCall(1),
    row(2, { type: 'tool', tool: 'write', input: '{"content":"' + 'x'.repeat(20_000), filePath: '/work/app/large.ts',
      status: 'completed', start: T0 + 2000, end: T0 + 2500 }),
  ]
  const [run] = parseOpenCodeRows(rows, '/data/opencode.db', T0, T0 + 3600_000)[0].runs
  assert.deepEqual(run.outcome.files.map((file) => file.path), ['large.ts'])
})

test('OpenCode run status at the end of a session follows its last message and that session’s age', () => {
  const now = T0 + 86_400_000
  const recent = (s: number) => 86_400 - 60 + s
  const rows = [
    // Still working: the assistant's message is not completed and the session was written a minute ago.
    skillCall(recent(0), { sessionId: 'live' }),
    row(recent(1), { sessionId: 'live', type: 'tool', tool: 'bash', start: T0 + recent(1) * 1000, status: 'running' }),
    // Abandoned a day ago right after loading the skill.
    skillCall(0, { sessionId: 'old' }),
    // Finished its turn on a question a minute ago.
    skillCall(recent(0), { sessionId: 'asks', completed: T0 + recent(0) * 1000, finish: 'tool-calls' }),
    row(recent(2), { sessionId: 'asks', messageId: 'm-asks', text: 'Should I use a bar chart?', completed: T0 + recent(3) * 1000, finish: 'stop' }),
  ]
  const status = Object.fromEntries(parseOpenCodeRows(rows, '/data/opencode.db', now, now).map((s) => [s.id, s.runs[0].status]))
  assert.deepEqual(status, { live: 'running', old: 'interrupted', asks: 'waiting' })
})

test('OpenCode keeps a reply to the run’s question in the run and ignores text it adds itself', () => {
  const rows = [
    row(0, { role: 'user', text: 'make a chart' }),
    skillCall(1),
    row(2, { text: 'Should I use a bar chart?', completed: T0 + 2500, finish: 'stop' }),
    row(3, { role: 'user', text: 'Called the skill tool with the following input', synthetic: 1 }),
    row(3, { role: 'user', text: 'yes' }),
    row(4, { messageId: 'm4', text: 'Bar chart created.', completed: T0 + 4500, finish: 'stop' }),
  ]
  const [run] = parseOpenCodeRows(rows, '/data/opencode.db', T0, T0 + 3600_000)[0].runs
  assert.equal(run.status, 'done')
  assert.equal(run.humanTurns, 1)
  assert.equal(run.result, 'Bar chart created.')
})

test('OpenCode sessions are read from its SQLite database', async (t) => {
  const { DatabaseSync } = await import('node:sqlite')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-trace-opencode-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const dbPath = path.join(dir, 'opencode.db')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT);
    CREATE TABLE message (id TEXT PRIMARY KEY, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, session_id TEXT, message_id TEXT, time_created INTEGER, data TEXT);
  `)
  const sessionRow = db.prepare('INSERT INTO session_v2 VALUES (?, ?)')
  sessionRow.run('s1', '/work/app')
  sessionRow.run('s2', '/work/plain')
  const message = db.prepare('INSERT INTO message VALUES (?, ?)')
  message.run('m1', JSON.stringify({ role: 'user' }))
  message.run('m2', JSON.stringify({ role: 'assistant', modelID: 'test-model', time: { completed: T0 + 3000 }, finish: 'stop', tokens: { input: 7, output: 3, cache: { read: 1, write: 0 } } }))
  message.run('m3', JSON.stringify({ role: 'user' }))
  const part = db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)')
  part.run('p1', 's1', 'm1', T0, JSON.stringify({ type: 'text', text: 'make a chart' }))
  part.run('p2', 's1', 'm2', T0 + 1000, JSON.stringify({ type: 'tool', tool: 'skill', state: { status: 'completed', input: { name: 'charts' }, output: '# Charts', time: { start: T0 + 1000, end: T0 + 1100 } } }))
  part.run('p3', 's1', 'm2', T0 + 2000, JSON.stringify({ type: 'text', text: 'Chart created.' }))
  part.run('p4', 's2', 'm3', T0 + 2000, JSON.stringify({ type: 'text', text: 'ordinary conversation without skills' }))
  db.close()

  const sessions = await loadOpenCodeDb(dbPath)
  assert.equal(sessions?.length, 2)
  assert.equal(sessions?.find((s) => s.id === 's2')?.runs.length, 0)
  assert.equal(sessions?.find((s) => s.id === 's2')?.events[0]?.type, 'message')
  const [run] = sessions![0].runs
  assert.equal(sessions![0].file, `${dbPath}#s1`)
  assert.equal(run.skill, 'charts')
  assert.equal(run.prompt, 'make a chart')
  assert.equal(run.loaded, '# Charts')
  assert.equal(run.result, 'Chart created.')
  assert.equal(run.model, 'test-model')
})

test('OpenCode reads ordinary sessions and skill runs across batch boundaries', async (t) => {
  const { DatabaseSync } = await import('node:sqlite')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-trace-opencode-batches-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const dbPath = path.join(dir, 'opencode.db')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT);
    CREATE TABLE message (id TEXT PRIMARY KEY, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, session_id TEXT, message_id TEXT, time_created INTEGER, data TEXT);
  `)
  const sessionRow = db.prepare('INSERT INTO session_v2 VALUES (?, ?)')
  const message = db.prepare('INSERT INTO message VALUES (?, ?)')
  const part = db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)')
  for (let i = 0; i < 21; i++) {
    const id = `s${String(i).padStart(2, '0')}`
    sessionRow.run(id, '/work/plain')
    message.run(`m-${id}`, JSON.stringify({ role: 'user' }))
    part.run(`p-${id}`, id, `m-${id}`, T0 + i * 1000, JSON.stringify({ type: 'text', text: `shared-keyword conversation ${i}` }))
  }
  message.run('m-skill', JSON.stringify({ role: 'assistant' }))
  part.run('p-skill', 's20', 'm-skill', T0 + 21_000, JSON.stringify({
    type: 'tool', tool: 'skill', state: { input: { name: 'charts' }, output: '# Charts', status: 'completed' },
  }))
  db.close()

  const sessions = await loadOpenCodeDb(dbPath)
  assert.equal(sessions?.length, 21)
  assert.equal(new Set(sessions?.map((s) => s.id)).size, 21)
  assert.equal(sessions?.find((s) => s.id === 's20')?.runs[0]?.skill, 'charts')
  const matches = (sessions ?? []).reduce((n, s) => n + findSessionMatches(s.events, 'shared-keyword').total, 0)
  assert.equal(matches, 21)
})

test('An OpenCode database that cannot be queried is reported once and yields null', async (t) => {
  const { DatabaseSync } = await import('node:sqlite')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-trace-opencode-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const dbPath = path.join(dir, 'opencode.db')
  new DatabaseSync(dbPath).close()
  const warn = t.mock.method(console, 'warn', () => {})
  assert.equal(await loadOpenCodeDb(dbPath), null)
  assert.equal(await loadOpenCodeDb(dbPath), null)
  assert.equal(warn.mock.callCount(), 1)
  assert.deepEqual(await loadOpenCodeDb(path.join(dir, 'missing.db')), [])
})

// Pi session entries: v3 tree JSONL, messages carry their role inside a `message` field.
const pi = (seconds: number, entry: Record<string, unknown>) => JSON.stringify({ timestamp: timestamp(seconds), ...entry })
const piUser = (seconds: number, id: string, text: string) =>
  pi(seconds, { type: 'message', id, parentId: null, message: { role: 'user', content: [{ type: 'text', text }] } })
const piText = (seconds: number, id: string, text: string, usage?: Record<string, number>) =>
  pi(seconds, { type: 'message', id, parentId: null, message: { role: 'assistant', model: 'ark-code-latest', usage, content: [{ type: 'text', text }] } })
const piCall = (seconds: number, id: string, callId: string, name: string, args: unknown) =>
  pi(seconds, { type: 'message', id, parentId: null, message: { role: 'assistant', content: [{ type: 'toolCall', id: callId, name, arguments: args }] } })
const piResult = (seconds: number, callId: string, text: string, durationMs = 100, isError = false) =>
  pi(seconds, { type: 'message', id: `r-${callId}`, parentId: null, message: { role: 'toolResult', toolCallId: callId, toolName: 'read', content: [{ type: 'text', text }], isError, durationMs } })
const piHeader = (cwd: string) => pi(0, { type: 'session', version: 3, id: 'sess', cwd })
const SKILL_BODY = '---\nname: review\ndescription: Review code.\n---\n# Review'

test('a complete Pi conversation includes ordinary messages and untruncated tool output', () => {
  const longOutput = `${'z'.repeat(20_100)} pi needle`
  const { cwd, events } = parsePiConversation([
    piHeader('/work/plain'),
    piUser(1, 'u1', 'find the exception'),
    piCall(2, 'a1', 'search', 'bash', { command: 'rg exception' }),
    piResult(3, 'search', longOutput),
    piText(4, 'a2', 'Found it.'),
  ].join('\n'))
  assert.equal(cwd, '/work/plain')
  assert.deepEqual(events.map((e) => e.type), ['message', 'tool', 'message'])
  const tool = events[1]
  assert.equal(tool.type, 'tool')
  if (tool.type === 'tool') {
    assert.equal(tool.output, longOutput)
    assert.equal(tool.end, T0 + 2100)
  }
})

test('Pi SKILL.md read starts a run with tools, usage and reply', () => {
  const raw = [
    piHeader('/work/app'),
    pi(1, { type: 'model_change', id: 'mc', parentId: null, provider: 'x', modelId: 'ark-code-latest' }),
    piUser(2, 'u1', 'review this change'),
    piCall(3, 'a1', 'read_0', 'read', { path: '/home/me/.pi/agent/skills/review/SKILL.md' }),
    piResult(4, 'read_0', SKILL_BODY),
    piCall(5, 'a2', 'bash_1', 'bash', { command: 'git diff' }),
    piResult(6, 'bash_1', 'one changed file'),
    piText(7, 'a3', 'Looks good.', { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }),
  ].join('\n')
  const { cwd, runs } = parsePiTranscript(raw, { sessionId: 'p1', mtimeMs: T0, now: T0 + 60_000 })
  assert.equal(cwd, '/work/app')
  assert.equal(runs.length, 1)
  assert.equal(runs[0].agent, 'pi')
  assert.equal(runs[0].skill, 'review')
  assert.equal(runs[0].baseDir, '/home/me/.pi/agent/skills/review')
  assert.equal(runs[0].prompt, 'review this change')
  assert.equal(runs[0].trigger, 'model')
  assert.equal(runs[0].model, 'ark-code-latest')
  assert.equal(runs[0].status, 'done')
  assert.equal(runs[0].toolCalls, 2)
  assert.equal(runs[0].result, 'Looks good.')
  assert.equal(runs[0].tokens.input, 10)
  assert.equal(runs[0].tokens.output, 5)
  assert.match(runs[0].loaded ?? '', /name: review/)
  assert.deepEqual(runs[0].audit.coverage, ['exec-opaque'])
  const read = runs[0].events.find((e) => e.type === 'tool' && e.id === 'read_0')
  const bash = runs[0].events.find((e) => e.type === 'tool' && e.id === 'bash_1')
  assert.equal(read?.type === 'tool' ? read.output : null, SKILL_BODY)
  // The tool result carries the call's duration; the run ends no earlier than its last step.
  assert.equal(read?.type === 'tool' ? read.end : null, Date.parse(timestamp(3)) + 100)
  assert.equal(bash?.type === 'tool' ? bash.kind : null, 'exec')
})

test('Pi keeps a short reply in the run and starts a second run for a new request', () => {
  const raw = [
    piHeader('/work/app'),
    piUser(0, 'u1', 'tidy the imports'),
    piCall(1, 'a1', 'read_0', 'read', { path: '/home/me/.agents/skills/tidy/SKILL.md' }),
    piResult(2, 'read_0', SKILL_BODY),
    piText(3, 'a2', 'Done. Want me to run the tests?'),
    piUser(4, 'u2', 'yes'),
    piText(5, 'a3', 'All green.'),
    piUser(6, 'u3', 'review this change'),
    piCall(7, 'a4', 'read_1', 'read', { path: '/home/me/.agents/skills/review/SKILL.md' }),
    piResult(8, 'read_1', SKILL_BODY),
    piText(9, 'a5', 'Clean.'),
  ].join('\n')
  const { runs } = parsePiTranscript(raw, { sessionId: 'p2', mtimeMs: T0, now: T0 + 60_000 })
  assert.equal(runs.length, 2)
  assert.equal(runs[0].skill, 'tidy')
  assert.equal(runs[0].humanTurns, 1)
  assert.equal(runs[0].result, 'All green.')
  assert.equal(runs[1].skill, 'review')
  assert.equal(runs[1].prompt, 'review this change')
})

test('A slash command starts the Pi run with its args', () => {
  const raw = [
    piHeader('/work/app'),
    piUser(0, 'u1', '/skill:pdf-tools extract report.pdf'),
    piCall(1, 'a1', 'read_0', 'read', { path: '/home/me/.pi/agent/skills/pdf-tools/SKILL.md' }),
    piResult(2, 'read_0', '---\nname: pdf-tools\n---\n# PDF tools'),
    piText(3, 'a2', 'Extracted.'),
  ].join('\n')
  const [run] = parsePiTranscript(raw, { sessionId: 'p3', mtimeMs: T0, now: T0 + 60_000 }).runs
  assert.equal(run.trigger, 'slash')
  assert.equal(run.args, 'extract report.pdf')
  assert.equal(run.prompt, '/skill:pdf-tools extract report.pdf')
  assert.equal(run.input, 'extract report.pdf')
})

test('Pi records a message typed while tools are open as steering', () => {
  const raw = [
    piHeader('/work/app'),
    piUser(0, 'u1', 'run the checks'),
    piCall(1, 'a1', 'read_0', 'read', { path: '/home/me/.pi/agent/skills/checks/SKILL.md' }),
    piResult(2, 'read_0', SKILL_BODY),
    piCall(3, 'a2', 'bash_1', 'bash', { command: 'npm test' }),
    piUser(4, 'u2', 'also run the linter'),
    piResult(5, 'bash_1', 'ok'),
    piText(6, 'a3', 'Both green.'),
  ].join('\n')
  const { runs } = parsePiTranscript(raw, { sessionId: 'p4', mtimeMs: T0, now: T0 + 60_000 })
  assert.equal(runs.length, 1)
  const kinds = runs[0].events.filter((e) => e.type === 'human').map((e) => (e as { kind: string }).kind)
  assert.deepEqual(kinds, ['steer'])
  assert.equal(runs[0].status, 'done')
})

test('Pi does not start a run for a SKILL.md path outside read arguments', () => {
  const raw = [
    piHeader('/work/app'),
    piUser(0, 'u1', 'find skill files'),
    piCall(1, 'a1', 'bash_1', 'bash', { command: 'rg -l "/skills/review/SKILL.md" .' }),
    piResult(2, 'bash_1', 'skills/review/SKILL.md'),
    piText(3, 'a2', 'found it'),
  ].join('\n')
  assert.equal(parsePiTranscript(raw, { sessionId: 'p5', mtimeMs: T0, now: T0 + 60_000 }).runs.length, 0)
})

test('A Pi session still open mid-tool-call is running when fresh and interrupted when stale', () => {
  const lines = [
    piHeader('/work/app'),
    piUser(0, 'u1', 'tidy'),
    piCall(1, 'a1', 'read_0', 'read', { path: '/home/me/.pi/agent/skills/tidy/SKILL.md' }),
  ]
  const status = (mtimeMs: number) => parsePiTranscript(lines.join('\n'), { sessionId: 'p6', mtimeMs, now: T0 + 30_000 }).runs[0].status
  assert.equal(status(T0 + 29_000), 'running')
  assert.equal(status(T0 - 180_000), 'interrupted')
})

test('loadPiSessions walks session folders, keeps ordinary sessions and prunes removed files', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-trace-pi-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const used = path.join(dir, 'sessions', '--work-app--')
  const untouched = path.join(dir, 'sessions', '--elsewhere--')
  await fs.mkdir(used, { recursive: true })
  await fs.mkdir(untouched, { recursive: true })
  await fs.writeFile(path.join(used, 'p1.jsonl'), [piHeader('/work/app'), piUser(0, 'u1', 'tidy'), piCall(1, 'a1', 'read_0', 'read', { path: '/home/me/.pi/agent/skills/tidy/SKILL.md' })].join('\n'))
  await fs.writeFile(path.join(untouched, 'p2.jsonl'), piHeader('/elsewhere'))
  const sessions = await loadPiSessions([path.join(dir, 'sessions')])
  assert.equal(sessions.length, 2)
  const withRuns = sessions.find((s) => s.id === 'p1')
  assert.equal(withRuns?.runs.length, 1)
  assert.equal(withRuns?.runs[0].skill, 'tidy')
  assert.equal(sessions.find((s) => s.id === 'p2')?.runs.length, 0)
})

test('OpenCode messages with embedded parts are read from the new schema', async (t) => {
  const { DatabaseSync } = await import('node:sqlite')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-trace-opencode-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const dbPath = path.join(dir, 'opencode.db')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
  `)
  db.prepare('INSERT INTO session_v2 VALUES (?, ?)').run('ses_1', '/work/app')
  const message = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?)')
  message.run('mu1', 'ses_1', T0, JSON.stringify({ text: 'make a chart', time: { created: T0 } }))
  message.run('ma1', 'ses_1', T0 + 1000, JSON.stringify({
    agent: 'build',
    model: { providerID: 'zhipu', id: 'glm-5.3-flash' },
    content: [
      { type: 'tool', id: 'call_1', name: 'skill', state: { status: 'completed', input: { id: 'charts' }, content: [{ type: 'text', text: '# Charts' }], metadata: { name: 'charts' } } },
      { type: 'tool', id: 'call_2', name: 'shell', state: { status: 'completed', input: { command: 'ls' }, content: [{ type: 'text', text: 'a.txt' }] } },
      { type: 'text', text: 'Chart created.' },
    ],
    time: { created: T0 + 1000, completed: T0 + 3000 },
    finish: 'stop',
    tokens: { input: 7, output: 3, cache: { read: 1, write: 0 } },
  }))
  message.run('mu2', 'ses_1', T0 + 4000, JSON.stringify({ text: 'yes', time: { created: T0 + 4000 } }))
  message.run('ma2', 'ses_1', T0 + 5000, JSON.stringify({
    model: { id: 'glm-5.3-flash' },
    content: [{ type: 'text', text: 'Bar chart created.' }],
    time: { completed: T0 + 6000 },
    finish: 'stop',
  }))
  db.close()

  const sessions = await loadOpenCodeDb(dbPath)
  assert.equal(sessions?.length, 1)
  const [run] = sessions![0].runs
  assert.equal(sessions![0].file, `${dbPath}#ses_1`)
  assert.equal(run.skill, 'charts')
  assert.equal(run.prompt, 'make a chart')
  assert.equal(run.loaded, '# Charts')
  assert.equal(run.model, 'glm-5.3-flash')
  assert.equal(run.tokens.input, 7)
  assert.equal(run.tokens.output, 3)
  // The skill read itself is the run's start, not a step inside it; only the shell call counts.
  assert.equal(run.toolCalls, 1)
  assert.equal(run.humanTurns, 1)
  assert.equal(run.result, 'Bar chart created.')
  const shell = run.events.find((e) => e.type === 'tool' && e.name === 'shell')
  assert.equal(shell?.type === 'tool' ? shell.output : null, 'a.txt')
  assert.equal(shell?.type === 'tool' ? shell.end : null, T0 + 3000)
  // New-schema tool parts have no title; the summary falls back to the tool name.
  assert.equal(shell?.type === 'tool' ? shell.summary : null, 'shell')
})
