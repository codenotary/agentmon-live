import type { Check, TraceCall, WebSnapshot } from '../../types/index'

type Result = Check['result'] | 'denied' | 'empty' | 'stale'
export type Moment = { at: number; result: Result; critical: boolean } & (
  | { kind: 'start' | 'finish'; call: TraceCall }
  | { kind: 'check'; check: Check }
  | { kind: 'gate'; gate: NonNullable<WebSnapshot['gate']> }
)

export function canReplay(s: WebSnapshot) {
  const from = s.turns?.at(-1)?.startedAt
  if (from === undefined || !Number.isFinite(from) || !Number.isFinite(s.now) || from >= s.now) return false
  const inside = ({ at }: { at: number }) => at >= from && at <= s.now
  return Boolean(s.trace?.some(inside) || s.checks?.some(inside) || (s.gate && inside(s.gate)))
}

// The timestamps belong to the producer. Never extend an unfinished call to browser time.
export function replayOf(s: WebSnapshot) {
  const to = s.now
  const from = s.turns.at(-1)?.startedAt
  if (from === undefined || !Number.isFinite(from) || !Number.isFinite(to) || from >= to) return
  const inside = (at: number) => at >= from && at <= to
  const calls = [...new Map((s.trace ?? []).filter(c => inside(c.at)).map(c => [c.id, c])).values()]
  const active = new Set(s.active.map(a => a.id))
  const events: Moment[] = []
  const bars = calls.map(call => {
    const end = call.ms === undefined || call.ms < 0 ? undefined : call.at + call.ms
    const finished = end !== undefined && inside(end)
    const result: Result = call.isDenied ? 'denied' : call.isFailed ? 'failed' : finished ? 'ok' : active.has(call.id) ? 'running' : 'unknown'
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
    if (check.kind === 'test' && result === 'ok' && s.files.editedAt > check.at && inside(s.files.editedAt)) {
      events.push({ kind: 'check', at: s.files.editedAt, check, result: 'stale', critical: true })
    }
  }
  const gate = s.gate
  if (gate && inside(gate.at)) events.push({ kind: 'gate', at: gate.at, gate, result: gate.ok ? 'ok' : 'failed', critical: !gate.ok })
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
  return { from, to, bars, events, anchors: [...anchors].sort((a, b) => a - b) }
}

export type ReplayData = NonNullable<ReturnType<typeof replayOf>>

export function frameAt(data: ReplayData, at: number) {
  const index = data.events.findLastIndex(e => e.at <= at)
  return { index, event: data.events[index], started: data.bars.filter(b => b.call.at <= at).length }
}

// Piecewise linear clock, reversible so changing speed or mode never jumps.
export function clockMap(value: number, source: number[], target: number[]) {
  const i = source.findIndex(n => n >= value)
  if (i < 0) return target[target.length - 1]!
  if (!i) return target[0]!
  const part = (value - source[i - 1]!) / (source[i]! - source[i - 1]!)
  return target[i - 1]! + part * (target[i]! - target[i - 1]!)
}
