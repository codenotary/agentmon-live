import { memo, useEffect, useMemo, useRef } from 'react'

import { contactsOf, hashOf, lookOf, WORK_KINDS, type Fleet, type Look, type Route, type WorkKind } from '../fleet.ts'
import { fill } from '../kpi.ts'
import type { Page } from '../labels.ts'

// The flow map: the kinds of tool on a ring at the edge, the sessions inside, and from each session a route to every kind it used in the last ten minutes, with calls running along it as glowing points.
const SIZE = 520
const MID = SIZE / 2
// Where each kind of tool sits, clockwise from the top, beyond the reach of a session's ring (INNER plus its halo).
const TOOL_R = 230
const TOOL_AT = Object.fromEntries(WORK_KINDS.map((k, i) => {
  const a = (i / WORK_KINDS.length) * Math.PI * 2
  return [k, [MID + Math.sin(a) * TOOL_R, MID - Math.cos(a) * TOOL_R]]
})) as Record<WorkKind, [number, number]>
// A call older than this leaves its route drawn but sends nothing along it.
const FRESH_MS = 3 * 60_000
const MAX_POINTS = 9

// Height lines in the background, like a map's, the same on every draw.
const TERRAIN = Array.from({ length: 18 }, (_, k) => {
  let d = ''
  for (let j = 0; j <= 96; j += 1) {
    const a = (j / 96) * Math.PI * 2
    const r = 40 + k * 10 + 12 * Math.sin(a * 3 + k * 0.07) + 6 * Math.cos(a * 8) + 3 * Math.sin(a * 13)
    d += `${j ? 'L' : 'M'}${(MID + Math.cos(a) * r * 0.85).toFixed(1)} ${(MID + Math.sin(a) * r).toFixed(1)}`
  }
  return d
})

type Props = {
  fleet: Fleet
  routes: readonly Route[]
  p: Page
  kindText: Record<WorkKind, string>
  lookText: Record<Look, string>
  picked?: string
  isStill: boolean
  onPick: (id: string) => void
  onOpen: (id: string) => void
}

