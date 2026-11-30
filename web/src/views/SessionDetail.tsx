import { useEffect, useState, type FormEvent } from 'react'
import { Link, useLocation, useSearch } from 'wouter'
import type { SessionDetail, SessionEvent, SessionMatch } from '../../../server/types.ts'
import { Highlight } from '../components/Highlight.tsx'
import { AgentTag } from '../components/Scope.tsx'
import { Empty, PageHeader, SearchInput } from '../components/ui.tsx'
import { useScope } from '../lib/agents.ts'
import { useApi } from '../lib/api.ts'
import { dateTime, shortId } from '../lib/format.ts'
import { sessionApiPath } from '../lib/session-links.ts'

const FIELD_LABEL: Record<SessionMatch['field'], string> = { text: 'message', name: 'tool name', input: 'tool input', output: 'tool output' }
const fieldId = (eventId: string, field: SessionMatch['field']) => `session-field-${eventId}-${field}`

function EventCard({ event, query, activeMatch }: { event: SessionEvent; query: string; activeMatch?: SessionMatch }) {
  const active = activeMatch?.eventId === event.id
  const activeField = active ? activeMatch.field : null
  const frame = active ? 'border-signal/60 bg-signal-soft/30' : 'border-line'
  if (event.type === 'message') {
    return (
      <article id={`session-event-${event.id}`} className={`scroll-mt-40 rounded-2xl border ${frame} ${event.role === 'user' ? 'ml-8 bg-panel' : 'mr-8 bg-raised/40'} p-5`}>
        <div className="mb-2 flex items-center justify-between gap-3">
          <span className={`label ${event.role === 'user' ? 'text-signal' : ''}`}>{event.role === 'user' ? 'You' : 'Assistant'}</span>
          <time className="tnum font-mono text-[10px] text-faint">{new Date(event.at).toLocaleTimeString()}</time>
        </div>
        <div id={fieldId(event.id, 'text')} className="whitespace-pre-wrap break-words text-[14px] leading-relaxed text-fg-2">
          <Highlight text={event.text} query={query} />
        </div>
      </article>
    )
  }
  return (
    <details id={`session-event-${event.id}`} open={active || undefined} className={`scroll-mt-40 rounded-2xl border bg-panel ${frame}`}>
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3">
        <span className="font-mono text-[12px] text-fg" id={fieldId(event.id, 'name')}><Highlight text={event.name} query={query} /></span>
        {event.isError && <span className="text-[11px] text-err">failed</span>}
        {activeField && <span className="text-[11px] text-signal">matching {FIELD_LABEL[activeField]}</span>}
        <time className="tnum ml-auto font-mono text-[10px] text-faint">{new Date(event.at).toLocaleTimeString()}</time>
      </summary>
      <div className="border-t border-line">
        <div id={fieldId(event.id, 'input')} className="px-4 py-3">
          <div className="label mb-2">Input</div>
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-fg-2"><Highlight text={event.input} query={query} /></pre>
        </div>
        {event.output !== null && (
          <div id={fieldId(event.id, 'output')} className="border-t border-line px-4 py-3">
            <div className="label mb-2">Output</div>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-fg-2"><Highlight text={event.output} query={query} /></pre>
          </div>
        )}
      </div>
    </details>
  )
}

