import type { GapKind, Learned, MemFinding, SessionRecord, ToolTally } from '../types'
import { benchOf, gapKinds, parseLines, textOf, upsertRow } from './bench'
import type { Entry } from './bench'
import { errorHead, kilo, mask } from './format'
import { BIG_RESULT_TOKENS, bump, estTokens, median, p90 } from './insights'
import type { Insight } from './insights'
import { LEARN } from './learn-strings'
import { cfg } from './state'

// Sessions kept per project; older ones fall off, so what is learned follows how the project works now.
export const KEEP_SESSIONS = 30
// Tools kept per session record, the most called first, so the store stays small.
const KEEP_TOOLS = 60
const KEEP_ERRS = 40
// Evidence a learned item needs before it shows.
export const MIN_CALLS = 10
export const MIN_SESSIONS = 3
export const FLAKY_SHARE = 0.25
export const UNUSED_SESSIONS = 5
export const UNUSED_TOKENS = 1000
export const HABIT_BIG = 4
// A turn this far past the 90th percentile of past turns' tool calls runs long; needs this many past turns, and never under this many calls.
export const ENVELOPE_MARGIN = 1.25
export const ENVELOPE_MIN_SAMPLES = 5
export const ENVELOPE_MIN_CALLS = 10
const GAP_KINDS: readonly GapKind[] = ['failed', 'stale', 'claim', 'todos', 'agent', 'fable', 'uncovered', 'empty', 'dropped', 'deleted', 'skipped', 'unchecked', 'loosened']
// Suggest a plan this far below where past sessions compacted; with no history, at this share of the window.
export const CTX_MARGIN = 0.9
export const CTX_FALLBACK = 0.7
// Early manual /compacts teach nothing: the plan never warns below half the window.
export const CTX_FLOOR = 0.5

export const EMPTY_LEARNED: Learned = { current: '', sessions: [], mem: [], bench: [] }

export const lt = () => LEARN[cfg.lang] ?? LEARN.en!

export function storeKey(cwd: string): string {
  return `proj:${cwd}`
}

// A store written by an older version, or by nothing yet, comes back as a valid shape.
export function shapeLearned(v: unknown): Learned {
  const o = (v ?? {}) as Partial<Learned>
  return { ...EMPTY_LEARNED, ...o, sessions: Array.isArray(o.sessions) ? o.sessions : [], mem: Array.isArray(o.mem) ? o.mem : [], bench: Array.isArray(o.bench) ? o.bench : [] }
}

export function newRecord(id: string, at: number): SessionRecord {
  return { id, at, model: '', effort: '', peak: 0, window: 0, compactAt: [], turns: 0, tools: {}, mcp: {}, gaps: {}, errs: {}, errAt: {} }
}

// A rejected call says nothing about the tool.
const REJECTED = /^The user doesn't want to proceed|tool use was rejected/i

// Adds one call to a session record, in place: the record is the session's own working copy.
export function tally(rec: SessionRecord, tool: string, isError: boolean, error: string, resultTokens: number, call?: string) {
  const t: ToolTally = (rec.tools[tool] ??= { calls: 0, errors: 0, big: 0 })
  t.calls += 1
  if (isError && !REJECTED.test(error.trim())) {
    t.errors += 1
    t.lastErr = lastErrOf(error)
    addErr(rec, error)
    noteCause(rec, tool, error, call)
  }
  if (resultTokens >= BIG_RESULT_TOKENS) t.big += 1
}

function addErr(rec: SessionRecord, error: string) {
  const sig = errSig(error)
  if (sig) rec.errs = bump(rec.errs ?? {}, sig)
}

// Claude's own file tools fail for reasons that say nothing about the project.
const RUNS_CODE = /^(Bash|PowerShell|mcp__.+)$/

// The last call with a cause replaces an earlier one and moves to the end: what followed it is likeliest the fix.
function noteCause(rec: SessionRecord, tool: string, error: string, call?: string) {
  const cause = call && RUNS_CODE.test(tool) ? causeOf(error) : undefined
  if (!cause || !call) return
  const { [cause]: _, ...rest } = rec.errAt ?? {}
  rec.errAt = { ...rest, [cause]: call }
}

