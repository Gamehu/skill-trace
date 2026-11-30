import type { ReactNode } from 'react'

/** Highlights literal, case-insensitive matches using text nodes only. */
export function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim().toLowerCase()
  if (!q) return text
  const lower = text.toLowerCase()
  const nodes: ReactNode[] = []
  let offset = 0
  let found = lower.indexOf(q)
  while (found >= 0) {
    if (found > offset) nodes.push(text.slice(offset, found))
    nodes.push(<mark key={found} className="rounded-sm bg-signal-soft px-0.5 text-fg">{text.slice(found, found + q.length)}</mark>)
    offset = found + q.length
    found = lower.indexOf(q, offset)
  }
  if (!nodes.length) return text
  if (offset < text.length) nodes.push(text.slice(offset))
  return <>{nodes}</>
}
