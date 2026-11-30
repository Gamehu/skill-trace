import type { SessionEvent, SessionMatch, SessionMatchField } from './types.ts'

function snippet(text: string, at: number, queryLength: number): string {
  const start = Math.max(0, at - 80)
  const end = Math.min(text.length, at + queryLength + 100)
  const context = text.slice(start, end).replace(/\s+/g, ' ').trim()
  return `${start > 0 ? '…' : ''}${context}${end < text.length ? '…' : ''}`
}

/** Finds one navigable location per matching event field; repeated words in that field share it. */
export function findSessionMatches(events: SessionEvent[], query: string, limit = Number.POSITIVE_INFINITY): { matches: SessionMatch[]; total: number } {
  const q = query.trim().toLowerCase()
  if (!q) return { matches: [], total: 0 }
  const matches: SessionMatch[] = []
  let total = 0

  for (const event of events) {
    const fields: [SessionMatchField, string | null][] = event.type === 'message'
      ? [['text', event.text]]
      : [['name', event.name], ['input', event.input], ['output', event.output]]
    for (const [field, text] of fields) {
      if (!text) continue
      const at = text.toLowerCase().indexOf(q)
      if (at < 0) continue
      total++
      if (matches.length < limit) matches.push({ eventId: event.id, field, snippet: snippet(text, at, q.length) })
    }
  }
  return { matches, total }
}