export function addGaps(rec: SessionRecord, kinds: readonly GapKind[]) {
  for (const k of kinds) rec.gaps = { ...rec.gaps, [k]: (rec.gaps?.[k] ?? 0) + 1 }
}

export function trimTools(rec: SessionRecord): SessionRecord {
  const entries = Object.entries(rec.tools)
  const errs = Object.entries(rec.errs ?? {})
  const out = entries.length <= KEEP_TOOLS ? rec : { ...rec, tools: Object.fromEntries(entries.sort((a, b) => b[1].calls - a[1].calls).slice(0, KEEP_TOOLS)) }
  const errAt = Object.entries(rec.errAt ?? {})
  return {
    ...out,
    ...(errs.length > KEEP_ERRS ? { errs: Object.fromEntries(errs.sort((a, b) => b[1] - a[1]).slice(0, KEEP_ERRS)) } : {}),
    ...(errAt.length > KEEP_ERRS ? { errAt: Object.fromEntries(errAt.slice(-KEEP_ERRS)) } : {}),
  }
}

// Puts a session's record in place of its earlier one, oldest first, the last KEEP_SESSIONS kept.
export function upsert(learned: Learned, rec: SessionRecord): Learned {
  const sessions = [...learned.sessions.filter(s => s.id !== rec.id), trimTools(rec)].sort((a, b) => a.at - b.at).slice(-KEEP_SESSIONS)
  return { ...learned, sessions, bench: upsertRow(learned.bench, rec) }
}

