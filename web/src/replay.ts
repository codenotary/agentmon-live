import type { Check, TraceCall, WebSnapshot } from '../../types/index'

import { STARTS_AGENT } from './waterfall.ts'

const EDITS = /^(Edit|Write|MultiEdit|NotebookEdit)$/
export const REEL_MS = 30_000
const TRAVEL_MS = 700
const MAX_STOPS = 24
const MAX_HOLDS = 8
const MAX_ENDS = 5

export type Result = Check['result'] | 'denied' | 'empty' | 'stale'
export type TestRun = { result: Result; ran?: number }
export type Bar = { call: TraceCall; end: number; result: Result; knownAt: number; test?: TestRun }
// A call Claude goes to on the desk, in play time: when it sets off and when it gets there.
export type Stop = { bar: Bar; leave: number; arrive: number }
export type Moment = { at: number; result: Result; critical: boolean } & (
  | { kind: 'start' | 'finish'; call: TraceCall; isTest: boolean }
  | { kind: 'check'; check: Check }
  | { kind: 'gate'; gate: NonNullable<WebSnapshot['gate']> }
)

function windowOf(s: WebSnapshot, index: number) {
  const turn = s.turns?.[index]
  if (!turn || s.now < s.turns.at(-1)!.startedAt) return
  const from = turn.startedAt
  const next = s.turns[index + 1]
  const end = turn.isLive ? s.now : from + turn.wallMs
  const to = Math.min(end, s.now, next?.startedAt ?? Infinity)
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return
  const inside = (at: number) => at >= from && at <= to && at !== next?.startedAt
  // A stop hook can record the verdict after finishTurn. Keep the actual timestamp
  // on the gate and attach it to the recap, without lengthening the turn.
  const gate = s.gate && s.gate.at >= from && s.gate.at <= s.now &&
    (!next || s.gate.at < next.startedAt) ? s.gate : undefined
  return { from, to, inside, gate }
}

// What a call is on the desk: work on files, a command on the screen, or the start of a subagent.
export function workOf({ tool, kind, files }: TraceCall): 'read' | 'edit' | 'shell' | 'agent' | undefined {
  if (STARTS_AGENT.test(tool) || /(^|\/)spawn_(agent|run)$/.test(tool)) return 'agent'
  if (EDITS.test(tool) || kind === 'edit') return 'edit'
  if (tool === 'Read' || (kind === 'read' && files)) return 'read'
  return tool === 'Bash' || kind === 'execute' ? 'shell' : undefined
}

// `mcp__plugin_playwright_playwright__browser_click`, or Kiro Crew's `@playwright/browser_click`: the server's own name and its tool.
export function serverOf(tool: string): { name: string; tool: string } | undefined {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool) ?? /^@([^/]+)\/(.+)$/.exec(tool)
  return m ? { name: m[1]!.replace(/^plugin_(?:.*_)?|^claude_ai_/, '').replaceAll('_', ' '), tool: m[2]! } : undefined
}

// As `category` in hooks/label.ts.
export const isBrowser = (tool: string) => /^(mcp__|@)/.test(tool) && /playwright|browser|chrome/i.test(tool)

const GIT_WORDS = { commit: 'git commit', push: 'git push', pr: 'gh pr create' }
// A call keeps only the first git part of its command: the steps missing there are named after it.
export const textOf = ({ what, git = [] }: TraceCall) => [what, ...new Set(git.map(step => GIT_WORDS[step]).filter(word => !what.includes(word)))].join(' … ')

// The files a read or an edit is about. A call with a `kind` may come with a description in place of its file.
export const filesOf = (call: TraceCall) => (call.files?.length ? call.files : call.kind ? [] : [call.what])

export const isFileWork = (call: TraceCall) => /^(read|edit)$/.test(workOf(call) ?? '') && filesOf(call).length > 0

// The files a finished call changed: an edit's own, or the ones a command is known to have changed.
export function editedBy({ call, result }: Bar): string[] {
  const work = workOf(call)
  if (work === 'edit') return result === 'ok' ? filesOf(call) : []
  return (work === 'shell' && call.files) || []
}
export const isEdit = (b: Bar) => (workOf(b.call) === 'edit' && b.result === 'ok') || editedBy(b).length > 0

export function canReplay(s: WebSnapshot, index?: number): boolean {
  if (index === undefined) return (s.turns?.findLastIndex((_, i) => canReplay(s, i)) ?? -1) >= 0
  const span = windowOf(s, index)
  if (!span) return false
  const inside = ({ at }: { at: number }) => span.inside(at)
  return Boolean(s.trace?.some(inside) || s.checks?.some(inside) || span.gate)
}

// turnCount counts finished turns. The list also holds the running one, and a turn a stop hook sent back once more for each time.
export function turnNumber(s: WebSnapshot, i: number): number {
  const isNew = (t: WebSnapshot['turns'][number]) => !t.isContinued
  const last = s.turnCount + s.turns.filter(t => t.isLive && isNew(t)).length
  return Math.max(1, last - s.turns.slice(i + 1).filter(isNew).length)
}

