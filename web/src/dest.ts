import type { DestKind, TraceCall, WebSnapshot } from '../../types/index'
import { callText } from './format.ts'

export type DestRow = { key: string; kind: DestKind; name?: string; n: number; failed: number; isLastFailed: boolean; isRunning: boolean; lastAt: number; calls: TraceCall[] }
export type DestMap = { rows: DestRow[]; more: DestRow[] }
export type DestCall = { call: TraceCall; keys: string[]; isRunning: boolean }
type Seen = Pick<WebSnapshot, 'trace' | 'active'>

// What the page saw of the calls so far: when each was first seen ended, and which it saw running.
export type DestSeen = { ended?: Map<string, number>; ran: Set<string> }

export const DEST_ROWS = 6
// How long a call that ended counts as new.
const NEW_MS = 2600

const keyOf = (d: { kind: DestKind; name?: string }) => `${d.kind}\u0000${d.name ?? ''}`

// The calls that reached a system, oldest first. A denied call, or one that waits for approval, reached nothing.
function reached(s: Seen): DestCall[] {
  const active = new Map(s.active.map(a => [a.id, a]))
  return (s.trace ?? [])
    .filter(c => c.dest?.length && !c.isDenied && !active.get(c.id)?.isAsking)
    .sort((a, b) => a.at - b.at)
    .map(call => ({ call, keys: (call.dest ?? []).map(keyOf), isRunning: active.has(call.id) }))
}

// The systems the session's calls reached, the latest first at the start.
// `held`: the keys as last shown. Those on screen keep their places, and a new one takes the place of the one used longest ago, never of one in use, unless `isFrozen`.
export function destMapOf(s: Seen, held: readonly string[] = [], isFrozen = false): DestMap {
  const all = new Map<string, DestRow>()
  for (const { call: c, isRunning } of reached(s)) {
    for (const d of c.dest ?? []) {
      const key = keyOf(d)
      const row = all.get(key) ?? { key, kind: d.kind, ...(d.name === undefined ? {} : { name: d.name }), n: 0, failed: 0, isLastFailed: false, isRunning: false, lastAt: 0, calls: [] }
      row.n += 1
      if (c.isFailed) row.failed += 1
      if (isRunning) row.isRunning = true
      else row.isLastFailed = Boolean(c.isFailed)
      row.lastAt = c.at
      row.calls.unshift(c)
      all.set(key, row)
    }
  }
  const rows = held.slice(0, DEST_ROWS).flatMap(key => all.get(key) ?? [])
  const placeOf = (r: DestRow) => (isFrozen && held.includes(r.key) ? held.indexOf(r.key) : held.length)
  const more: DestRow[] = []
  for (const r of [...all.values()].filter(r => !rows.includes(r)).sort((a, b) => placeOf(a) - placeOf(b) || Number(b.isRunning) - Number(a.isRunning) || b.lastAt - a.lastAt)) {
    const oldest = rows.filter(x => !x.isRunning).sort((a, b) => a.lastAt - b.lastAt)[0]
    if (rows.length < DEST_ROWS) rows.push(r)
    else if (!isFrozen && oldest && (r.isRunning || r.lastAt > oldest.lastAt)) more.push(...rows.splice(rows.indexOf(oldest), 1, r))
    else more.push(r)
  }
  return { rows, more }
}

// The newest calls that reached a system, newest first; one that still runs stays until it ends. `held`: the ids to keep, with no new one.
export function destCallsOf(s: Seen, held?: readonly string[]): DestCall[] {
  const calls = reached(s).reverse()
  if (held) return calls.filter(c => held.includes(c.call.id))
  const running = calls.filter(c => c.isRunning).slice(0, DEST_ROWS)
  const shown = new Set([...running, ...calls.filter(c => !c.isRunning).slice(0, DEST_ROWS - running.length)])
  return calls.filter(c => shown.has(c))
}

// The calls that just ended, and whether the point still has to fly: not for one seen running, whose point flew already.
// None for calls that had ended before the page opened, or that never said how they ended.
export function newEndsOf(s: Seen, seen: DestSeen, now: number): Map<string, boolean> {
  const isFirst = seen.ended === undefined
  const ended = (seen.ended ??= new Map<string, number>())
  const ends = new Map<string, boolean>()
  for (const { call, isRunning } of reached(s)) {
    if (isRunning) seen.ran.add(call.id)
    else if (call.ms !== undefined) {
      const at = ended.get(call.id) ?? (isFirst ? -NEW_MS : now)
      ended.set(call.id, at)
      if (now - at < NEW_MS) ends.set(call.id, !seen.ran.has(call.id))
    }
  }
  return ends
}

// What ran on the other machine: the destination beside it already says `ssh <host>`. Anything but one plain ssh command shows whole.
export function remoteText(c: TraceCall): string {
  const host = c.dest?.length === 1 && c.dest[0]?.kind === 'ssh' ? c.dest[0].name : undefined
  if (!host || !c.what.startsWith('ssh ')) return c.what
  const from = c.what.indexOf(` ${host} `)
  const rest = from < 0 ? '' : c.what.slice(from + host.length + 2).trim()
  const quoted = /^(['"])((?:(?!\1)[\s\S])+)(?:\1(?:\s*2>&1)?)?$/.exec(rest)?.[2]
  return quoted ?? (/^[^'"|;&<>]+$/.test(rest) ? rest : c.what)
}

// Its short name when Claude gave one, with the command under it.
export const destText = (c: TraceCall): { title: string; command?: string } => (c.label === undefined ? { title: remoteText(c) } : { title: callText(c), command: remoteText(c) })
