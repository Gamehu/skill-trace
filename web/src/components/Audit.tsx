import type { AuditSummary } from '../../../server/types.ts'

/** Compact run-list signal; no-findings text is deliberately not a safety claim. */
export function AuditBadge({ audit }: { audit: AuditSummary }) {
  const attention = audit.counts.high + audit.counts.medium
  const label = attention ? `${attention} flags` : audit.total ? `${audit.total} notes` : 'No signals'
  const tone = audit.counts.high ? 'border-err/40 text-err' : audit.counts.medium ? 'border-warn/40 text-warn' : 'border-line text-muted'
  const explanation = attention
    ? `${attention} high/medium findings need review (${audit.counts.high} high, ${audit.counts.medium} medium). ${audit.counts.low} low-severity observations. Heuristic signals, not confirmed incidents.`
    : audit.total ? `${audit.total} low-severity observations. No high/medium findings.` : 'No rules matched the recorded content. This is not proof of safety.'
  return (
    <span
      title={explanation}
      aria-label={explanation}
      className={`inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-full border px-2 font-mono text-[10px] ${tone}`}
    >
      {label}
    </span>
  )
}
