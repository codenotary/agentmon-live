import { memo, useEffect, useMemo, useRef, useState } from 'react'

import type { WebSnapshot } from '../../../types/index'
import { dur, tailOf, usdText } from '../format.ts'
import { contactsOf, type Contact, type Fleet, type FleetRow } from '../fleet.ts'
import { fill } from '../kpi.ts'
import type { Page } from '../labels.ts'

// One turn of the sweep.
const SWEEP_MS = 6000
// How long an echo, a ping and a contact's flare last after the sweep passed.
const ECHO_MS = 2600
const PING_MS = 1500
const FLARE_MS = 3200
// The tour rests on each session that needs you this long, after a pause on the whole screen.
const WHOLE_MS = 8000
const STOP_MS = 6500
// Echoes one pass brings at most for a session, so a burst of calls stays readable.
const MAX_ECHOES = 28
const MAX_DPR = 2
// Of the stage's half width: where the rim is.
const RIM = 0.9
// The screen is an instrument: it keeps its own colours in light and dark.
const C = { bg: '#06120f', grid: 'rgba(93,202,165,.15)', glow: '#5dcaa5', warn: '#ef9f27', bad: '#ef4444', agent: '#afa9ec', ink: '#d9efe6', dim: '#6f9c8c' }

type Echo = { x: number; y: number; at: number; isFailed: boolean }
type Ping = { id: string; at: number; colour: string }
type Stop = { row: FleetRow; kind: 'waits' | 'look' | 'hover'; n: number; of: number }

const TAU = Math.PI * 2
// The angle the sweep moves through from `from` to `to`, both in [0, 2π).
const ahead = (a: number, b: number) => (((a - b) % TAU) + TAU) % TAU
const isStillWanted = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
const colourOf = (row: FleetRow | undefined) => (!row || row.state === 'silent' || row.state === 'idle' ? C.dim : row.state === 'waiting' ? C.warn : row.urgent > 0 ? C.bad : C.glow)
const agentsOf = (s: WebSnapshot | undefined) => (s?.v === 1 ? s.agents.filter(a => a.status === 'running' || a.status === 'waiting') : [])

function Callout({ stop, p, words }: { stop: Stop; p: Page; words: Record<string, string> }) {
  const { row } = stop
  const head = stop.kind === 'waits' ? p.allStopWaits : stop.kind === 'look' ? p.allStopLook : words[row.state]
  const what = stop.kind === 'look' ? row.need : row.doing
  const meta = [row.model, row.usd > 0 ? usdText(row.usd) : '', row.ctxPct === undefined ? '' : `${p.context} ${Math.round(row.ctxPct)}%`].filter(Boolean).join(' · ')
  return (
    <div key={`${stop.kind}:${row.id}`} className="sonar-callout" data-kind={stop.kind === 'hover' ? row.state : stop.kind} data-testid="fleet-callout" role="status">
      <span className="sonar-callout-head">{head}</span>
      <b className="block truncate font-mono text-[15px]">{row.name}</b>
      {what ? <span className="line-clamp-2 text-[13px] opacity-80">{what}</span> : null}
      <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
        {row.waitMs !== undefined ? <span className="sonar-chip warn">{fill(p.allLongest, { t: dur(row.waitMs) })}</span> : null}
        {stop.kind !== 'hover' && stop.of > 1 ? <span className="sonar-chip">{fill(p.allStopOf, { n: stop.n, of: stop.of })}</span> : null}
        {meta ? <span className="opacity-70">{meta}</span> : null}
      </span>
    </div>
  )
}