const asTest = ({ result, ran }: { result: Result; ran?: number }): TestRun => ({ result: result === 'ok' && ran === 0 ? 'empty' : result, ...(ran === undefined ? {} : { ran }) })

// The timestamps belong to the producer. Never extend an unfinished call to browser time.
export function replayOf(s: WebSnapshot, index = s.turns.length - 1) {
  const span = windowOf(s, index)
  if (!span) return
  const { from, to, inside, gate } = span
  const calls = [...new Map((s.trace ?? []).filter(c => inside(c.at)).map(c => [c.id, c])).values()]
  const active = new Set(to === s.now ? s.active.map(a => a.id) : [])
  const events: Moment[] = []
  const tests = s.checks.filter(c => c.kind === 'test')
  const bars = calls.map((call): Bar => {
    const end = call.ms === undefined || call.ms < 0 ? undefined : call.at + call.ms
    const finished = end !== undefined && inside(end)
    const observed = finished || (end === undefined && to === s.now)
    const result: Result = observed && call.isDenied ? 'denied' : observed && call.isFailed ? 'failed' : finished ? 'ok' : active.has(call.id) ? 'running' : 'unknown'
    const critical = result === 'denied' || result === 'failed'
    // A call recorded by an older mod does not say it: a check names the last run, and an earlier one ends with the same command.
    const isSame = tests.some(t => t.command === call.what.split(/;|&&|\n/).at(-1)?.trim())
    const told = call.test ?? tests.find(t => t.at === call.at) ?? (isSame ? { result } : undefined)
    const test = told && asTest(told.result === 'running' && result !== 'running' ? { result: 'unknown' } : told)
    events.push({ kind: 'start', at: call.at, call, isTest: test !== undefined, result: finished || active.has(call.id) ? 'running' : 'unknown', critical: false })
    // Without a duration even a known rejection has no precise finish time.
    // A run in the background or behind a pipe ends well whatever its tests did; a failed call may have failed at something else.
    const ended = result === 'ok' && test ? test.result : result
    if (finished || critical) events.push({ kind: 'finish', at: finished ? end : to, call, isTest: test?.result === ended, result: ended, critical: critical || ended === 'failed' })
    return { call, end: finished ? end : active.has(call.id) ? to : call.at, result, knownAt: finished ? end : to, ...(test ? { test } : {}) }
  })
  for (const check of s.checks) {
    if (!inside(check.at)) continue
    const run = bars.find(b => b.call.at === check.at)
    // The check stands at its call's start, and its result is known at the call's end; until then the call says that it runs.
    if (run && check.result === 'running') continue
    const result = check.kind === 'test' ? asTest(check).result : check.result
    const passedAt = run?.knownAt ?? check.at
    events.push({ kind: 'check', at: passedAt, check, result, critical: result === 'failed' || result === 'empty' })
    if (check.kind === 'test' && result === 'ok') {
      // editedAt alone is the last edit. Per-file timestamps can prove an earlier change.
      const edits = [s.files.editedAt, ...Object.values(s.files.editedTimes ?? {}), ...bars.filter(b => b !== run && isEdit(b)).map(b => b.knownAt)]
      const at = Math.max(passedAt, Math.min(...edits.filter(at => at > check.at && inside(at))))
      if (Number.isFinite(at)) events.push({ kind: 'check', at, check, result: 'stale', critical: true })
    }
  }
  if (gate) events.push({ kind: 'gate', at: Math.min(gate.at, to), gate, result: gate.ok ? 'ok' : 'failed', critical: !gate.ok })
  if (!events.length) return
  events.sort((a, b) => a.at - b.at || Number(a.critical) - Number(b.critical))
  // One that ended between two turns comes back as the next one opens: its report is what starts it.
  const before = s.turns[index - 1]
  const gap = before ? Math.min(from, before.startedAt + before.wallMs) : from
  const returns = new Map(s.agents.flatMap(a => (a.endedAt !== undefined && (inside(a.endedAt) || (a.endedAt > gap && a.endedAt < from)) ? [[a.id, Math.max(from, a.endedAt)] as const] : [])))
  const ends = [...returns.values()].filter(at => at < to).sort((a, b) => a - b).slice(-MAX_ENDS)
  return { from, to, bars, events, returns, ...reelOf(from, to, bars, events, ends) }
}

export function stopsOf(bars: Bar[], positionOf: (at: number) => number, travel = TRAVEL_MS): Stop[] {
  let last = 0
  return bars.filter(b => !b.call.agentId).sort((a, b) => a.call.at - b.call.at).map(bar => {
    const arrive = positionOf(bar.call.at)
    const leave = Math.max(last, arrive - travel)
    last = arrive
    return { bar, leave, arrive }
  })
}