export function SessionDetailView({ id }: { id: string }) {
  const [scope] = useScope()
  const search = useSearch()
  const [location, navigate] = useLocation()
  const params = new URLSearchParams(search)
  const urlQuery = (params.get('q') ?? '').trim()
  const selectedEvent = params.get('event')
  const selectedField = params.get('field')
  const [input, setInput] = useState(urlQuery)
  const resource = sessionApiPath(id, urlQuery)
  const { data, error } = useApi<SessionDetail>(resource)

  useEffect(() => setInput(urlQuery), [urlQuery])
  const submitSearch = (event: FormEvent) => {
    event.preventDefault()
    const query = input.trim()
    const next = new URLSearchParams(search)
    if (query) next.set('q', query)
    else next.delete('q')
    next.delete('event')
    next.delete('field')
    const suffix = next.toString()
    navigate(`${location}${suffix ? `?${suffix}` : ''}`, { replace: true })
  }

  const matches = data?.matches ?? []
  const selectedIndex = matches.findIndex((m) => m.eventId === selectedEvent && (!selectedField || m.field === selectedField))
  const activeIndex = selectedIndex >= 0 ? selectedIndex : 0
  const activeMatch = matches[activeIndex] as SessionMatch | undefined
  const activeEventId = activeMatch?.eventId
  const activeField = activeMatch?.field

  useEffect(() => {
    if (!data || !urlQuery || !activeMatch) return
    const field = document.getElementById(fieldId(activeMatch.eventId, activeMatch.field))
    const event = document.getElementById(`session-event-${activeMatch.eventId}`)
    const target = field?.querySelector('mark') ?? field ?? event
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    // Identical SSE refetches must not move the reader; only a new location may scroll.
  }, [data?.id, urlQuery, activeEventId, activeField])

  if (error) return <Empty title="Session not found.">The transcript may have been deleted.</Empty>
  if (!data) return null

  const listParams = new URLSearchParams()
  if (urlQuery) listParams.set('q', urlQuery)
  if (scope) listParams.set('agent', scope)
  const listHref = `/sessions${listParams.toString() ? `?${listParams}` : ''}`
  const goTo = (index: number) => {
    const match = matches[index]
    if (!match) return
    const next = new URLSearchParams(search)
    next.set('event', match.eventId)
    next.set('field', match.field)
    navigate(`${location}?${next}`, { replace: true })
  }

  return (
    <>
      <PageHeader
        eyebrow={<><Link href={listHref} className="hover:text-fg">Sessions</Link><span className="text-faint">/</span><span>{data.project}</span></>}
        title={data.project}
        meta={<><AgentTag agent={data.agent} /><span className="font-mono text-[11px] text-muted">{shortId(data.sessionId)}</span><span>{data.eventCount} events</span>{data.runCount > 0 && <span>{data.runCount} skill runs</span>}<span>{dateTime(data.updatedAt)}</span></>}
        actions={<Link href={listHref} className="inline-flex h-8 items-center rounded-full border border-line px-3 text-[12px] text-fg-2 hover:border-signal/50 hover:text-signal">← Back to sessions</Link>}
      />
      <div className="sticky top-0 z-20 px-6 pb-4 sm:px-10">
        <form onSubmit={submitSearch} className="glass flex flex-wrap items-center gap-3 rounded-2xl p-3 backdrop-blur-xl">
          <SearchInput value={input} onChange={(v) => setInput(v.slice(0, 200))} placeholder="Press Enter to search this session" />
          {urlQuery && (
            <div className="ml-auto flex items-center gap-2">
              <span className="tnum px-2 font-mono text-[11.5px] text-muted">{matches.length ? activeIndex + 1 : 0} / {matches.length}</span>
              <button type="button" disabled={!matches.length} onClick={() => goTo((activeIndex - 1 + matches.length) % matches.length)} className="h-8 rounded-full border border-line px-3 text-[12px] hover:bg-hover disabled:opacity-40">← Previous</button>
              <button type="button" disabled={!matches.length} onClick={() => goTo((activeIndex + 1) % matches.length)} className="h-8 rounded-full border border-line px-3 text-[12px] hover:bg-hover disabled:opacity-40">Next →</button>
            </div>
          )}
        </form>
      </div>
      <div className="px-6 pb-10 sm:px-10">
        {urlQuery && !matches.length && <div className="mb-4 rounded-xl border border-line px-4 py-3 text-[13px] text-muted">No matches in this session.</div>}
        {data.events.length === 0 ? (
          <Empty title="No recorded messages." />
        ) : (
          <div className="mx-auto max-w-5xl space-y-3">
            {data.events.map((event) => <EventCard key={event.id} event={event} query={urlQuery} activeMatch={activeMatch} />)}
          </div>
        )}
      </div>
    </>
  )
}
