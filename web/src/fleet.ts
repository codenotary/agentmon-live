import type { WebSnapshot } from '../../types/index'
import type { FeedEvent } from './events.ts'
import { callText, firstLine, sessionNames, stateOf } from './format.ts'

// The page across all sessions: who works, who waits for the person, and what it cost. Pure, so its rules can be tested without a browser.
export type FleetState = 'waiting' | 'active' | 'idle' | 'silent'
export type FleetRow = {
  id: string
  name: string
  // The project folder the session works in; a worktree counts as its project.
  project: string
  // The short name beside its project on the map: the branch, with the id when two share one.
  label: string
  state: FleetState
  // What it does now, or did last; empty when nothing is known.
  doing: string
  // How long the call that asks has waited, as of the session's last snapshot.
  waitMs?: number
  model?: string
  usd: number
  ctxPct?: number
  // Where auto-compaction runs, as a share of the window, when the session reports it.
  compactAt?: number
  // Needs attention items marked urgent, and the first one's text.
  urgent: number
  need?: string
  // The done gate's attention score for the turn under way.
  score?: number
  // Subagents running or waiting, and tool calls in flight.
  agents: number
  calls: number
  // A session of another version: only its name and folder are sure.
  isOld: boolean
}
export type RunningCall = { id: string; session: string; name: string; what: string; startedAt: number; isAgent: boolean }
export type Fleet = {
  rows: FleetRow[]
  counts: Record<FleetState, number>
  usd: number
  // The plan's 5-hour quota, from the session that reported last: every session of one account shares it.
  quotaPct?: number
  quotaResetsAt?: number
  // Input read from the prompt cache across the sessions' main loops.
  cachePct?: number
  longestWaitMs?: number
  // Calls in flight, oldest first, as of each session's last snapshot.
  running: RunningCall[]
  // The one sentence on top: the first session that waits, else the first with an urgent item, else how many work.
  head: { kind: 'waits' | 'look' | 'working' | 'idle'; row?: FleetRow }
  // Who the page points to first: who waits, then who needs a look.
  stops: { row: FleetRow; kind: 'waits' | 'look' }[]
}

export const FLEET_ORDER: readonly FleetState[] = ['waiting', 'active', 'idle', 'silent']

// A worktree under `.claude/worktrees/` stands for its project.
export function projectOf(cwd: string | undefined): string {
  const path = (cwd ?? '').replace(/\\/g, '/').replace(/\/\.claude\/worktrees\/[^/]+.*$/, '').replace(/\/+$/, '')
  return path.split('/').at(-1) || path || '?'
}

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
  const project = projectOf(s.session?.cwd)
  const label = s.session?.branch ?? ''
  if (s.v !== 1) return { id, name, project, label, state: isSilent ? 'silent' : 'idle', doing: '', usd: 0, urgent: 0, agents: 0, calls: 0, isOld: true }
  const { text, waitMs } = doingOf(s)
  const urgent = s.focus.filter(f => f.isUrgent)
  // A result from before this prompt says nothing about the turn under way.
  const gate = s.gate && s.gate.at >= (s.main.turnAt ?? 0) ? s.gate : undefined
  const { ctxPct, compactPct } = s.usage
  return {
    id,
    name,
    project,
    label,
    state: isSilent ? 'silent' : stateOf(s),
    doing: text,
    waitMs: isSilent ? undefined : waitMs,
    model: s.main.model,
    usd: s.usage.usd,
    ctxPct,
    compactAt: ctxPct !== undefined && compactPct ? Math.min(100, (ctxPct / compactPct) * 100) : undefined,
    urgent: urgent.length,
    need: urgent[0] ? `${urgent[0].tag} ${urgent[0].text}`.trim() : undefined,
    score: gate?.score,
    agents: s.agents.filter(a => a.status === 'running' || a.status === 'waiting').length,
    calls: s.active.length,
    isOld: false,
  }
}