// The left half of All sessions: you at the centre, each session a contact that comes closer the more it needs you, lit by a sweep. Echoes are its tool calls, violet points its subagents, rings mean it waits for you.
export const FleetSonar = memo(function FleetSonar({ fleet, sessions, p, words, isStill, onOpen }: { fleet: Fleet; sessions: ReadonlyMap<string, WebSnapshot>; p: Page; words: Record<string, string>; isStill: boolean; onOpen: (id: string) => void }) {
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  // Placement moves only with what decides it, not with each new cost.
  const placeKey = fleet.rows.map(r => `${r.id}:${r.state}:${r.urgent > 0}:${Math.round((r.waitMs ?? 0) / 30_000)}`).sort().join(' ')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const contacts = useMemo(() => new Map(contactsOf(fleet.rows).map(c => [c.id, c])), [placeKey])
  const rows = useMemo(() => new Map(fleet.rows.map(r => [r.id, r])), [fleet.rows])
  const [hovered, setHovered] = useState<string | null>(null)
  const still = isStill || isStillWanted()

  // The tour, by session id: a change in the order of the rows does not restart it.
  const stops = fleet.stops.filter(x => contacts.has(x.row.id))
  const [tour, setTour] = useState<{ id: string | null; until: number }>({ id: null, until: 0 })
  useEffect(() => {
    if (still || hovered) return
    const ids = stops.map(x => x.row.id)
    const wait = Math.max(0, tour.until - Date.now())
    const timer = setTimeout(() => {
      const at = tour.id === null ? -1 : ids.indexOf(tour.id)
      const next = at + 1 < ids.length ? ids[at + 1]! : null
      setTour({ id: next, until: Date.now() + (next === null ? WHOLE_MS : STOP_MS) })
    }, wait)
    return () => clearTimeout(timer)
  }, [tour, hovered, still, stops.map(x => x.row.id).join(' ')])
  const stopIndex = tour.id === null ? -1 : stops.findIndex(x => x.row.id === tour.id)
  const hoverRow = hovered ? rows.get(hovered) : undefined
  // Still, the screen names the first session that needs you and stays there.
  const index = still && stops.length ? 0 : stopIndex
  const shown: Stop | undefined = hoverRow ? { row: hoverRow, kind: 'hover', n: 0, of: 0 } : index >= 0 ? { ...stops[index]!, n: index + 1, of: stops.length } : undefined
  const focusId = shown?.row.id

  // What the drawing loop reads: kept in a ref, so a new snapshot never restarts it.
  const live = useRef({ rows, contacts, sessions, focusId, still })
  live.current = { rows, contacts, sessions, focusId, still }
  const drawNow = useRef<(now: number) => void>(undefined)
  // Calls since the sweep last passed each session, and which ones the page has seen.
  const pending = useRef(new Map<string, { agent?: string; isFailed: boolean }[]>())
  const seen = useRef(new Map<string, Set<string>>())
  useEffect(() => {
    for (const [id, s] of sessions) {
      if (s.v !== 1 || !s.trace) continue
      const known = seen.current.get(id)
      // A session seen for the first time brings no echoes, or a reload would play its whole history.
      if (!known) {
        seen.current.set(id, new Set(s.trace.map(c => c.id)))
        continue
      }
      const list = pending.current.get(id) ?? []
      for (const c of s.trace) {
        if (known.has(c.id)) continue
        known.add(c.id)
        list.push({ agent: c.agentId, isFailed: Boolean(c.isFailed) })
      }
      pending.current.set(id, list.slice(-MAX_ECHOES))
      // The trace keeps the last 500 calls; what fell out of it cannot come back.
      if (known.size > 2000) seen.current.set(id, new Set(s.trace.map(c => c.id)))
    }
    for (const id of [...seen.current.keys()]) if (!sessions.has(id)) {
      seen.current.delete(id)
      pending.current.delete(id)
    }
  }, [sessions])

  useEffect(() => {
    const el = canvas.current
    const box = stage.current
    if (!el || !box) return
    const found = el.getContext('2d')
    if (!found) return
    const ctx: CanvasRenderingContext2D = found
    let w = 0
    let h = 0
    const resize = () => {
      const dpr = Math.min(MAX_DPR, devicePixelRatio || 1)
      w = box.clientWidth
      h = box.clientHeight
      el.width = Math.round(w * dpr)
      el.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      draw(performance.now())
    }
    const echoes: Echo[] = []
    const pings: Ping[] = []
    const flares = new Map<string, number>()
    const start = performance.now()
    let prev = 0
    let frame = 0
    let isOnScreen = true

    function draw(now: number) {
      const { rows: rs, contacts: cs, sessions: ss, focusId: focus, still: isFrozen } = live.current
      const cx = w / 2
      const cy = h / 2
      const R = (Math.min(w, h) / 2) * RIM
      const sweep = isFrozen ? -Math.PI / 2 : ((((now - start) / SWEEP_MS) * TAU) - Math.PI / 2 + TAU) % TAU
      const spot = (c: Contact) => ({ x: cx + Math.cos(c.angle) * c.r * R, y: cy + Math.sin(c.angle) * c.r * R })
      ctx.clearRect(0, 0, w, h)

      // The scale: four rings and twelve bearings.
      ctx.strokeStyle = C.grid
      ctx.lineWidth = 1
      for (const k of [0.25, 0.5, 0.75, 1]) {
        ctx.beginPath()
        ctx.arc(cx, cy, R * k, 0, TAU)
        ctx.stroke()
      }
      for (let i = 0; i < 12; i += 1) {
        const a = (i / 12) * TAU
        ctx.beginPath()
        ctx.moveTo(cx + Math.cos(a) * R * 0.1, cy + Math.sin(a) * R * 0.1)
        ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R)
        ctx.stroke()
      }

      // The sweep and the glow it leaves behind.
      if (!isFrozen) {
        for (let i = 0; i < 28; i += 1) {
          const a = sweep - i * 0.045
          ctx.globalAlpha = 0.2 * (1 - i / 28)
          ctx.fillStyle = C.glow
          ctx.beginPath()
          ctx.moveTo(cx, cy)
          ctx.arc(cx, cy, R, a - 0.046, a)
          ctx.closePath()
          ctx.fill()
        }
        ctx.globalAlpha = 1
        ctx.strokeStyle = C.glow
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(cx, cy)
        ctx.lineTo(cx + Math.cos(sweep) * R, cy + Math.sin(sweep) * R)
        ctx.stroke()
      }

      // Where the sweep passed a contact this frame: it flares, sends out what it did since, and pings if it needs you.
      const t = now / 1000
      for (const [id, c] of cs) {
        const row = rs.get(id)
        const at = spot(c)
        const isPassed = !isFrozen && ahead(c.angle, prev) <= ahead(sweep, prev) && prev !== sweep
        if (isPassed) {
          flares.set(id, now)
          if (row && (row.state === 'waiting' || (row.urgent > 0 && row.state !== 'silent'))) pings.push({ id, at: now, colour: colourOf(row) })
          const agents = agentsOf(ss.get(id))
          for (const call of pending.current.get(id) ?? []) {
            const index = call.agent ? agents.findIndex(a => a.id === call.agent) : -1
            const from = index >= 0 ? { x: at.x + Math.cos(t * 0.6 + index * 2.1) * 24, y: at.y + Math.sin(t * 0.6 + index * 2.1) * 24 } : at
            const a = Math.random() * TAU
            const d = 8 + Math.random() * 26
            echoes.push({ x: from.x + Math.cos(a) * d, y: from.y + Math.sin(a) * d, at: now, isFailed: call.isFailed })
          }
          pending.current.set(id, [])
        }
      }
      prev = sweep

      // A dashed line from each session that waits for you, flowing in.
      for (const [id, c] of cs) {
        const row = rs.get(id)
        if (row?.state !== 'waiting') continue
        const at = spot(c)
        ctx.strokeStyle = C.warn
        ctx.globalAlpha = 0.55
        ctx.setLineDash([4, 6])
        ctx.lineDashOffset = isFrozen ? 0 : -t * 22
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.moveTo(at.x, at.y)
        ctx.lineTo(cx, cy)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.globalAlpha = 1
      }

      for (let i = echoes.length - 1; i >= 0; i -= 1) {
        const e = echoes[i]!
        const age = (now - e.at) / ECHO_MS
        if (age >= 1) {
          echoes.splice(i, 1)
          continue
        }
        ctx.globalAlpha = (1 - age) * 0.9
        ctx.fillStyle = e.isFailed ? C.bad : C.glow
        const size = e.isFailed ? 4 : 3
        ctx.fillRect(e.x - size / 2, e.y - size / 2, size, size)
      }
      for (let i = pings.length - 1; i >= 0; i -= 1) {
        const ping = pings[i]!
        const c = cs.get(ping.id)
        const age = (now - ping.at) / PING_MS
        if (age >= 1 || !c) {
          pings.splice(i, 1)
          continue
        }
        const at = spot(c)
        ctx.strokeStyle = ping.colour
        ctx.globalAlpha = 1 - age
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.arc(at.x, at.y, 8 + age * 52, 0, TAU)
        ctx.stroke()
      }
      ctx.globalAlpha = 1

      for (const [id, c] of cs) {
        const row = rs.get(id)
        const at = spot(c)
        const flare = isFrozen ? 0.6 : Math.max(0, 1 - (now - (flares.get(id) ?? -1e9)) / FLARE_MS)
        const lit = 0.3 + 0.7 * flare
        // Subagents circle their session.
        const agents = agentsOf(ss.get(id))
        agents.forEach((a, i) => {
          const angle = (isFrozen ? 0 : t * 0.6) + i * 2.1
          ctx.globalAlpha = 0.45 + 0.55 * lit
          ctx.fillStyle = a.status === 'waiting' ? C.warn : C.agent
          ctx.beginPath()
          ctx.arc(at.x + Math.cos(angle) * 24, at.y + Math.sin(angle) * 24, 2.6, 0, TAU)
          ctx.fill()
        })
        const colour = colourOf(row)
        ctx.globalAlpha = 0.25 * flare
        ctx.fillStyle = colour
        ctx.beginPath()
        ctx.arc(at.x, at.y, 16, 0, TAU)
        ctx.fill()
        ctx.globalAlpha = row?.state === 'silent' ? 0.35 : 0.45 + 0.55 * lit
        ctx.beginPath()
        ctx.arc(at.x, at.y, 5 + 2.5 * flare, 0, TAU)
        ctx.fill()
        ctx.globalAlpha = 1
        // The session the card is about gets a reticle.
        if (id === focus) {
          const s = 15
          const k = 6
          ctx.strokeStyle = C.ink
          ctx.lineWidth = 1.5
          for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
            ctx.beginPath()
            ctx.moveTo(at.x + dx * s, at.y + dy * (s - k))
            ctx.lineTo(at.x + dx * s, at.y + dy * s)
            ctx.lineTo(at.x + dx * (s - k), at.y + dy * s)
            ctx.stroke()
          }
        }
      }

      // You, at the centre.
      ctx.fillStyle = C.bg
      ctx.strokeStyle = C.glow
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.arc(cx, cy, Math.max(14, R * 0.08), 0, TAU)
      ctx.fill()
      ctx.stroke()
    }

    const loop = (now: number) => {
      draw(now)
      frame = isOnScreen && !live.current.still ? requestAnimationFrame(loop) : 0
    }
    const sizes = new ResizeObserver(resize)
    sizes.observe(box)
    // Off screen, as on a phone scrolled down, it draws nothing.
    const sight = new IntersectionObserver(([entry]) => {
      isOnScreen = Boolean(entry?.isIntersecting)
      if (isOnScreen && !frame && !live.current.still) frame = requestAnimationFrame(loop)
    })
    sight.observe(box)
    drawNow.current = draw
    resize()
    if (!live.current.still) frame = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(frame)
      sizes.disconnect()
      sight.disconnect()
      drawNow.current = undefined
    }
  }, [still])

  // Still, the screen redraws when what it shows changes.
  useEffect(() => {
    if (still) drawNow.current?.(performance.now())
  }, [still, rows, contacts, focusId])

  return (
    <div className="sonar" data-testid="fleet-map">
      <div ref={stage} className="sonar-stage" role="group" aria-label={p.allMap}>
        <canvas ref={canvas} className="absolute inset-0 size-full" aria-hidden />
        <span className="sonar-ring-name" style={{ top: `${50 - RIM * 50 * 0.5}%` }} aria-hidden>{p.allNear}</span>
        <span className="sonar-ring-name" style={{ top: `${50 - RIM * 50}%` }} aria-hidden>{p.allFar}</span>
        <span className="sonar-you" aria-hidden>{p.you}</span>
        {fleet.rows.map(r => {
          const c = contacts.get(r.id)
          if (!c) return null
          const x = 50 + Math.cos(c.angle) * c.r * RIM * 50
          const y = 50 + Math.sin(c.angle) * c.r * RIM * 50
          const isLeft = x > 66
          return (
            <button
              key={r.id}
              type="button"
              className="sonar-contact"
              data-state={r.state}
              data-urgent={r.urgent > 0 || undefined}
              data-side={isLeft ? 'left' : 'right'}
              data-testid="fleet-node"
              style={{ left: `${x}%`, top: `${y}%` }}
              aria-label={`${r.name}, ${words[r.state]}${r.doing ? `, ${r.doing}` : ''}`}
              onClick={() => onOpen(r.id)}
              onPointerEnter={() => setHovered(r.id)}
              onPointerLeave={() => setHovered(null)}
              onFocus={() => setHovered(r.id)}
              onBlur={() => setHovered(null)}
            >
              <span className="sonar-label">
                <b>{tailOf(r.project, 22)}</b>
                <span>{r.state === 'waiting' && r.waitMs !== undefined ? fill(p.allLongest, { t: dur(r.waitMs) }) : tailOf(r.label || words[r.state] || '', 24)}</span>
              </span>
            </button>
          )
        })}
      </div>
      <div className="sonar-caption">{shown ? <Callout stop={shown} p={p} words={words} /> : <p className="sonar-legend">{p.allLegend}</p>}</div>
    </div>
  )
})