const spread = <T>(list: T[], room: number) => (room > 0 ? list.filter((_, i) => i % Math.ceil(list.length / room) === 0) : [])

// The calls that get time of their own: newest failures first, then each kind spread over the turn.
function picked(bars: Bar[]): Bar[] {
  const isBad = (b: Bar) => b.result === 'failed' || b.result === 'denied'
  const isKey = (b: Bar) => b.test !== undefined || b.call.git !== undefined || isEdit(b) || /^(edit|agent)$/.test(workOf(b.call) ?? '')
  const main = bars.filter(b => !b.call.agentId)
  const list = main.filter(isBad).slice(-MAX_HOLDS)
  for (const kind of [main.filter(b => !isBad(b) && isKey(b)), main.filter(b => !isBad(b) && !isKey(b)), bars.filter(b => b.call.agentId)]) list.push(...spread(kind, MAX_STOPS - list.length))
  return list.sort((a, b) => a.call.at - b.call.at)
}

// Highlights: `source` and `clock` pair each recorded time with its place in a reel where waits shrink and failures hold.
function reelOf(from: number, to: number, bars: Bar[], events: Moment[], ends: number[]) {
  const steps = new Map<number, { lead: number; rest: number }>([[from, { lead: 0, rest: 600 }]])
  const step = (at: number, lead: number, rest: number) => {
    const old = steps.get(at)
    steps.set(at, { lead: Math.max(lead, old?.lead ?? 0), rest: Math.max(rest, old?.rest ?? 0) })
  }
  const visits = picked(bars)
  // A subagent on its way back, then its card with the result.
  for (const at of ends) step(at, 300, 700)
  for (const { call, end, knownAt, test } of visits) {
    step(call.at, TRAVEL_MS, 0)
    if (end <= call.at) continue
    const run = workOf(call) === 'edit' ? 800 : 1000 + Math.min(1400, (end - call.at) / 12)
    const next = visits.find(v => !v.call.agentId && !call.agentId && v.call.at > call.at && v.call.at < knownAt)
    // Claude leaves for the next call before this one is over, so its time to be seen comes before that.
    if (next) step(next.call.at, run + TRAVEL_MS, 0)
    step(knownAt, next ? 300 : run, test || call.git ? 1200 : 350)
  }
  const holds = new Set(events.filter(e => e.at < to && (e.critical || e.kind === 'gate')).slice(-MAX_HOLDS).map(e => e.at))
  for (const at of holds) step(at, 300, 0)
  step(to, 1500, 0)
  const dwell = Math.min(1800, REEL_MS * 0.6 / Math.max(1, holds.size))
  const points = [...steps].sort(([a], [b]) => a - b)
  const moving = points.reduce((sum, [at, { lead, rest }]) => sum + lead + (holds.has(at) || at === to ? 0 : rest), 0)
  const scale = Math.min(1, (REEL_MS - dwell * holds.size) / moving)
  const duration = Math.min(REEL_MS, moving * scale + dwell * holds.size)
  const source: number[] = []
  const clock: number[] = []
  let elapsed = 0
  for (const [at, { lead, rest }] of points) {
    elapsed += at === from ? 0 : lead * scale
    source.push(at)
    clock.push(elapsed)
    // Freeze source time here, even if the next call starts 1 ms later.
    const hold = holds.has(at) ? dwell : at === to ? 0 : rest * scale
    if (hold > 0) {
      elapsed += hold
      source.push(at)
      clock.push(elapsed)
    }
  }
  clock[clock.length - 1] = duration
  return { source, clock, duration, stops: stopsOf(visits, at => clockMap(at, source, clock), TRAVEL_MS * scale) }
}

export type ReplayData = NonNullable<ReturnType<typeof replayOf>>

export function frameAt(data: ReplayData, at: number) {
  const index = data.events.findLastIndex(e => e.at <= at)
  let started = 0, edits = 0, failures = 0
  for (const b of data.bars) {
    if (b.call.at <= at) started++
    if (b.knownAt > at) continue
    if (isEdit(b)) edits++
    if (b.result === 'failed' || b.result === 'denied') failures++
  }
  return { index, event: data.events[index], started, edits, failures }
}

export function isRetry(events: Moment[], e: Moment) {
  if (e.kind !== 'start' || !e.call.what) return false
  const previous = events.findLast(prev => prev.kind === 'finish' && prev.at < e.at &&
    prev.call.agentId === e.call.agentId && prev.call.tool === e.call.tool && prev.call.what === e.call.what)
  return previous?.critical ?? false
}

// Repeated source timestamps represent a hold. Seeking to that instant enters its start.
export function clockMap(value: number, source: number[], target: number[]) {
  const i = source.findIndex(n => n >= value)
  if (i < 0) return target[target.length - 1]!
  if (!i) return target[0]!
  const part = (value - source[i - 1]!) / (source[i]! - source[i - 1]!)
  return target[i - 1]! + part * (target[i]! - target[i - 1]!)
}
