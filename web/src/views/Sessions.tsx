import { useEffect, useState, type FormEvent } from 'react'
import { Link, useLocation, useSearch } from 'wouter'
import type { AgentScope, SessionMatch, SessionSearchResult, SessionsPayload } from '../../../server/types.ts'
import { Highlight } from '../components/Highlight.tsx'
import { AgentTag, ScopeTabs } from '../components/Scope.tsx'
import { Empty, PageHeader, SearchInput } from '../components/ui.tsx'
import { agentLabel, scoped, useScope } from '../lib/agents.ts'
import { useApi, useNow } from '../lib/api.ts'
import { ago } from '../lib/format.ts'
import { sessionPath } from '../lib/session-links.ts'

const FIELD_LABEL: Record<SessionMatch['field'], string> = { text: 'message', name: 'tool', input: 'input', output: 'output' }

function detailHref(id: string, query: string, scope: AgentScope, match?: SessionMatch) {
  const params = new URLSearchParams()
  if (query) params.set('q', query)
  if (scope) params.set('agent', scope)
  if (match) {
    params.set('event', match.eventId)
    params.set('field', match.field)
  }
  const suffix = params.toString()
  return `${sessionPath(id)}${suffix ? `?${suffix}` : ''}`
}

function SessionCard({ result, query, scope, now }: { result: SessionSearchResult; query: string; scope: AgentScope; now: number }) {
  const { session } = result
  return (
    <section className="glass overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
        <div className="min-w-0">
          <Link href={detailHref(session.id, query, scope)} className="block truncate text-[15px] text-fg hover:text-signal">
            {session.project}<span className="ml-2 font-mono text-[11px] text-faint">{session.sessionId}</span>
          </Link>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] text-muted">
            <AgentTag agent={session.agent} />
            <span>{session.eventCount} events</span>
            {session.runCount > 0 && <span>{session.runCount} skill runs</span>}
            <span>{ago(session.updatedAt, now)}</span>
          </div>
        </div>
        {query && <span className="tnum shrink-0 font-mono text-[12px] text-signal">{result.totalMatches} locations</span>}
      </div>
      {!query && session.preview && (
        <Link href={detailHref(session.id, '', scope)} className="block border-t border-line px-5 py-3 text-[13px] text-muted hover:bg-hover hover:text-fg-2">
          {session.preview}
        </Link>
      )}
      {query && (
        <div className="border-t border-line">
          {result.matches.map((match) => (
            <Link
              key={`${match.eventId}:${match.field}`}
              href={detailHref(session.id, query, scope, match)}
              className="grid grid-cols-[64px_minmax(0,1fr)] gap-3 border-b border-line px-5 py-2.5 last:border-0 hover:bg-hover"
            >
              <span className="label pt-0.5 text-[9px]">{FIELD_LABEL[match.field]}</span>
              <span className="line-clamp-2 break-words text-[12.5px] leading-relaxed text-fg-2">
                <Highlight text={match.snippet} query={query} />
              </span>
            </Link>
          ))}
          {result.totalMatches > result.matches.length && (
            <Link href={detailHref(session.id, query, scope)} className="block px-5 py-2.5 text-[12px] text-signal hover:bg-hover">
              Show all {result.totalMatches} locations in this session →
            </Link>
          )}
        </div>
      )}
    </section>
  )
}

export function SessionsView() {
  const [scope] = useScope()
  const search = useSearch()
  const [location, navigate] = useLocation()
  const urlQuery = (new URLSearchParams(search).get('q') ?? '').trim()
  const [input, setInput] = useState(urlQuery)
  const now = useNow(true, 30_000)

  useEffect(() => setInput(urlQuery), [urlQuery])
  const submitSearch = (event: FormEvent) => {
    event.preventDefault()
    const query = input.trim()
    const params = new URLSearchParams(search)
    if (query) params.set('q', query)
    else params.delete('q')
    const suffix = params.toString()
    navigate(`${location}${suffix ? `?${suffix}` : ''}`, { replace: true })
  }

  const resource = scoped(`/api/sessions${urlQuery ? `?q=${encodeURIComponent(urlQuery)}` : ''}`, scope)
  const { data, error } = useApi<SessionsPayload>(resource)

  if (error) return <Empty title="Could not search sessions.">{error}</Empty>
  return (
    <>
      <PageHeader
        eyebrow={`Sessions · ${scope ? agentLabel(scope) : 'all tools'}`}
        title={<>Sessions<span className="italic text-signal">.</span></>}
        meta={data && (
          <span>
            {urlQuery
              ? <><span className="text-fg">{data.totalMatches}</span> locations in <span className="text-fg">{data.totalSessions}</span> sessions</>
              : <><span className="text-fg">{data.totalSessions}</span> recorded conversations, including those without skills</>}
          </span>
        )}
      />
      <div className="rise space-y-4 px-6 pb-5 sm:px-10">
        <ScopeTabs count="sessions" />
        <form onSubmit={submitSearch} className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[12px] text-muted">Press Enter to search messages, tool names, inputs and outputs.</p>
          <SearchInput value={input} onChange={(v) => setInput(v.slice(0, 200))} placeholder="Search every conversation" />
        </form>
      </div>
      {!data ? null : data.sessions.length === 0 ? (
        <Empty title={urlQuery ? 'No matching conversations.' : 'No sessions yet.'}>
          {urlQuery ? 'Try a different literal keyword or another tool.' : 'Start a conversation in one of the enabled coding agents.'}
        </Empty>
      ) : (
        <div className="space-y-3 px-6 pb-8 sm:px-10">
          {data.sessions.map((result) => <SessionCard key={result.session.id} result={result} query={urlQuery} scope={scope} now={now} />)}
          {data.limited && (
            <p className="pt-2 text-center text-[12px] text-muted">
              {urlQuery ? 'Only the first 100 matching sessions are shown. Narrow the keyword or choose one tool.' : 'Only the 500 most recently updated sessions are shown. Search to find older ones.'}
            </p>
          )}
        </div>
      )}
    </>
  )
}