export function fleetOf(sessions: ReadonlyMap<string, WebSnapshot>, silent: ReadonlySet<string>): Fleet {
  const names = sessionNames(sessions)
  const rows = [...sessions]
    .map(([id, s]) => rowOf(id, names.get(id) ?? id, s, silent.has(id)))
    // Who waits comes first, then who works; the costliest first within a state.
    .sort((a, b) => FLEET_ORDER.indexOf(a.state) - FLEET_ORDER.indexOf(b.state) || b.usd - a.usd || a.name.localeCompare(b.name))
  for (const r of rows) {
    const twins = rows.filter(x => x.project === r.project && x.label === r.label).length
    if (!r.label || twins > 1) r.label = [r.label, r.id.slice(0, 4)].filter(Boolean).join(' · ')
  }
  const counts: Record<FleetState, number> = { waiting: 0, active: 0, idle: 0, silent: 0 }
  for (const r of rows) counts[r.state] += 1
  const current = [...sessions].filter(([id, s]) => s.v === 1 && !silent.has(id)).map(([, s]) => s)
  const newest = current.filter(s => s.usage.rate.some(r => r.kind === 'five_hour')).sort((a, b) => a.now - b.now).at(-1)
  const quota = newest?.usage.rate.find(r => r.kind === 'five_hour')
  const tokensIn = current.reduce((sum, s) => sum + s.insights.tokens.mainIn, 0)
  const tokensCached = current.reduce((sum, s) => sum + s.insights.tokens.mainCached, 0)
  const waits = rows.flatMap(r => (r.waitMs === undefined ? [] : [r.waitMs]))
  const stops = [
    ...rows.filter(r => r.state === 'waiting').map(row => ({ row, kind: 'waits' as const })),
    ...rows.filter(r => r.state !== 'waiting' && r.state !== 'silent' && r.urgent > 0).map(row => ({ row, kind: 'look' as const })),
  ]
  const first = stops[0]
  const running = [...sessions].filter(([id, s]) => s.v === 1 && !silent.has(id)).flatMap(([id, s]) => s.active.filter(a => !a.isAsking).map(a => ({
    id: `${id}:${a.id}`,
    session: id,
    name: names.get(id) ?? id,
    what: `${a.tool} ${firstLine(callText(a))}`.trim(),
    startedAt: a.startedAt,
    isAgent: a.agentId !== undefined,
  }))).sort((a, b) => a.startedAt - b.startedAt)
  return {
    rows,
    counts,
    usd: rows.reduce((sum, r) => sum + r.usd, 0),
    quotaPct: quota?.pct,
    quotaResetsAt: quota?.resetsAt,
    cachePct: tokensIn > 0 ? Math.round((tokensCached / tokensIn) * 100) : undefined,
    longestWaitMs: waits.length ? Math.max(...waits) : undefined,
    running,
    head: first ? { kind: first.kind, row: first.row } : { kind: counts.active > 0 ? 'working' : 'idle' },
    stops,
  }
}

// Where each session sits on the map. The more it needs you, the nearer the middle; its bearing follows its id, so it stays put as others come and go.
export type Contact = { id: string; angle: number; r: number; need: number }

// FNV-1a: the same id gives the same bearing in every browser.
export function hashOf(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}

// How long a wait takes to pull a session all the way in.
const FULL_WAIT_MS = 5 * 60_000
// 0 is the rim, 1 the centre: waiting comes in closer the longer it waits, then an urgent item, then work, then idle; silent sits on the rim.
export function needOf(row: Pick<FleetRow, 'state' | 'urgent' | 'waitMs'>): number {
  if (row.state === 'waiting') return 0.82 + 0.13 * Math.min(1, (row.waitMs ?? 0) / FULL_WAIT_MS)
  if (row.state === 'silent') return 0
  if (row.urgent > 0) return 0.58
  return row.state === 'active' ? 0.3 : 0.1
}

// Two contacts closer than this on the same ring would print over each other.
const MIN_GAP = 0.42
// shortcut: a contact moves off another's bearing at most once round the circle; with dozens of sessions on one ring they still crowd, so spread them over rings if people run that many.
export function contactsOf(rows: readonly Pick<FleetRow, 'id' | 'state' | 'urgent' | 'waitMs'>[]): Contact[] {
  const placed: Contact[] = []
  for (const row of [...rows].sort((a, b) => hashOf(a.id) - hashOf(b.id))) {
    const need = needOf(row)
    const r = 0.97 - need * 0.72
    let angle = ((hashOf(row.id) % 3600) / 3600) * Math.PI * 2
    for (let tries = 0; tries < 15; tries += 1) {
      const clash = placed.find(c => Math.abs(c.r - r) < 0.18 && Math.abs(Math.atan2(Math.sin(c.angle - angle), Math.cos(c.angle - angle))) < MIN_GAP / Math.max(r, 0.2))
      if (!clash) break
      angle += MIN_GAP
    }
    placed.push({ id: row.id, angle, r, need })
  }
  return placed
}

