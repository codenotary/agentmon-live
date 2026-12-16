import type { Card, TraceCall } from '../../types/index'

import { callText } from './format.ts'
import { clockMap, editedBy, filesOf, isBrowser, isEdit, isFileWork, serverOf, textOf, workOf, type Bar, type ReplayData, type Result, type Stop, type TestRun } from './replay.ts'

const FILE_CARDS = 5
const FILE_CARDS_WITH_AGENTS = 2
const AGENT_CARDS = 5
const TYPING_MS = 600
// How long a subagent's way out and back and a push are on show, in play time.
const FLIGHT_MS = 1100

export type FileCard = { path: string; edits: number; isRead: boolean; isLive: boolean }
// `end`: how its work ended, once it has. `isLeft`: the turn is over and it still works.
export type AgentCard = { id: string; text: string; calls: number; since?: number; isNew: boolean; end?: Result; isLeft: boolean }
export type Place = { kind: 'home' } | { kind: 'screen' } | { kind: 'file' | 'agent'; row: number }

const ENDS: Partial<Record<Card['status'], Result>> = { done: 'ok', error: 'failed', cancelled: 'unknown' }

// A call that never reported back has no length, so nothing says it still runs.
const isOver = (b: Bar, at: number) => b.result !== 'running' && (at >= b.knownAt || b.call.ms === undefined)

// What stands on Claude's desk at one moment: `at` is the recorded time, `position` the play time the stops are in.
export function deskAt(data: ReplayData, stops: Stop[], cards: readonly Card[], at: number, position: number, positionOf = (value: number) => clockMap(value, data.source, data.clock)) {
  const isFlying = (since: number) => since <= at && position - positionOf(since) < FLIGHT_MS
  const seen = stops.filter(s => s.arrive <= position).map(s => s.bar)
  const now = seen.at(-1)
  const next = stops.findLast(s => s.leave <= position)

  const spawned = new Map(cards.flatMap(c => {
    const bar = data.bars.find(b => workOf(b.call) === 'agent' && b.call.id === c.callId)
    return bar ? [[c.id, bar] as const] : []
  }))
  const owners = new Set([...spawned.keys(), ...data.returns.keys(), ...data.bars.flatMap(b => b.call.agentId ?? [])])
  const crew = [...owners].flatMap((id): (AgentCard & { seenAt: number; lastAt: number })[] => {
    const own = data.bars.filter(b => b.call.agentId === id && b.call.at <= at)
    const start = spawned.get(id)
    const card = cards.find(c => c.id === id)
    const back = data.returns.get(id)
    const seenAt = Math.min(start?.call.at ?? (back === undefined ? Infinity : Math.max(data.from, card!.startedAt)), own[0]?.call.at ?? Infinity)
    if (seenAt > at) return []
    const work = own.filter(b => b.call.tool !== 'SubagentHandback')
    const last = work.findLast(b => !isOver(b, at)) ?? work.at(-1)
    const end = back !== undefined && back <= at ? ENDS[card!.status] : undefined
    const isLeft = at >= data.to && card !== undefined && card.startedAt <= data.to && (card.endedAt === undefined ? card.status === 'running' : card.endedAt > data.to)
    return [{
      id, calls: work.length, text: last ? callText(last.call) : card?.type ?? '', isNew: seenAt === start?.call.at && isFlying(seenAt), isLeft, seenAt, lastAt: last?.call.at ?? seenAt,
      ...(end ? { end } : last && !isOver(last, at) ? { since: last.call.at } : {}),
    }]
  })
  // One that still works keeps its card before one that ended.
  const rank = (a: AgentCard) => (a.since !== undefined ? 2 : a.end === undefined ? 1 : 0)
  const agents = [...crew].sort((a, b) => rank(b) - rank(a) || b.lastAt - a.lastAt)
    .slice(0, AGENT_CARDS).sort((a, b) => a.seenAt - b.seenAt || crew.indexOf(a) - crew.indexOf(b))

  const back = crew.flatMap(a => (a.end && isFlying(data.returns.get(a.id)!) ? [{ id: a.id, end: a.end, row: agents.findIndex(b => b.id === a.id) }] : []))

  const touched = (bar: Bar) => (isFileWork(bar.call) ? filesOf(bar.call) : isOver(bar, at) ? editedBy(bar) : [])
  // A new file takes a free place, or the one of the file left alone longest, so no other card moves.
  const room = crew.length > 0 ? FILE_CARDS_WITH_AGENTS : FILE_CARDS
  const places: string[] = []
  const usedAt = new Map<string, number>()
  seen.forEach((bar, i) => {
    const paths = touched(bar)
    for (const path of paths) usedAt.set(path, i)
    for (const path of paths.filter(p => !places.includes(p))) {
      if (places.length < room) places.push(path)
      else {
        const oldest = places.reduce((a, b) => (usedAt.get(a)! <= usedAt.get(b)! ? a : b))
        // One command's files never push each other out: the first ones it wrote stay.
        if (usedAt.get(oldest) === i) break
        places[places.indexOf(oldest)] = path
      }
    }
  })
  const files = places.map((path): FileCard => {
    const done = data.bars.filter(b => !b.call.agentId && b.knownAt <= at)
    return {
      path, edits: done.filter(b => editedBy(b).includes(path)).length, isRead: done.some(b => workOf(b.call) === 'read' && b.result === 'ok' && filesOf(b.call).includes(path)),
      isLive: now !== undefined && touched(now).includes(path) && isFileWork(now.call) !== isOver(now, at),
    }
  })

  const isDone = now !== undefined && now === stops.at(-1)?.bar && isOver(now, at) && at > now.knownAt
  const place = ((): Place => {
    if (!next || isDone) return { kind: 'home' }
    const { call } = next.bar
    if (isFileWork(call)) {
      const row = places.indexOf(filesOf(call)[0]!)
      return { kind: 'file', row: row < 0 ? Math.min(places.length, room - 1) : row }
    }
    if (workOf(call) !== 'agent') return { kind: 'screen' }
    const row = agents.findIndex(a => spawned.get(a.id)?.call.id === call.id)
    return { kind: 'agent', row: row < 0 ? Math.min(agents.length, AGENT_CARDS - 1) : row }
  })()

  const latest = stops.findLast(s => s.arrive <= position && !isFileWork(s.bar.call) && workOf(s.bar.call) !== 'agent')
  const isClosed = latest?.bar.result === 'ok' && serverOf(latest.bar.call.tool)?.tool === 'browser_close' && isOver(latest.bar, at) && !isFlying(latest.bar.knownAt)
  const shown = isClosed ? undefined : latest
  const screen = shown && {
    call: shown.bar.call, result: isOver(shown.bar, at) ? shown.bar.result : 'running' as Result, for: Math.max(0, at - shown.bar.call.at),
    files: isOver(shown.bar, at) ? editedBy(shown.bar) : [],
    typed: isOver(shown.bar, at) ? 1 : Math.min(1, (position - shown.arrive) / TYPING_MS),
    server: serverAt(data, shown.bar.call),
    // The mod puts the server before the tool; the header names it already.
    text: shown.bar.call.tool.startsWith('mcp__') ? shown.bar.call.what.replace(`${shown.bar.call.tool.split('__')[1]} `, '') : textOf(shown.bar.call),
  }
  const gate = data.events.findLast(e => e.kind === 'gate' && e.at <= at)
  const test = testAt(data, at)
  // Calls of the main session a reel passes by without a visit.
  const since = now ? now.knownAt : data.from
  const passed = data.bars.filter(b => !b.call.agentId && b !== now && b.call.at >= since && b.call.at <= at).length
  return {
    files, agents, place, screen, test, back, git: gitAt(data, at, isFlying), agentRows: Math.min(AGENT_CARDS, owners.size),
    isPlugged: place.kind === 'screen' && now === next?.bar && screen?.server !== undefined, isGrumbling: test?.result === 'failed' && next?.bar.test !== undefined && isOver(next.bar, at), gate: gate?.kind === 'gate' ? gate.gate : undefined,
    isShellUnseen: data.bars.some(b => workOf(b.call) === 'shell' && !b.call.agentId && !b.call.files && b.result !== 'denied' && isOver(b, at) && b.call.at <= at),
    fileCount: new Set(data.bars.filter(b => !b.call.agentId && b.call.at <= at).flatMap(touched)).size, agentCount: crew.length,
    doing: now && (!isOver(now, at) || at === now.knownAt) ? { tool: serverOf(now.call.tool)?.tool ?? now.call.tool, for: Math.min(at, now.knownAt) - now.call.at } : undefined,
    passed, idle: at - since,
  }
}

