import type { Check, TraceCall, WebSnapshot } from '../../types/index'

type Result = Check['result'] | 'denied' | 'empty' | 'stale'
export type Moment = { at: number; result: Result; critical: boolean } & (
  | { kind: 'start' | 'finish'; call: TraceCall }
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

export function canReplay(s: WebSnapshot, index?: number): boolean {
  if (index === undefined) return (s.turns?.findLastIndex((_, i) => canReplay(s, i)) ?? -1) >= 0
  const span = windowOf(s, index)
  if (!span) return false
  const inside = ({ at }: { at: number }) => span.inside(at)
  return Boolean(s.trace?.some(inside) || s.checks?.some(inside) || span.gate)
}

// turnCount counts finished turns; the ring also holds the running one.
export const turnNumber = (s: WebSnapshot, i: number) => s.turnCount - s.turns.filter(t => !t.isLive).length + i + 1

// The timestamps belong to the producer. Never extend an unfinished call to browser time.
export function replayOf(s: WebSnapshot, index = s.turns.length - 1) {
  const span = windowOf(s, index)
  if (!span) return
  const { from, to, inside, gate } = span
  const calls = [...new Map((s.trace ?? []).filter(c => inside(c.at)).map(c => [c.id, c])).values()]
  const active = new Set(to === s.now ? s.active.map(a => a.id) : [])
  const events: Moment[] = []
  const bars = calls.map(call => {
    const end = call.ms === undefined || call.ms < 0 ? undefined : call.at + call.ms
    const finished = end !== undefined && inside(end)
    const observed = finished || (end === undefined && to === s.now)
    const result: Result = observed && call.isDenied ? 'denied' : observed && call.isFailed ? 'failed' : finished ? 'ok' : active.has(call.id) ? 'running' : 'unknown'
    const critical = result === 'denied' || result === 'failed'
    events.push({ kind: 'start', at: call.at, call, result: finished || active.has(call.id) ? 'running' : 'unknown', critical: false })
    // Without a duration even a known rejection has no precise finish time.
    if (finished || critical) events.push({ kind: 'finish', at: finished ? end : to, call, result, critical })
    return { call, end: finished ? end : active.has(call.id) ? to : call.at, result, knownAt: finished ? end : to }
  })
  for (const check of s.checks) {
    if (!inside(check.at)) continue
    const result = check.kind === 'test' && check.result === 'ok' && check.ran === 0 ? 'empty' : check.result
    events.push({ kind: 'check', at: check.at, check, result, critical: result === 'failed' || result === 'empty' })
    if (check.kind === 'test' && result === 'ok') {
      // editedAt alone is the last edit. Per-file timestamps can prove an earlier change.
      const edits = [s.files.editedAt, ...Object.values(s.files.editedTimes ?? {})]
      const at = Math.min(...edits.filter(at => at > check.at && inside(at)))
      if (Number.isFinite(at)) events.push({ kind: 'check', at, check, result: 'stale', critical: true })
    }
  }
  if (gate) events.push({ kind: 'gate', at: Math.min(gate.at, to), gate, result: gate.ok ? 'ok' : 'failed', critical: !gate.ok })
  if (!events.length) return
  events.sort((a, b) => a.at - b.at || Number(a.critical) - Number(b.critical))
  // Give each selected beat a readable interval, including the final outcome.
  // The full event list and the time axis always retain the original timestamps.
  const important = events.filter(e => e.critical || e.kind === 'gate')
  const starts = events.filter((e): e is Moment & { kind: 'start' } => e.kind === 'start')
  const anchors = new Set([from, to])
  for (const e of [...important.reverse(), ...starts.slice(-1), ...starts.filter(e => e.call.agentId || /^(Edit|Write|Agent|Task)$/.test(e.call.tool)), ...events]) {
    if (anchors.size >= 10) break
    anchors.add(e.at)
  }
  const beats = [...anchors].sort((a, b) => a - b)
  const hold = new Set(important.map(e => e.at).filter(at => anchors.has(at) && at < to))
  const duration = Math.min(30000, Math.max(to - from, hold.size * 2000))
  const dwell = Math.min(1800, duration * 0.75 / Math.max(1, hold.size))
  const travel = (duration - dwell * hold.size) / (beats.length - 1)
  const source: number[] = []
  const clock: number[] = []
  let elapsed = 0
  for (const at of beats) {
    source.push(at)
    clock.push(elapsed)
    // Freeze source time for selected setbacks, even if the next call starts 1 ms later.
    if (hold.has(at)) {
      elapsed += dwell
      source.push(at)
      clock.push(elapsed)
    }
    elapsed += travel
  }
  clock[clock.length - 1] = duration
  return { from, to, bars, events, source, clock, duration }
}

export type ReplayData = NonNullable<ReturnType<typeof replayOf>>

export function frameAt(data: ReplayData, at: number) {
  const index = data.events.findLastIndex(e => e.at <= at)
  let started = 0, edits = 0, failures = 0
  for (const b of data.bars) {
    if (b.call.at <= at) started++
    if (b.knownAt > at) continue
    if (b.result === 'ok' && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(b.call.tool)) edits++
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