// The calls of every session that still reports, newest last, from each one's trace.
type CallAt = { session: string; at: number; tool: string; isFailed: boolean; isAgent: boolean }
function callsOf(sessions: ReadonlyMap<string, WebSnapshot>, silent: ReadonlySet<string>): CallAt[] {
  return [...sessions].flatMap(([id, s]) => (s.v === 1 && !silent.has(id) && s.trace ? s.trace.map(c => ({ session: id, at: c.at, tool: c.tool, isFailed: Boolean(c.isFailed), isAgent: c.agentId !== undefined })) : []))
}

// What kind of work a call is, by its tool's name.
export type WorkKind = 'shell' | 'edit' | 'read' | 'agent' | 'web' | 'mcp' | 'other'
export const WORK_KINDS: readonly WorkKind[] = ['shell', 'edit', 'read', 'agent', 'web', 'mcp', 'other']
export function kindOfTool(tool: string): WorkKind {
  if (tool.startsWith('mcp__')) return 'mcp'
  if (/^(Bash|BashOutput|KillShell|PowerShell|Monitor)$/.test(tool)) return 'shell'
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(tool)) return 'edit'
  if (/^(Read|Grep|Glob|LS|LSP|NotebookRead)$/.test(tool)) return 'read'
  if (/^(Agent|Task|SendMessage|TaskCreate|TaskUpdate|TaskOutput|TaskStop)$/.test(tool)) return 'agent'
  if (/^(WebFetch|WebSearch)$/.test(tool)) return 'web'
  return 'other'
}

// Where the work of the last minutes went, by kind, largest first; with how many calls, failed ones, sessions and the subagents' share.
export type WorkMix = { parts: { kind: WorkKind; n: number; pct: number }[]; calls: number; failed: number; sessions: number; agentPct: number }
export function mixOf(sessions: ReadonlyMap<string, WebSnapshot>, silent: ReadonlySet<string>, now: number, windowMs = 10 * 60_000): WorkMix {
  const recent = callsOf(sessions, silent).filter(c => c.at > now - windowMs && c.at <= now)
  const counts = new Map<WorkKind, number>()
  for (const c of recent) counts.set(kindOfTool(c.tool), (counts.get(kindOfTool(c.tool)) ?? 0) + 1)
  const calls = recent.length
  const parts = [...counts].map(([kind, n]) => ({ kind, n, pct: calls ? (n / calls) * 100 : 0 })).sort((a, b) => b.n - a.n || WORK_KINDS.indexOf(a.kind) - WORK_KINDS.indexOf(b.kind))
  return {
    parts,
    calls,
    failed: recent.filter(c => c.isFailed).length,
    sessions: new Set(recent.map(c => c.session)).size,
    agentPct: calls ? Math.round((recent.filter(c => c.isAgent).length / calls) * 100) : 0,
  }
}

// How a session shows on the map and in the list: working, waiting for you, with an urgent item, idle, or gone quiet.
export type Look = 'work' | 'wait' | 'look' | 'idle' | 'off'
export const lookOf = (r: Pick<FleetRow, 'state' | 'need'>): Look => (r.state === 'silent' ? 'off' : r.state === 'waiting' ? 'wait' : r.need !== undefined ? 'look' : r.state === 'active' ? 'work' : 'idle')
export const nameOf = (r: Pick<FleetRow, 'project' | 'label'>) => (r.label ? `${r.project} · ${r.label}` : r.project)