// Characters that show nothing or that a terminal acts on: they can carry text nobody sees, or split a secret past the mask.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u
// Colour codes and spaces at the ends of a line go, tabs become spaces.
const plainLine = (line: string) => line.trim().replace(/^(?:\u001b\[[\d;]*m\s*)+|(?:\u001b\[[\d;]*m\s*)+$/g, '').trim().replace(/\t/g, ' ')

// A quote that opens a value and does not close: the value may be a secret that goes on past the text there is.
const OPEN_VALUE = /((?:^|[\s=:(,[{])(["']))(?:(?!\2).)+$/

// What may be stored or drafted of an error, by line. None when any line hides characters, as what is left could be part of a secret.
function errorLines(text: string): string[] {
  const lines = errorHead(text).split('\n').map(plainLine)
  if (lines.some(l => HIDDEN.test(l))) return []
  // Twice: the mask stops a quoted value at a line end, so the second time the lines are joined by a character that cannot be in them.
  const masked = mask(mask(lines.join('\n')).replaceAll('\n', '\v')).replace(OPEN_VALUE, '$1***')
  // By line as well: a quote further down can seem to close the value.
  return masked.split('\v').map(l => l.replace(OPEN_VALUE, '$1***')).filter(l => l)
}

function lastErrOf(text: string): string | undefined {
  return mask(errorLines(text).join(' ').replace(/\s+/g, ' ')).slice(0, 120).trim() || undefined
}

// The first error line with paths, hex and numbers taken out, so one cause behind different calls reads as one key.
export function errSig(text: string): string | undefined {
  const [first = '', next] = errorLines(text)
  // A failed shell command opens with `Exit code N` whatever the cause: its first output line tells the causes apart.
  const code = first.match(/^Exit code (\d+)$/)
  // A markdown heading (`### Error` from Playwright MCP) names no cause either.
  const line = code || /^#{1,6}\s/.test(first) ? next : first
  if (!line || REJECTED.test(line)) return undefined
  return (code ? `exit ${code[1]}: ` : '') + bare(line)
}

const bare = (line: string) => line.replace(/\/[^\s'"`():]+/g, '<path>').replace(/\b[0-9a-f]{6,}\b/gi, '#').replace(/\d+/g, '#').replace(/\s+/g, ' ').slice(0, 100)

const SAYS_ERROR = /\b(?:\w*(?:error|exception)|err!|fatal|panic(?:ked)?|failed|failure|cannot|can't|could not|unable to|not found|no such|denied|refused|timed out|undefined|unknown|invalid|missing|unexpected)\b/i
// Totals and a runner's closing lines fit any failure, so they name no cause.
const NO_CAUSE = /\b(?:\d+|no) (?:errors?|failed|failures?|warnings?)\b|.*(?:Command failed with exit code|Test failed\.\s+See above|Lifecycle script).*/gi
// A permission or a hook stopped the call: nothing ran.
const NOT_RUN = /^(?:Permission for this|Permission to use |This command requires approval|<tool_use_error>|PreToolUse|Claude requested)/i
// Only by how the text starts: a command's own output comes after its exit code, and an MCP server words its whole error itself.
export const wasRefused = (tool: string, error: string) => !tool.startsWith('mcp__') && (/^The user doesn't want to proceed/.test(error.trim()) || NOT_RUN.test(error.trim()))
// Node and Python print where an error came from, then mostly that source line, then the error.
const SOURCE_AT = /^(?:File ".*", line \d+.*|\S+:\d+)$/
const ERROR_NAME = /^[\w.]*(?:Error|Exception)\b/
const MAX_CAUSE_LINE = 400
const MIN_CAUSE_LETTERS = 12

// The first output line that reads as an error, bared as `errSig` does. `errSig` takes the first line, which is often a step that passed.
// shortcut: English error words only, and one line names the cause; add words when errors in other languages go unmatched.
export function causeOf(text: string): string | undefined {
  if (REJECTED.test(text.trim()) || NOT_RUN.test(text.trim())) return undefined
  const lines = errorLines(text)
  const isSource = (l: string, n: number) => SOURCE_AT.test(l) || (SOURCE_AT.test(lines[n - 1] ?? '') && !ERROR_NAME.test(l))
  const saysError = (l: string) => l.length <= MAX_CAUSE_LINE && SAYS_ERROR.test(l.replace(NO_CAUSE, ''))
  const line = lines.find((l, n) => saysError(l) && !isSource(l, n)) ?? lines.find(saysError)
  const cause = line && bare(line)
  // `Error: #` would match any other bare number.
  return cause && cause.replace(/<path>|[^\p{L}]/gu, '').length >= MIN_CAUSE_LETTERS ? cause : undefined
}

// The newest earlier sessions that hit this cause, with the call to look for.
export function metBefore(learned: Learned, id: string, cause: string): { id: string; at: number; call: string }[] {
  return learned.sessions
    .flatMap(s => {
      const call = s.id === id ? undefined : s.errAt?.[cause]
      return call ? [{ id: s.id, at: s.at, call }] : []
    })
    .sort((a, b) => b.at - a.at)
}

// One transcript file (`<id>.jsonl`) as a session record, for the backfill. Lines that do not parse are skipped.
export function parseTranscript(id: string, text: string | Entry[]): SessionRecord {
  const entries = typeof text === 'string' ? parseLines(text) : text
  const rec = newRecord(id, 0)
  const names = new Map<string, string>()
  // A resumed session repeats entries; each counts once, as in `benchOf`.
  const seen = new Set<string>()
  for (const o of entries) {
    if (typeof o.uuid === 'string') {
      if (seen.has(o.uuid)) continue
      seen.add(o.uuid)
    }
    if (!rec.at && typeof o.timestamp === 'string') rec.at = Date.parse(o.timestamp) || 0
    const content = o.message?.content
    if (o.type === 'assistant' && o.message) {
      if (typeof o.message.model === 'string' && !o.message.model.startsWith('<')) rec.model = o.message.model
      const u = o.message.usage
      if (u && !o.isSidechain) rec.peak = Math.max(rec.peak, (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0))
      for (const b of Array.isArray(content) ? content : []) {
        if (b?.type !== 'tool_use' || typeof b.name !== 'string') continue
        names.set(b.id, b.name)
        tally(rec, b.name, false, '', 0)
      }
    } else if (o.type === 'user' && o.isMeta) {
      addGaps(rec, gapKinds(textOf(content)))
    } else if (o.type === 'user' && Array.isArray(content)) {
      for (const b of content) {
        if (b?.type !== 'tool_result') continue
        const tool = names.get(b.tool_use_id)
        const t = tool === undefined ? undefined : rec.tools[tool]
        if (!t) continue
        const body = textOf(b.content)
        if (b.is_error && !REJECTED.test(body)) {
          t.errors += 1
          t.lastErr = lastErrOf(body)
          addErr(rec, body)
          noteCause(rec, tool!, body, b.tool_use_id)
        }
        if (estTokens(body) >= BIG_RESULT_TOKENS) t.big += 1
      }
    } else if (o.type === 'system' && o.subtype === 'compact_boundary') {
      const pre = Number(o.compactMetadata?.preTokens)
      if (pre > 0) rec.compactAt.push(pre)
    } else if (o.type === 'system' && o.subtype === 'turn_duration') {
      rec.turns += 1
    }
  }
  rec.bench = benchOf(entries)
  return rec
}

// The MCP server part of a tool's wire name: `mcp__github__create_issue` -> `mcp__github`.
export function serverOf(tool: string): string | undefined {
  if (!tool.startsWith('mcp__')) return undefined
  const cut = tool.lastIndexOf('__')
  return cut > 4 ? tool.slice(0, cut) : undefined
}

export type Totals = {
  tools: Record<string, ToolTally & { sessions: number }>
  servers: Record<string, { loaded: number; used: number; tokens: number }>
  errs: Record<string, { n: number; sessions: number }>
  compactAt: number[]
}

// Sums the records; `compactAt` from the past sessions only, so this session's own compactions do not set its threshold.
export function totals(learned: Learned): Totals {
  const out: Totals = { tools: {}, servers: {}, errs: {}, compactAt: [] }
  for (const s of learned.sessions) {
    if (s.id !== learned.current) out.compactAt.push(...s.compactAt)
    const used = new Set<string>()
    for (const [tool, t] of Object.entries(s.tools)) {
      const sum = (out.tools[tool] ??= { calls: 0, errors: 0, big: 0, sessions: 0 })
      sum.calls += t.calls
      sum.errors += t.errors
      sum.big += t.big
      sum.sessions += 1
      if (t.lastErr) sum.lastErr = t.lastErr
      const server = serverOf(tool)
      if (server) used.add(server)
    }
    for (const [server, tokens] of Object.entries(s.mcp)) {
      const sum = (out.servers[server] ??= { loaded: 0, used: 0, tokens: 0 })
      sum.loaded += 1
      sum.tokens = tokens
      if (used.has(server)) sum.used += 1
    }
    for (const [sig, n] of Object.entries(s.errs ?? {})) {
      const sum = (out.errs[sig] ??= { n: 0, sessions: 0 })
      sum.n += n
      sum.sessions += 1
    }
  }
  return out
}

export function errorShare(t: ToolTally): number {
  return t.calls > 0 ? t.errors / t.calls : 0
}

export function isFlaky(t: ToolTally & { sessions: number }): boolean {
  return t.calls >= MIN_CALLS && t.sessions >= MIN_SESSIONS && errorShare(t) >= FLAKY_SHARE
}

// Where past sessions compacted, as a share of the window, rounded to a percent; undefined with no history.
export function typicalCompact(sum: Totals, window: number): number | undefined {
  const m = median(sum.compactAt)
  return m === undefined || window <= 0 ? undefined : Math.min(100, Math.round((m / window) * 100))
}

export type Live = { percent?: number; window: number; model: string; effort: string; calls?: number }

// What past sessions say about this one, as Focus items. Suggestions only: nothing here changes the session.
export function learnedItems(learned: Learned, live: Live): Insight[] {
  // Learning off, or not started: nothing to say.
  if (!learned.current) return []
  const t = lt()
  const out: Insight[] = []
  const sum = totals(learned)
  const past = learned.sessions.filter(s => s.id !== learned.current && s.compactAt.length > 0).length

  const { percent, window } = live
  if (percent !== undefined && window > 0) {
    const m = median(sum.compactAt)
    // Past sessions on a larger window compacted later than this one can.
    const limit = m === undefined ? window * CTX_FALLBACK : Math.max(Math.min(m, window) * CTX_MARGIN, window * CTX_FLOOR)
    if ((percent / 100) * window >= limit) {
      const tips = [t.tipCompact]
      if (/^(high|xhigh|max)$/.test(live.effort)) tips.push(t.tipEffort)
      if (/opus|fable/i.test(live.model)) tips.push(t.tipModel)
      out.push({
        key: `ctxplan:${Math.floor(percent / 5)}`,
        score: 85,
        tag: t.tag.plan,
        color: 'red',
        text: t.ctxPlan(percent, tips.join(' · '), past, typicalCompact(sum, window)),
        prompt: cfg.t.ins.promptContext(percent),
      })
    }
  }

  const flaky = Object.entries(sum.tools)
    .filter(([, v]) => isFlaky(v))
    .sort((a, b) => errorShare(b[1]) - errorShare(a[1]))
    .slice(0, 2)
  for (const [tool, v] of flaky) {
    const pct = Math.round(errorShare(v) * 100)
    out.push({ key: `flaky:${tool}`, score: 38, tag: t.tag.flaky, color: 'yellow', text: t.flaky(tool, pct, v.calls, v.sessions, v.lastErr) })
  }

  for (const [server, v] of Object.entries(sum.servers)) {
    if (v.loaded >= UNUSED_SESSIONS && v.used === 0 && v.tokens >= UNUSED_TOKENS) {
      out.push({ key: `unused:${server}`, score: 20, tag: t.tag.unused, color: 'blue', text: t.unused(server.slice(5), v.loaded, kilo(v.tokens)) })
    }
  }

  const habit = Object.entries(sum.tools)
    .filter(([, v]) => v.big >= HABIT_BIG && v.sessions >= MIN_SESSIONS)
    .sort((a, b) => b[1].big - a[1].big)[0]
  if (habit) out.push({ key: `habit:${habit[0]}`, score: 18, tag: t.tag.habit, color: 'blue', text: t.habit(habit[0], habit[1].big, habit[1].sessions) })

  // The gap the done gate sent back in the most sessions; a CLAUDE.md rule may stop it.
  const [kind, n] = GAP_KINDS.map(k => [k, learned.sessions.filter(s => (s.gaps?.[k] ?? 0) > 0).length] as const).sort((a, b) => b[1] - a[1])[0]!
  if (n >= MIN_SESSIONS) {
    const what = t.gateKind[kind]
    const rule = t.gateRule[kind === 'failed' || kind === 'stale' || kind === 'claim' || kind === 'uncovered' || kind === 'empty' || kind === 'dropped' ? 'check' : kind]
    const total = Math.max(n, learned.sessions.filter(s => s.bench?.mod).length)
    out.push({ key: `gate:${kind}`, score: 30, tag: t.tag.gate, color: 'yellow', text: t.gateHabit(what, n, total), prompt: t.promptGateRule(what, rule) })
  }

  if (learned.met) {
    const { cause, call, path, at } = learned.met
    out.push({ key: `met:${cause}`, score: 65, tag: t.tag.met, color: 'yellow', text: t.met(cause, new Date(at).toISOString().slice(0, 10)), prompt: t.promptMet(cause, call, path) })
  }

  // The error met in the most sessions; a CLAUDE.md note may save finding it again.
  const recur = Object.entries(sum.errs)
    .filter(([, v]) => v.sessions >= MIN_SESSIONS)
    .sort((a, b) => b[1].sessions - a[1].sessions || b[1].n - a[1].n)[0]
  if (recur) out.push({ key: `recur:${recur[0]}`, score: 32, tag: t.tag.recur, color: 'yellow', text: t.recur(recur[0], recur[1].sessions, recur[1].n), prompt: t.promptRecur(recur[0]) })

  // shortcut: p90 over every past prompt that used tools; TokenEconomizer keeps only turns that ended well, do that if long good turns drown the signal.
  const pastCalls = learned.sessions.filter(s => s.id !== learned.current).flatMap(s => s.bench?.turnCalls ?? [])
  const usual = p90(pastCalls)
  if (live.calls !== undefined && usual !== undefined && pastCalls.length >= ENVELOPE_MIN_SAMPLES && live.calls >= ENVELOPE_MIN_CALLS && live.calls >= ENVELOPE_MARGIN * usual) {
    out.push({ key: `long:${Math.floor(live.calls / 10)}`, score: 35, tag: t.tag.long, color: 'yellow', text: t.longTurn(live.calls, usual), prompt: t.promptLongTurn(live.calls, usual) })
  }

  for (const f of learned.mem) out.push(memItem(f))
  return out
}

function memItem(f: MemFinding): Insight {
  const t = lt()
  const text = t.mem[f.kind](f.detail)
  return { key: `mem:${f.kind}:${f.file}:${f.detail}`, score: f.kind === 'missingIndex' || f.kind === 'staleRef' ? 32 : 22, isGlobal: true, tag: t.tag.memory, color: 'yellow', text, prompt: t.promptMemory(f.file, text) }
}
