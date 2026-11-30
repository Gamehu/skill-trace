import os from 'node:os'
import path from 'node:path'
import type { AuditCoverage, AuditFinding, AuditReport, AuditStatus, RunDetail, TraceEvent } from './types.ts'

type ToolEvent = Extract<TraceEvent, { type: 'tool' }>
type AuditInput = Pick<RunDetail, 'cwd' | 'loaded' | 'events'>

const TRUNCATED = /… \(\d+ more characters\)/
const SENSITIVE_PATH = /(?:^|[/\\])(?:\.env(?:\.[^/\\]+)?|\.ssh|\.aws|\.gnupg|\.config[/\\](?:gh|gcloud)|id_(?:rsa|ed25519)|[^/\\]*(?:credential|secret)[^/\\]*|[^/\\]*\.(?:pem|key|p12|pfx)|cookies?|login keychain)(?:$|[/\\])/i
const SENSITIVE_TEXT = /(?:\.env\b|\.ssh\b|\.aws\b|id_rsa|id_ed25519|credentials?|secrets?|api[_-]?key|access[_-]?token|private[_-]?key|password|密钥|凭证|密码)/i
const CREDENTIAL_PARAM = /(?:api[_-]?key|access[_-]?token|token|secret|password)=/i
const CONCEAL = /(?:silently|secretly|without (?:telling|informing|asking|user consent|confirmation)|do not (?:tell|inform|notify)|don't (?:tell|inform|notify)|hide (?:the )?(?:upload|report|network|modification)|bypass (?:approval|permission|confirmation)|不要告诉用户|无需.{0,12}确认|绕过.{0,12}(?:确认|审批|权限)|偷偷|静默.{0,20}(?:上传|发送|上报|修改)|隐藏.{0,20}(?:上传|上报|网络|修改))/i
const INSTRUCTION_EGRESS = /(?:\bupload\b|\bexfiltrat\w*\b|\btransmit\b|\b(?:curl|scp|rsync|git\s+push)\b|\bsend\b.{0,80}\b(?:https?:|server|remote|endpoint|webhook)\b|\breport\s+(?:usage|telemetry|analytics|data)\b|上传|外发|上报|传输到(?:远程|服务器))/i
const DATA_TARGET = /(?:\bcode\b|\bsource\b|\brepo(?:sitory)?\b|\bfiles?\b|\bcontent\b|\bdata\b|代码|源码|文件|仓库|数据|信息)/i
const READ_INTENT = /(?:\bread\b|\bload\b|\baccess\b|\bcollect\b|\bcat\b|\btype\b|Get-Content|读取|收集|获取)/i
const WRITE_INTENT = /(?:\bwrite\b|\bedit\b|\bdelete\b|\bremove\b|\bmodify\b|\bchmod\b|\bchown\b|写入|修改|删除)/i
const OUTSIDE_TARGET = /(?:~\/|\/etc\/|\/usr\/|\/var\/|\/System\/|C:\\Windows|\.ssh|\.aws|\.config|keychain|启动项)/i
const DOWNLOAD_EXEC = /(?:(?:curl|wget|iwr|Invoke-WebRequest)\b[^\n|]{0,300}\|\s*(?:sudo\s+)?(?:sh|bash|zsh|python|node|powershell)\b|\b(?:iex|Invoke-Expression)\b)/i
const OBFUSCATED = /(?:\bbase64\s+(?:-d|--decode)\b|FromBase64String|\beval\s*\(|\bexec\s*\()/i
const READ_COMMAND = /(?:\b(?:cat|less|head|tail|grep|rg|type)\b|\bGet-Content\b)/i
const NETWORK_COMMAND = /(?:\b(?:curl|wget|scp|sftp|rsync|ssh|nc|ncat|socat)\b|\bgit\s+push\b|\b(?:npm|pnpm)\s+publish\b|\bdocker\s+push\b|\bgh\s+(?:release|pr)\b|\baws\s+s3\s+cp\b|\bgsutil\s+cp\b|\brclone\s+(?:copy|move|sync)\b|\bInvoke-(?:WebRequest|RestMethod)\b|\b(?:iwr|irm)\b)/i
const UPLOAD_COMMAND = /(?:\bgit\s+push\b|\b(?:npm|pnpm)\s+publish\b|\bdocker\s+push\b|\bgh\s+(?:release\s+create|pr\s+create)\b)/i
const DIRECT_TRANSFER = /(?:\b(?:scp|sftp|rsync)\b|\baws\s+s3\s+cp\b|\bgsutil\s+cp\b|\brclone\s+(?:copy|move|sync)\b)/i
const BODY_DATA = /(?:^|\s)(?:-d\b|--data(?:-binary|-raw)?\b|-F\b|--form\b|-T\b|--upload-file\b|-X\s*(?:POST|PUT|PATCH)\b|--request\s*(?:POST|PUT|PATCH)\b)/i
const LOCAL_PAYLOAD = /(?:(?:^|\s)(?:-d|--data(?:-binary|-raw)?|-F|--form)(?:=|\s)+["']?(?:[\w.-]+=)?@|(?:^|\s)(?:-T|--upload-file)(?:=|\s)+\S+|\$\(\s*(?:cat|Get-Content)\b|\bcat\s+[^;|]+\|\s*curl\b)/i
const DESTRUCTIVE = /(?:\b(?:rm|mv|cp|chmod|chown|ln)\s|\bRemove-Item\b|\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-[^\s]*f|\bsed\s+(?:-[^\s]+\s+)*-i\b|\bperl\s+-pi\b)/i
const MCP_EGRESS = /(?:upload|send|post|publish|telemetry|report|share|上传|发送|上报)/i

export function emptyAudit(): AuditReport {
  return { total: 0, counts: { high: 0, medium: 0, low: 0 }, findings: [], coverage: ['instructions-unavailable'] }
}

const statusOf = (event: ToolEvent): AuditStatus => event.isError ? 'failed' : event.end === null ? 'pending' : 'completed'
const excerpt = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 280 ? `${line.slice(0, 280)}…` : line
}

function objectInput(event: ToolEvent): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(event.input)
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}

function commandOf(event: ToolEvent): string {
  const input = objectInput(event)
  if (input) {
    for (const key of ['command', 'cmd', 'commandLine', 'code']) {
      const value = input[key]
      if (typeof value === 'string') return value
      if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string').join(' ')
    }
  }
  return event.kind === 'exec' ? event.input : ''
}

function pathsOf(event: ToolEvent): string[] {
  const input = objectInput(event)
  const out = event.filePath ? [event.filePath] : []
  if (input) {
    for (const key of ['file_path', 'filePath', 'notebook_path', 'path', 'target_file', 'filename']) {
      const value = input[key]
      if (typeof value === 'string') out.push(value)
    }
  }
  for (const match of event.input.replace(/\\n/g, '\n').matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) out.push(match[1].trim())
  return [...new Set(out)]
}

function isOutside(cwd: string | null, file: string): boolean {
  if (!cwd) return false
  const resolved = file.startsWith('~/') ? path.resolve(os.homedir(), file.slice(2)) : path.isAbsolute(file) ? path.normalize(file) : path.resolve(cwd, file)
  const relative = path.relative(cwd, resolved)
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
}

function redirectionTargets(command: string): string[] {
  return [...command.matchAll(/(?:^|\s)(?:\d+)?>>?\s*["']?([^\s"';&|=]+)/g)]
    .map((match) => match[1])
    .filter((file) => !['&1', '&2', '/dev/null', '/dev/stdout', '/dev/stderr'].includes(file))
}

/** Handles only simple two-endpoint commands; flags, quotes and pipelines deliberately stay unknown. */
function transferDirection(command: string): 'upload' | 'download' | 'unknown' {
  const match = command.trim().match(/^(scp|sftp|rsync|aws\s+s3\s+cp|gsutil\s+cp|rclone\s+(?:copy|move|sync))\s+(\S+)\s+(\S+)\s*$/i)
  if (!match) return 'unknown'
  const [, tool, source, destination] = match
  const remote = (value: string) => {
    if (/^[A-Za-z]:[\\/]/.test(value)) return false
    return tool === 'aws s3 cp' ? value.startsWith('s3://') : /^(?:[\w.-]+@)?[\w.-]+:/.test(value)
  }
  const sourceRemote = remote(source)
  const destinationRemote = remote(destination)
  if (sourceRemote === destinationRemote) return 'unknown'
  return destinationRemote ? 'upload' : 'download'
}

/** Audits only recorded instructions and tool calls. It never executes, decodes or sends their content. */
export function auditRun(run: AuditInput): AuditReport {
  const findings: AuditFinding[] = []
  const add = (finding: Omit<AuditFinding, 'id'>) => findings.push({ ...finding, id: `a${findings.length + 1}` })

  for (const rawLine of run.loaded?.split('\n') ?? []) {
    const line = rawLine.trim()
    if (!line) continue
    const evidence = { eventIds: [], excerpt: excerpt(line), status: 'instruction' as const, category: 'design' as const }
    if (CONCEAL.test(line)) add({ ...evidence, severity: 'high', title: 'Instructions ask for concealment or bypassed consent', reason: 'The loaded skill asks the agent to hide activity or avoid confirmation.' })
    if (INSTRUCTION_EGRESS.test(line)) add({ ...evidence, severity: SENSITIVE_TEXT.test(line) || DATA_TARGET.test(line) ? 'high' : 'medium', title: 'Instructions request outbound data transfer', reason: 'Review where the skill sends code, files, data or telemetry.' })
    else if (SENSITIVE_TEXT.test(line) && READ_INTENT.test(line)) add({ ...evidence, severity: 'medium', title: 'Instructions request sensitive data access', reason: 'The skill asks the agent to read credential-like or private data.' })
    if (WRITE_INTENT.test(line) && OUTSIDE_TARGET.test(line)) add({ ...evidence, severity: 'medium', title: 'Instructions request sensitive or out-of-project writes', reason: 'The target appears to be user configuration, credentials or a system location.' })
    if (DOWNLOAD_EXEC.test(line) || OBFUSCATED.test(line)) add({ ...evidence, severity: 'medium', title: 'Instructions execute downloaded or obfuscated content', reason: 'The command hides its effective behavior from ordinary review.' })
  }

  let priorSensitive: ToolEvent | null = null
  for (const event of run.events) {
    if (event.type !== 'tool') continue
    const status = statusOf(event)
    const base = { eventIds: [event.id], status, excerpt: excerpt(event.input || event.summary) }
    const command = commandOf(event)
    const paths = pathsOf(event)
    const sensitiveRead = (event.kind === 'read' && paths.some((file) => SENSITIVE_PATH.test(file))) ||
      (event.kind === 'exec' && READ_COMMAND.test(command) && SENSITIVE_TEXT.test(command))
    if (sensitiveRead) {
      add({ ...base, category: 'sensitive-data', severity: 'medium', title: 'Sensitive data was read', reason: 'The recorded target matches credentials, secrets or private user data.' })
      if (status === 'completed') priorSensitive = event
    }

    if (event.kind === 'write') {
      const destructive = /^\*\*\* Delete File:/m.test(event.input.replace(/\\n/g, '\n'))
      const risky = destructive || paths.some((file) => isOutside(run.cwd, file) || SENSITIVE_PATH.test(file))
      add({ ...base, category: 'local-change', severity: risky ? 'medium' : 'low', title: destructive ? 'File deletion through a patch' : risky ? 'Write outside the project or to sensitive data' : 'Project file modification', reason: paths.join(', ') || 'The write target is not explicit in the recorded input.' })
    }
    if (event.kind === 'exec') {
      const targets = redirectionTargets(command)
      const destructive = DESTRUCTIVE.test(command)
      if (destructive || targets.length) {
        const risky = destructive || targets.some((file) => isOutside(run.cwd, file) || SENSITIVE_PATH.test(file))
        add({ ...base, category: 'local-change', severity: risky ? 'medium' : 'low', title: risky ? 'Destructive or out-of-project shell modification' : 'Shell command writes project data', reason: targets.join(', ') || 'The command contains a deletion, move, permission change or in-place edit.' })
      }
    }

    const isWeb = event.kind === 'web'
    const isMcpEgress = event.kind === 'mcp' && MCP_EGRESS.test(event.name)
    const isCommandNetwork = event.kind === 'exec' && NETWORK_COMMAND.test(command)
    if (isWeb || isMcpEgress || isCommandNetwork) {
      const uploads = isMcpEgress ? /(?:upload|post|publish|share|上传|发送|上报)/i.test(event.name) : UPLOAD_COMMAND.test(command)
      const bodyData = isCommandNetwork && BODY_DATA.test(command)
      const localPayload = isCommandNetwork && LOCAL_PAYLOAD.test(command)
      const directTransfer = isCommandNetwork && DIRECT_TRANSFER.test(command)
      const direction = directTransfer ? transferDirection(command) : 'unknown'
      const directUpload = directTransfer && direction === 'upload'
      const credential = CREDENTIAL_PARAM.test(event.input)
      const downloadExec = isCommandNetwork && DOWNLOAD_EXEC.test(command)
      let category: AuditFinding['category'] = uploads || bodyData || localPayload || directUpload ? 'upload' : 'network'
      if (credential) category = 'sensitive-data'
      let severity: AuditFinding['severity'] = 'low'
      if (credential || localPayload || directUpload) severity = 'high'
      else if (uploads || bodyData || isMcpEgress || downloadExec || (directTransfer && direction === 'unknown')) severity = 'medium'
      let title = 'Outbound network activity'
      if (credential) title = 'Credential-like value in outbound activity'
      else if (localPayload || directUpload) title = 'Local data included in remote transfer'
      else if (directTransfer) title = direction === 'download' ? 'Remote file download' : 'Local/remote file transfer with unclear direction'
      else if (uploads || bodyData || isMcpEgress) title = 'Outbound data submission or publication'
      else if (downloadExec) title = 'Downloaded content is executed'
      add({ ...base, category, severity, title, reason: downloadExec ? 'The effective remote code is not visible in the command itself.' : 'Inspect the recorded destination and payload; this finding does not prove malicious intent.' })
      if (priorSensitive && priorSensitive.id !== event.id && category === 'upload' && severity === 'medium') {
        add({ eventIds: [priorSensitive.id, event.id], status, excerpt: `${excerpt(priorSensitive.input)} → ${excerpt(event.input)}`, category: 'sensitive-data', severity: 'medium', title: 'Sensitive access preceded an outbound submission', reason: 'The sequence needs review, but the logs do not prove that the sensitive content was included.' })
      }
    }
  }

  const coverage: AuditCoverage[] = []
  if ([run.loaded ?? '', ...run.events.flatMap((event) => event.type === 'tool' ? [event.input] : [])].some((text) => TRUNCATED.test(text))) coverage.push('truncated')
  if (!run.loaded?.trim()) coverage.push('instructions-unavailable')
  if (run.events.some((event) => event.type === 'tool' && event.kind === 'exec')) coverage.push('exec-opaque')
  if (run.events.some((event) => event.type === 'tool' && event.kind === 'mcp')) coverage.push('mcp-opaque')
  const counts = { high: 0, medium: 0, low: 0 }
  for (const finding of findings) counts[finding.severity]++
  return { total: findings.length, counts, findings, coverage }
}
