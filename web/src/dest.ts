import type { DestKind, TraceCall, WebSnapshot } from '../../types/index'
import { MAIN_KEY } from './format.ts'

export type DestRow = { key: string; kind: DestKind; name?: string; n: number; failed: number; isLastFailed: boolean; isRunning: boolean; lastAt: number; agents: string[]; calls: TraceCall[] }
export type DestAgent = { key: string; n: number; isRunning: boolean }
export type DestMap = { agents: DestAgent[]; rows: DestRow[]; more: DestRow[] }

export const DEST_ROWS = 6

// The systems the session's calls reached, the latest first, and who reached them. A denied call, or one that waits for approval, reached nothing.
// `held`: keys that keep this order, with any other after them.
export function destMapOf(s: Pick<WebSnapshot, 'trace' | 'active'>, held: readonly string[] = []): DestMap {
  const running = new Set(s.active.map(a => a.id))
  const asking = new Set(s.active.filter(a => a.isAsking).map(a => a.id))
  const agents = new Map<string, DestAgent>()
  const rows = new Map<string, DestRow>()
  const calls = (s.trace ?? []).filter(c => c.dest?.length && !c.isDenied && !asking.has(c.id)).sort((a, b) => a.at - b.at)
  for (const c of calls) {
    const who = c.agentId ?? MAIN_KEY
    const isRunning = running.has(c.id)
    const agent = agents.get(who) ?? { key: who, n: 0, isRunning: false }
    agent.n += 1
    agent.isRunning ||= isRunning
    agents.set(who, agent)
    for (const d of c.dest ?? []) {
      const key = `${d.kind}\u0000${d.name ?? ''}`
      const row = rows.get(key) ?? { key, kind: d.kind, ...(d.name === undefined ? {} : { name: d.name }), n: 0, failed: 0, isLastFailed: false, isRunning: false, lastAt: 0, agents: [], calls: [] }
      row.n += 1
      if (c.isFailed) row.failed += 1
      if (isRunning) row.isRunning = true
      else row.isLastFailed = Boolean(c.isFailed)
      row.lastAt = c.at
      if (!row.agents.includes(who)) row.agents.push(who)
      row.calls.unshift(c)
      rows.set(key, row)
    }
  }
  const placeOf = (r: DestRow) => (held.includes(r.key) ? held.indexOf(r.key) : held.length)
  const latest = [...rows.values()].sort((a, b) => placeOf(a) - placeOf(b) || b.lastAt - a.lastAt)
  const isMain = (a: DestAgent) => Number(a.key === MAIN_KEY)
  return { agents: [...agents.values()].sort((a, b) => isMain(b) - isMain(a)), rows: latest.slice(0, DEST_ROWS), more: latest.slice(DEST_ROWS) }
}
