import type { AuditCoverage, AuditFinding, AuditReport, AuditSeverity } from '../../../../server/types.ts'

const SEVERITY_ORDER: Record<AuditSeverity, number> = { high: 0, medium: 1, low: 2 }
const COVERAGE: Record<AuditCoverage, string> = {
  truncated: 'Some run inputs or loaded instructions were truncated. Only the retained text was reviewed.',
  'instructions-unavailable': 'The loaded skill instructions are unavailable. Only recorded events were reviewed.',
  'exec-opaque': 'Shell commands are inspected as text. Child processes and their internal file or network effects are not visible.',
  'mcp-opaque': 'MCP internals are not recorded. Only tool names and arguments can be reviewed.',
}

function FindingCard({ finding, onPick }: { finding: AuditFinding; onPick: (eventId: string) => void }) {
  const tone = finding.severity === 'high' ? 'border-err/40' : finding.severity === 'medium' ? 'border-warn/40' : 'border-line'
  return (
    <article className={`rounded-2xl border bg-panel p-5 ${tone}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`label ${finding.severity === 'high' ? 'text-err' : finding.severity === 'medium' ? 'text-warn' : 'text-muted'}`}>{finding.severity}</span>
        <span className="label">{finding.category}</span>
        <span className="ml-auto font-mono text-[10px] text-faint">{finding.status}</span>
      </div>
      <h3 className="mt-3 text-[15px] text-fg">{finding.title}</h3>
      <p className="mt-2 text-[12.5px] leading-relaxed text-muted">{finding.reason}</p>
      {finding.excerpt && <pre className="mt-3 max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-raised/50 p-3 font-mono text-[11px] leading-relaxed text-fg-2">{finding.excerpt}</pre>}
      {finding.eventIds.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {finding.eventIds.map((id, index) => (
            <button key={id} onClick={() => onPick(id)} className="rounded-full border border-line px-3 py-1 text-[11.5px] text-fg-2 hover:border-signal/50 hover:text-signal">
              Inspect {finding.eventIds.length > 1 ? `step ${index + 1}` : 'recorded step'} →
            </button>
          ))}
        </div>
      )}
    </article>
  )
}

/** Local heuristic findings with their evidence and explicit observability limits. */
export function AuditReview({ audit, onPick }: { audit: AuditReport; onPick: (eventId: string) => void }) {
  const findings = [...audit.findings].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
  return (
    <div className="mx-auto max-w-4xl space-y-4 pt-4">
      <section className="rounded-2xl border border-line bg-panel p-5">
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
          <span className="text-[15px] text-fg">Local review</span>
          <span className="tnum font-mono text-[12px] text-err">{audit.counts.high} high</span>
          <span className="tnum font-mono text-[12px] text-warn">{audit.counts.medium} medium</span>
          <span className="tnum font-mono text-[12px] text-muted">{audit.counts.low} low</span>
        </div>
        <p className="mt-3 text-[12.5px] leading-relaxed text-muted">
          Deterministic rules inspect the instructions loaded by this run and its recorded tool calls. Findings are review signals, not a verdict. <span className="text-fg-2">No signals does not prove safety.</span>
        </p>
      </section>

      {audit.coverage.length > 0 && (
        <section className="rounded-2xl border border-warn/30 bg-warn/5 p-5">
          <h2 className="label text-warn">Coverage limits</h2>
          <ul className="mt-3 space-y-2 text-[12px] leading-relaxed text-muted">
            {audit.coverage.map((limit) => <li key={limit}>· {COVERAGE[limit]}</li>)}
          </ul>
        </section>
      )}

      {findings.length === 0 ? (
        <section className="rounded-2xl border border-line p-8 text-center">
          <h2 className="display text-[26px] italic text-fg-2">No risk signals in the recorded events.</h2>
          <p className="mt-2 text-[12.5px] text-muted">Review the coverage limits above before relying on this result.</p>
        </section>
      ) : findings.map((finding) => <FindingCard key={finding.id} finding={finding} onPick={onPick} />)}
    </div>
  )
}
