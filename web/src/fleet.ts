import type { WebSnapshot } from '../../types/index'
import { callText, firstLine, sessionNames, stateOf } from './format.ts'

// The page across all sessions: who works, who waits for the person, and what it cost. Pure, so its rules can be tested without a browser.
export type FleetState = 'waiting' | 'active' | 'idle' | 'silent'
export type FleetRow = {
  id: string
  name: string
  state: FleetState
  // What it does now, or did last; empty when nothing is known.
  doing: string
  // How long the call that asks has waited, as of the session's last snapshot.
  waitMs?: number
  model?: string
  usd: number
  ctxPct?: number
  // Needs attention items marked urgent, and the first one's text.
  urgent: number
  need?: string
  // The done gate's attention score for the turn under way.
  score?: number
  // A session of another version: only its name and folder are sure.
  isOld: boolean
}
export type Fleet = {
  rows: FleetRow[]
  counts: Record<FleetState, number>
  usd: number
  // The plan's 5-hour quota, from the session that reported last: every session of one account shares it.
  quotaPct?: number
  longestWaitMs?: number
  // The one sentence on top: the first session that waits, else the first with an urgent item, else how many work.
  head: { kind: 'waits' | 'look' | 'working' | 'idle'; row?: FleetRow; more: number }
}

export const FLEET_ORDER: readonly FleetState[] = ['waiting', 'active', 'idle', 'silent']

function doingOf(s: WebSnapshot): { text: string; waitMs?: number } {
  const asking = s.active.find(a => a.isAsking)
  if (asking) return { text: `${asking.tool} ${firstLine(callText(asking))}`.trim(), waitMs: Math.max(0, s.now - asking.startedAt) }
  const waiting = s.agents.find(a => a.status === 'waiting')
  if (waiting) return { text: firstLine(waiting.task || waiting.type) }
  const running = s.active[0]
  if (running) return { text: `${running.tool} ${firstLine(callText(running))}`.trim() }
  const agent = s.agents.find(a => a.status === 'running')
  if (agent) return { text: firstLine(agent.task || agent.type) }
  return { text: firstLine(s.turns.at(-1)?.prompt ?? '') }
}

function rowOf(id: string, name: string, s: WebSnapshot, isSilent: boolean): FleetRow {
  if (s.v !== 1) return { id, name, state: isSilent ? 'silent' : 'idle', doing: '', usd: 0, urgent: 0, isOld: true }
  const { text, waitMs } = doingOf(s)
  const urgent = s.focus.filter(f => f.isUrgent)
  // A result from before this prompt says nothing about the turn under way.
  const gate = s.gate && s.gate.at >= (s.main.turnAt ?? 0) ? s.gate : undefined
  return {
    id,
    name,
    state: isSilent ? 'silent' : stateOf(s),
    doing: text,
    waitMs: isSilent ? undefined : waitMs,
    model: s.main.model,
    usd: s.usage.usd,
    ctxPct: s.usage.ctxPct,
    urgent: urgent.length,
    need: urgent[0] ? `${urgent[0].tag} ${urgent[0].text}`.trim() : undefined,
    score: gate?.score,
    isOld: false,
  }
}

export function fleetOf(sessions: ReadonlyMap<string, WebSnapshot>, silent: ReadonlySet<string>): Fleet {
  const names = sessionNames(sessions)
  const rows = [...sessions]
    .map(([id, s]) => rowOf(id, names.get(id) ?? id, s, silent.has(id)))
    // Who waits comes first, then who works; the costliest first within a state.
    .sort((a, b) => FLEET_ORDER.indexOf(a.state) - FLEET_ORDER.indexOf(b.state) || b.usd - a.usd || a.name.localeCompare(b.name))
  const counts: Record<FleetState, number> = { waiting: 0, active: 0, idle: 0, silent: 0 }
  for (const r of rows) counts[r.state] += 1
  const newest = [...sessions.values()].filter(s => s.v === 1 && s.usage.rate.some(r => r.kind === 'five_hour')).sort((a, b) => a.now - b.now).at(-1)
  const waits = rows.flatMap(r => (r.waitMs === undefined ? [] : [r.waitMs]))
  const waiting = rows.filter(r => r.state === 'waiting')
  const looks = rows.filter(r => r.state !== 'waiting' && r.state !== 'silent' && r.urgent > 0)
  const head: Fleet['head'] = waiting[0] ? { kind: 'waits', row: waiting[0], more: waiting.length - 1 }
    : looks[0] ? { kind: 'look', row: looks[0], more: looks.length - 1 }
    : counts.active > 0 ? { kind: 'working', more: 0 }
    : { kind: 'idle', more: 0 }
  return {
    rows,
    counts,
    usd: rows.reduce((sum, r) => sum + r.usd, 0),
    quotaPct: newest?.usage.rate.find(r => r.kind === 'five_hour')?.pct,
    longestWaitMs: waits.length ? Math.max(...waits) : undefined,
    head,
  }
}

// A part's share of the bar, with a floor so one session among many still shows its name.
export function sharesOf(counts: Record<FleetState, number>, floorPct = 12): { state: FleetState; n: number; pct: number }[] {
  const parts = FLEET_ORDER.filter(k => counts[k] > 0).map(k => ({ state: k, n: counts[k] }))
  const total = parts.reduce((sum, x) => sum + x.n, 0)
  if (total === 0) return []
  const raw = parts.map(x => ({ ...x, pct: Math.max(floorPct, (x.n / total) * 100) }))
  const sum = raw.reduce((a, x) => a + x.pct, 0)
  return raw.map(x => ({ ...x, pct: (x.pct / sum) * 100 }))
}
