import type { Card } from '../../types/index'

import { callText } from './format.ts'
import { editedBy, filesOf, isFileWork, workOf, type Bar, type ReplayData, type Result, type Stop, type TestRun } from './replay.ts'

const FILE_CARDS = 5
const FILE_CARDS_WITH_AGENTS = 2
const AGENT_CARDS = 2
const TYPING_MS = 600

export type FileCard = { path: string; edits: number; isRead: boolean; isLive: boolean }
export type AgentCard = { id: string; text: string; calls: number; since?: number; isNew: boolean }
export type Place = { kind: 'home' } | { kind: 'screen' } | { kind: 'file' | 'agent'; row: number }

// A call that never reported back has no length, so nothing says it still runs.
const isOver = (b: Bar, at: number) => b.result !== 'running' && (at >= b.knownAt || b.call.ms === undefined)

// What stands on Claude's desk at one moment: `at` is the recorded time, `position` the play time the stops are in.
export function deskAt(data: ReplayData, stops: Stop[], cards: readonly Card[], at: number, position: number) {
  const seen = stops.filter(s => s.arrive <= position).map(s => s.bar)
  const now = seen.at(-1)
  const next = stops.findLast(s => s.leave <= position)

  const spawned = new Map(cards.flatMap(c => {
    const bar = data.bars.find(b => workOf(b.call) === 'agent' && b.call.id === c.callId)
    return bar ? [[c.id, bar] as const] : []
  }))
  const owners = new Set([...spawned.keys(), ...data.bars.flatMap(b => b.call.agentId ?? [])])
  const crew = [...owners].flatMap((id): (AgentCard & { seenAt: number; lastAt: number })[] => {
    const own = data.bars.filter(b => b.call.agentId === id && b.call.at <= at)
    const start = spawned.get(id)
    const first = start && start.call.at <= at ? start : own[0]
    if (!first) return []
    const last = own.findLast(b => !isOver(b, at)) ?? own.at(-1)
    return [{
      id, calls: own.length, text: last ? callText(last.call) : cards.find(c => c.id === id)?.type ?? '', isNew: first === start, seenAt: first.call.at, lastAt: last?.call.at ?? first.call.at,
      ...(last && !isOver(last, at) ? { since: last.call.at } : {}),
    }]
  })
  const agents = [...crew].sort((a, b) => Number(b.since !== undefined) - Number(a.since !== undefined) || b.lastAt - a.lastAt)
    .slice(0, AGENT_CARDS).sort((a, b) => a.seenAt - b.seenAt)

  const touched = (bar: Bar) => (isFileWork(bar.call) ? filesOf(bar.call) : isOver(bar, at) ? editedBy(bar) : [])
  // A new file takes a free place, or the one of the file left alone longest, so no other card moves.
  const room = owners.size > 0 ? FILE_CARDS_WITH_AGENTS : FILE_CARDS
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

  const shown = stops.findLast(s => s.arrive <= position && !isFileWork(s.bar.call) && workOf(s.bar.call) !== 'agent')
  const screen = shown && {
    call: shown.bar.call, result: isOver(shown.bar, at) ? shown.bar.result : 'running' as Result, for: Math.max(0, at - shown.bar.call.at),
    files: isOver(shown.bar, at) ? editedBy(shown.bar) : [],
    typed: isOver(shown.bar, at) ? 1 : Math.min(1, (position - shown.arrive) / TYPING_MS),
  }
  const gate = data.events.findLast(e => e.kind === 'gate' && e.at <= at)
  const test = testAt(data, at)
  // Calls of the main session a reel passes by without a visit.
  const since = now ? now.knownAt : data.from
  const passed = data.bars.filter(b => !b.call.agentId && b !== now && b.call.at >= since && b.call.at <= at).length
  return {
    files, agents, place, screen, test, isGrumbling: test?.result === 'failed' && next?.bar.test !== undefined && isOver(next.bar, at), gate: gate?.kind === 'gate' ? gate.gate : undefined,
    isShellUnseen: data.bars.some(b => workOf(b.call) === 'shell' && !b.call.agentId && !b.call.files && b.result !== 'denied' && isOver(b, at) && b.call.at <= at),
    fileCount: new Set(data.bars.filter(b => !b.call.agentId && b.call.at <= at).flatMap(touched)).size, agentCount: crew.length, hasAgents: owners.size > 0,
    doing: now && (!isOver(now, at) || at === now.knownAt) ? { tool: now.call.tool, for: Math.min(at, now.knownAt) - now.call.at } : undefined,
    passed, idle: at - since,
  }
}

// The last test run known at `at`.
function testAt(data: ReplayData, at: number): TestRun | undefined {
  const run = data.bars.findLast(b => b.test && b.call.at <= at)
  if (run && !isOver(run, at)) return { result: 'running' }
  const check = data.events.findLast(e => e.kind === 'check' && e.check.kind === 'test' && e.at <= at)
  if (check?.kind === 'check' && !(run && run.call.at > check.check.at)) return { result: check.result, ran: check.check.ran }
  const isStale = run?.test?.result === 'ok' && data.bars.some(b => b.call.at > run.call.at && b.knownAt <= at && editedBy(b).length > 0)
  return isStale ? { ...run.test, result: 'stale' } : run?.test
}