// The flow map's routes: which kinds of tool each session used in the last minutes, how often, how many failed, and when last.
export type Route = { session: string; kind: WorkKind; n: number; failed: number; lastAt: number }
export function routesOf(sessions: ReadonlyMap<string, WebSnapshot>, silent: ReadonlySet<string>, now: number, windowMs = 10 * 60_000): Route[] {
  const routes = new Map<string, Route>()
  for (const c of callsOf(sessions, silent)) {
    if (c.at <= now - windowMs || c.at > now) continue
    const kind = kindOfTool(c.tool)
    const key = `${c.session}\u0000${kind}`
    const r = routes.get(key) ?? { session: c.session, kind, n: 0, failed: 0, lastAt: 0 }
    r.n += 1
    if (c.isFailed) r.failed += 1
    r.lastAt = Math.max(r.lastAt, c.at)
    routes.set(key, r)
  }
  return [...routes.values()].sort((a, b) => a.session.localeCompare(b.session) || WORK_KINDS.indexOf(a.kind) - WORK_KINDS.indexOf(b.kind))
}

// Calls a minute across the sessions for the last `minutes` whole minutes, oldest first, with the failed ones; the last bucket is the minute under way.
// shortcut: a session's trace keeps its last 500 calls, so a very busy session's older minutes come up short; keep counts per minute in the snapshot if that shows.
export function activityOf(sessions: ReadonlyMap<string, WebSnapshot>, silent: ReadonlySet<string>, now: number, minutes = 30): { calls: number[]; failed: number[] } {
  const calls = Array.from({ length: minutes }, () => 0)
  const failed = Array.from({ length: minutes }, () => 0)
  for (const c of callsOf(sessions, silent)) {
    const back = Math.floor((now - c.at) / 60_000)
    if (back < 0 || back >= minutes) continue
    calls[minutes - 1 - back]! += 1
    if (c.isFailed) failed[minutes - 1 - back]! += 1
  }
  return { calls, failed }
}

// How the last full minute compares with the half hour before it.
export type Pace = 'busy' | 'normal' | 'quiet'
export function paceWord(calls: readonly number[]): Pace | undefined {
  const done = calls.slice(0, -1)
  const last = done.at(-1)
  const before = done.slice(0, -1)
  const mean = before.length ? before.reduce((a, b) => a + b, 0) / before.length : 0
  if (last === undefined || mean === 0) return undefined
  return last > mean * 1.5 ? 'busy' : last < mean * 0.5 ? 'quiet' : 'normal'
}

// What the page saw over time, for the spend rate and the waiting line: each sample holds every session's cost then.
export type Sample = { at: number; usd: Record<string, number>; waiting: number }
export function pushSample(list: readonly Sample[], sample: Sample, cap: number): Sample[] {
  return [...list, sample].slice(-cap)
}

const MIN_RATE_SPAN_MS = 20_000
// Dollars a minute over the window: each session's own growth, so one that leaves or joins does not count as spend.
export function rateOf(samples: readonly Sample[], windowMs = 60_000): number | undefined {
  const last = samples.at(-1)
  if (!last) return undefined
  const then = samples.find(s => s.at >= last.at - windowMs) ?? samples[0]!
  const span = last.at - then.at
  if (span < MIN_RATE_SPAN_MS) return undefined
  const grown = Object.entries(last.usd).reduce((sum, [id, usd]) => sum + Math.max(0, usd - (then.usd[id] ?? usd)), 0)
  return (grown / span) * 60_000
}

// The ticker's lines after the headline: the newest open items across the sessions, with when they came.
export type TickerItem = { key: string; at?: number; who?: string; text: string; tone?: 'warn' | 'bad' }
const TICKER_WINDOW_MS = 30 * 60_000
export function tickerOf(rows: readonly FleetRow[], events: ReadonlyMap<string, readonly FeedEvent[]>, now: number, max = 6): TickerItem[] {
  return rows
    .flatMap(r => (events.get(r.id) ?? []).filter(e => e.clearedAt === undefined && now - e.at <= TICKER_WINDOW_MS).map(e => ({ row: r, e })))
    .sort((a, b) => b.e.at - a.e.at)
    .slice(0, max)
    // The item's own text says what happened; its tag only sorts it, and reads twice next to it.
    .map(({ row, e }) => ({ key: `${row.id}:${e.key}`, at: e.at, who: row.label ? `${row.project} · ${row.label}` : row.project, text: e.text, tone: e.isUrgent ? (e.key.startsWith('ask:') ? 'warn' : 'bad') : undefined }))
}