// The MCP server a call went to. A browser shows the last address it was sent to.
function serverAt(data: ReplayData, call: TraceCall): { name: string; tool: string; url?: string } | undefined {
  const server = serverOf(call.tool)
  if (!server || !isBrowser(call.tool)) return server
  const address = (c: TraceCall) => /https?:\/\/\S+/.exec(c.what)?.[0]
  const last = data.bars.findLast(b => b.call.at <= call.at && isBrowser(b.call.tool) && address(b.call))
  return { ...server, url: last ? address(last.call)! : '' }
}

// `pile`: commits no push has taken yet; `lot`: the ones the last push took; `pushed`: all that went out in this turn.
function gitAt(data: ReplayData, at: number, isFlying: (since: number) => boolean) {
  const done = data.bars.filter(b => b.call.git && b.result === 'ok' && b.knownAt <= at).sort((a, b) => a.knownAt - b.knownAt)
  const steps = done.flatMap(b => b.call.git!)
  if (steps.length === 0) return undefined
  const lots = [0]
  for (const step of steps) {
    if (step === 'commit') lots[lots.length - 1]! += 1
    if (step === 'push') lots.push(0)
  }
  const gone = lots.slice(0, -1)
  return { pile: lots.at(-1)!, pushes: gone.length, pushed: gone.reduce((a, b) => a + b, 0), lot: gone.at(-1) ?? 0, hasPr: steps.includes('pr'), isLeaving: isFlying(done.findLast(b => b.call.git!.includes('push'))?.knownAt ?? Infinity) }
}

// The last test run known at `at`.
function testAt(data: ReplayData, at: number): TestRun | undefined {
  const run = data.bars.findLast(b => b.test && b.call.at <= at)
  if (run && !isOver(run, at)) return { result: 'running' }
  const check = data.events.findLast(e => e.kind === 'check' && e.check.kind === 'test' && e.at <= at)
  if (check?.kind === 'check' && !(run && run.call.at > check.check.at)) return { result: check.result, ran: check.check.ran }
  const isStale = run?.test?.result === 'ok' && data.bars.some(b => b.call.at > run.call.at && b.knownAt <= at && isEdit(b))
  return isStale ? { ...run.test, result: 'stale' } : run?.test
}