export const FleetFlow = memo(function FleetFlow({ fleet, routes, p, kindText, lookText, picked, isStill, onPick, onOpen }: Props) {
  const svg = useRef<SVGSVGElement>(null)
  const rows = useMemo(() => fleet.rows.filter(r => !r.isOld), [fleet.rows])
  // Each session keeps its place: its bearing from its id, nearer the middle the more it needs you.
  // shortcut: past a dozen sessions the rings crowd and their names overlap; group them by project if people run that many.
  const at = useMemo(() => spread(contactsOf(rows).map(c => ({ id: c.id, x: MID + Math.sin(c.angle) * (52 + c.r * 128), y: MID - Math.cos(c.angle) * (52 + c.r * 128) }))), [rows])
  const byId = useMemo(() => new Map(rows.map(r => [r.id, r])), [rows])
  const shared = useMemo(() => {
    const seen = new Map<string, number>()
    for (const r of rows) seen.set(r.project, (seen.get(r.project) ?? 0) + 1)
    return seen
  }, [rows])
  const used = new Set(routes.map(r => r.kind))
  const now = Date.now()
  const agents = rows.reduce((n, r) => n + r.agents, 0)

  // The points move outside React: one frame loop places every point along its route.
  useEffect(() => {
    const root = svg.current
    if (!root) return
    const still = isStill || matchMedia('(prefers-reduced-motion: reduce)').matches
    const lengths = new WeakMap<SVGPathElement, number>()
    let frame = 0
    const draw = () => {
      const t = still ? 0 : performance.now() / 1000
      for (const route of root.querySelectorAll<SVGGElement>('[data-route]')) {
        const path = route.querySelector('path')
        if (!path) continue
        let len = lengths.get(path)
        if (len === undefined) lengths.set(path, (len = path.getTotalLength()))
        const span = Number(route.dataset.dur)
        for (const point of route.querySelectorAll<SVGGElement>('[data-off]')) {
          const q = (t / span + Number(point.dataset.off)) % 1
          const head = path.getPointAtLength(q * len)
          const back = path.getPointAtLength(Math.max(0, q * len - 9))
          point.setAttribute('transform', `translate(${head.x.toFixed(1)} ${head.y.toFixed(1)})`)
          const tail = point.firstElementChild
          tail?.setAttribute('x2', (back.x - head.x).toFixed(1))
          tail?.setAttribute('y2', (back.y - head.y).toFixed(1))
        }
      }
      if (!still) frame = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [isStill, routes, at])

  return (
    <section className="fmap" data-testid="fleet-map" aria-label={p.allMap}>
      <div className="fmap-legend">
        {(['work', 'look', 'wait', 'idle'] as const).map(k => <span key={k} data-look={k}><i aria-hidden />{lookText[k]}</span>)}
      </div>
      <svg ref={svg} viewBox={`0 0 ${SIZE} ${SIZE}`} className="fmap-map">
        <defs>
          <pattern id="fmap-dots" width="16" height="16" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r=".8" className="fmap-dot" /></pattern>
          <radialGradient id="fmap-wash"><stop offset="0" className="fmap-wash-in" /><stop offset="1" className="fmap-wash-out" /></radialGradient>
        </defs>
        <rect width={SIZE} height={SIZE} fill="url(#fmap-dots)" />
        <ellipse cx={MID} cy={MID} rx={MID} ry={MID} fill="url(#fmap-wash)" />
        <g className="fmap-terrain" aria-hidden>{TERRAIN.map((d, i) => <path key={i} d={d} />)}</g>
        <g aria-hidden>
          {routes.map(r => {
            const from = at.get(r.session)
            const row = byId.get(r.session)
            if (!from || !row) return null
            const [x2, y2] = TOOL_AT[r.kind]
            const [x1, y1] = from
            // The route bends to one side or the other, by how far its two ends are and a little of its own.
            const bend = ((hashOf(`${r.session}${r.kind}`) % 70) - 35) + (x2 > x1 ? 18 : -18)
            const len = Math.hypot(x2 - x1, y2 - y1) || 1
            const cx = (x1 + x2) / 2 - ((y2 - y1) / len) * bend
            const cy = (y1 + y2) / 2 + ((x2 - x1) / len) * bend
            const isFresh = now - r.lastAt < FRESH_MS && row.state !== 'silent'
            const points = isFresh ? Math.min(MAX_POINTS, Math.max(1, Math.ceil(r.n / 4))) : 0
            const span = row.state === 'active' ? 2.4 + (hashOf(r.kind + r.session) % 12) / 10 : 6
            return (
              <g key={`${r.session}-${r.kind}`} data-route data-dur={span} data-kind={r.kind} data-failed={r.failed > 0 || undefined} className="fmap-route" data-fresh={isFresh || undefined}>
                <path d={`M${x1.toFixed(1)} ${y1.toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`} />
                {Array.from({ length: points }, (_, i) => (
                  <g key={i} data-off={(i / points + (hashOf(`${r.session}${i}`) % 7) / 100).toFixed(3)} transform={`translate(${x1} ${y1})`}>
                    <line x1="0" y1="0" x2="0" y2="0" />
                    <circle r="3.6" className="fmap-glow" />
                    <circle r="1.7" />
                  </g>
                ))}
              </g>
            )
          })}
        </g>
        {WORK_KINDS.map(k => {
          const [x, y] = TOOL_AT[k]
          return (
            <g key={k} transform={`translate(${x.toFixed(1)} ${y.toFixed(1)})`} className="fmap-tool" data-used={used.has(k) || undefined} data-kind={k}>
              <rect x="-5" y="-5" width="10" height="10" rx="2" />
              <text y={y < MID ? -11 : 20}>{kindText[k]}</text>
            </g>
          )
        })}
        {rows.map(r => {
          const place = at.get(r.id)
          if (!place) return null
          const look = lookOf(r)
          const name = (shared.get(r.project) ?? 0) > 1 && r.label ? `${r.project} · ${r.label}` : r.project
          const status = look === 'wait' && r.waitMs !== undefined ? `${lookText.wait} · ${shortDur(r.waitMs)}` : lookText[look]
          return (
            <g
              key={r.id}
              transform={`translate(${place[0].toFixed(1)} ${place[1].toFixed(1)})`}
              className="fmap-node"
              data-look={look}
              data-picked={picked === r.id || undefined}
              data-testid="fleet-node"
              role="button"
              tabIndex={0}
              aria-label={`${name}: ${status}`}
              aria-pressed={picked === r.id}
              onClick={() => onPick(r.id)}
              onDoubleClick={() => onOpen(r.id)}
              onKeyDown={e => {
                if (e.key === 'Enter') onOpen(r.id)
                else if (e.key === ' ') {
                  e.preventDefault()
                  onPick(r.id)
                }
              }}
            >
              <circle r="23" className="fmap-halo" />
              <circle r="16" className="fmap-pulse" />
              <circle r="15" className="fmap-ring" />
              <circle r="11" className="fmap-dash" />
              <circle r="5" className="fmap-core" />
              {Array.from({ length: Math.min(r.agents, 6) }, (_, i) => <circle key={i} r="2.2" className="fmap-agent" style={{ transform: `rotate(${(i / Math.min(r.agents, 6)) * 360}deg) translateY(-20px)` }} />)}
              <text y="34" className="fmap-name">{name.length > 26 ? `${name.slice(0, 25)}…` : name}</text>
              <text y="48" className="fmap-status">{status}</text>
            </g>
          )
        })}
      </svg>
      <div className="fmap-foot">
        <span>{fill(p.allMapFoot, { n: rows.length, a: agents })}</span>
        <span>{p.allMapHint}</span>
      </div>
    </section>
  )
})

// 1m 15s reads long under a ring; minutes alone, or seconds under a minute.
function shortDur(ms: number): string {
  const s = Math.round(ms / 1000)
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

// Rings closer than this push each other apart, a few rounds, and stay inside the ring of tools; the same rows give the same places.
const GAP = 74
const INNER = 178
function spread(points: { id: string; x: number; y: number }[]): Map<string, readonly [number, number]> {
  for (let round = 0; round < 40; round += 1) {
    let moved = false
    for (let i = 0; i < points.length; i += 1) {
      for (let j = i + 1; j < points.length; j += 1) {
        const a = points[i]!
        const b = points[j]!
        const dx = b.x - a.x
        const dy = b.y - a.y
        const d = Math.hypot(dx, dy) || 0.01
        if (d >= GAP) continue
        const push = (GAP - d) / 2
        a.x -= (dx / d) * push
        a.y -= (dy / d) * push
        b.x += (dx / d) * push
        b.y += (dy / d) * push
        moved = true
      }
    }
    for (const q of points) {
      const r = Math.hypot(q.x - MID, q.y - MID)
      if (r > INNER) {
        q.x = MID + ((q.x - MID) / r) * INNER
        q.y = MID + ((q.y - MID) / r) * INNER
      }
    }
    if (!moved) break
  }
  return new Map(points.map(q => [q.id, [q.x, q.y] as const]))
}
