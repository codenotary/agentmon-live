import type { AgentStatus } from 'claude-code'

import type { Active, Card, FeedbackDraft, Insights, Leak, Learned, TurnTime, View } from '../types'
import type { BaseDrift } from './git'
import { LANGUAGES } from './i18n'

export const EMPTY_INSIGHTS: Insights = {
  session: {},
  sessionWall: 0,
  turns: 0,
  durations: {},
  slow: [],
  big: [],
  reads: {},
  edits: {},
  fails: {},
  asked: {},
  ctx: [],
  cacheRead: 0,
  cacheTotal: 0,
  tokens: { mainIn: 0, mainOut: 0, mainCached: 0, agentsIn: 0, agentsOut: 0 },
  usd: 0,
  turnSwitches: 0,
  turnAreas: {},
  modelSwitches: 0,
  sizes: {},
  limits: {},
  errs: {},
  turnCalls: 0,
}

// State an older version stored lacks fields this one reads; fill them in.
export function shapeInsights(v: Partial<Insights> | undefined): Insights {
  return { ...EMPTY_INSIGHTS, ...(v ?? {}), tokens: { ...EMPTY_INSIGHTS.tokens, ...(v?.tokens ?? {}) } }
}

export const PANE = 'agentmon-live'
export const VIEWS: View[] = ['git', 'shell', 'mcp']
// Finished agent cards kept; running and waiting ones are never dropped.
const MAX_FINISHED = 60
const MAX_CALLS_PER_VIEW = 60

// Set from the options at session start and at each prompt.
export const cfg = { webOn: false, t: LANGUAGES.en!, lang: 'en', build: '', advisorModel: 'claude-fable-5-1', advisorMode: 'all', advisorBudget: 30, learning: true, debugLog: true, hidden: [] as string[], refreshMs: 0, isClassic: false, baseMinutes: 5, isFetching: false, sizeLimit: undefined as unknown, sizeExclude: undefined as unknown, sizeExceptions: [] as string[], version: '', claudeCode: '', feedbackUrl: '', feedbackDraft: undefined as FeedbackDraft | undefined, feedback: true, feedbackIdentity: '', feedbackInstall: '', isFeedbackNamed: false, isStarShown: false, isAskShown: false, release: undefined as { version: string; notes: string } | undefined, base: undefined as BaseDrift | undefined, leaks: [] as Leak[], web: true, webPort: 47311, webOpenOnStart: false, webUrl: undefined as string | undefined, isWebLocked: true, webSecret: undefined as string | undefined, webMark: undefined as string | undefined, notifyUrl: '', costAlert: 0, cacheAlert: false }

// Each module declares the atoms it reads or writes itself, as the engine's scan needs; they share these first values.
export const INIT = {
  main: { model: '', effort: '' },
  tools: {},
  agents: [],
  log: [],
  advisor: { isOn: true, calls: 0, notes: [], epoch: 0, state: 'idle' as const },
  stats: { errors: {}, compactions: 0, streak: 0 },
  calls: [],
  testReview: { files: [], dropped: [], isGreen: false },
  trace: [],
  steps: [],
  turns: [],
  view: 'git' as View,
  active: [],
  checks: [],
  files: { read: [], edited: [], editedAt: 0 },
  lastCall: null,
  layout: { isHistoryOpen: true, isDetailed: false },
  tasks: [],
  skills: [],
  flow: [],
  insights: EMPTY_INSIGHTS,
  learned: { current: '', sessions: [], mem: [], bench: [] } as Learned,
}

// The main turn's clock as it stands, set by register: the pane reads it live instead of each call writing it to an atom.
export const liveTurn: { read?: () => TurnTime | undefined } = {}

// The `/agentmon advisor` toggle and the advisorMode option both have to allow Fable.
export function listening(isOn: boolean): boolean {
  return isOn && cfg.advisorMode !== 'off'
}

export function isLive(a: Pick<Card, 'status'>): boolean {
  return a.status === 'running' || a.status === 'waiting'
}

// A section of the pane below Running now: `isUrgent` when something there needs the person, `at` its last activity.
export type Ranked = { key: string; isUrgent: boolean; at: number }

// Urgent sections move to the top. Calm keeps the rest in their usual order, so the pane does not jump as work moves;
// classic puts those active in the last two minutes next, newest first. Ties keep the usual order.
export const RECENT_MS = 120_000
export function rank<T extends Ranked>(sections: T[], now: number, isClassic = false): T[] {
  const tier = (s: Ranked) => (s.isUrgent ? 0 : isClassic && now - s.at < RECENT_MS ? 1 : 2)
  return sections
    .map((s, i) => ({ s, i }))
    .sort((a, b) => tier(a.s) - tier(b.s) || (tier(a.s) === 1 ? b.s.at - a.s.at : 0) || a.i - b.i)
    .map(x => x.s)
}

// One card per agent: a second copy got every update the first got, and the page drew it twice. The first place holds, the last copy wins.
export function trimAgents(list: Card[]): Card[] {
  const one = [...new Map(list.map(a => [a.id, a])).values()]
  const drop = new Set(one.filter(a => !isLive(a)).slice(0, -MAX_FINISHED))
  return one.filter(a => !drop.has(a))
}

export function trimCalls<T extends { view: View }>(list: T[]): T[] {
  const drop = new Set(VIEWS.flatMap(v => list.filter(c => c.view === v).slice(0, -MAX_CALLS_PER_VIEW)))
  return list.filter(c => !drop.has(c))
}

// The engine's own word on an agent beats the card's: a resumed or killed agent says so here first.
export function liveStatus(status: AgentStatus): Card['status'] {
  if (status === 'pending' || status === 'running') return 'running'
  if (status === 'waiting' || status === 'idle') return 'waiting'
  if (status === 'completed') return 'done'
  return status === 'failed' ? 'error' : 'cancelled'
}

// The engine's word on each agent: a card it no longer lists finished while no module listened.
// Background shells the engine no longer lists have ended.
// shortcut: checked at each Stop only, so a shell that ends mid-turn reads running until the turn ends; hear the task's notification if that misleads.
export const stillRunning = (list: readonly Active[], tasks: readonly { id: string }[]): Active[] => list.filter(a => a.taskId === undefined || tasks.some(t => t.id === a.taskId))

export function reconcile(list: Card[], live: { id: string; status: AgentStatus }[] | undefined): Card[] {
  if (live === undefined) return list
  const statusOf = new Map(live.map(a => [a.id, liveStatus(a.status)]))
  return list.map(a => (isLive(a) ? { ...a, status: statusOf.get(a.id) ?? 'cancelled' } : a))
}
