import { Boxes, ChevronRight, Database, GitBranch, Globe, Network, Plug, Router, SquareTerminal, type LucideIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'

import type { DestKind, WebSnapshot } from '../../../types/index'
import { destCallsOf, destMapOf, destText, newEndsOf, remoteText, type DestRow, type DestSeen } from '../dest.ts'
import { agentNames, time } from '../format.ts'
import { fill } from '../kpi.ts'
import type { Labels } from '../labels.ts'
import { serverOf } from '../replay.ts'
import { setCollapsed, useStore } from '../store.ts'
import { Panel } from '../ui/Panel.tsx'
import { openTrace } from './Waterfall.tsx'

const ROW_H = 46
const NARROW_PX = 640
// Where the commands end and the destinations begin, as shares of the width.
const CALLS_TO = 0.5
const DESTS_FROM = 0.68
// A point's flight, as long as `dest-fly` in theme.css; then its destination lights up.
const FLY_MS = 900

const ICONS: Record<DestKind, LucideIcon> = { db: Database, ssh: SquareTerminal, net: Router, k8s: Boxes, web: Globe, git: GitBranch, mcp: Plug }

const nameOf = (r: DestRow, p: Labels['page']) => (r.kind === 'mcp' && r.calls[0] ? serverOf(r.calls[0].tool)?.name : undefined) ?? r.name ?? p.destUnknown

export function Destinations({ s, l }: { s: WebSnapshot; l: Labels }) {
  const p = l.page
  const isOpen = useStore(st => !st.collapsed.has('destinations'))
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [isAll, setAll] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const [isOver, setOver] = useState(false)
  const [isOverCalls, setOverCalls] = useState(false)
  // A row that moves is hard to click, and an open list must not lose its row: the pointer or a list holds them.
  const isHeld = isOver || picked !== null
  const order = useRef<string[]>([])
  const map = useMemo(() => destMapOf(s, order.current, isHeld), [s.trace, s.active, isHeld])
  order.current = [...map.rows, ...map.more].map(r => r.key)
  const shownIds = useRef<string[]>([])
  const calls = useMemo(() => destCallsOf(s, isOverCalls ? shownIds.current : undefined), [s.trace, s.active, isOverCalls])
  shownIds.current = calls.map(c => c.call.id)
  const seen = useRef<DestSeen>({ ran: new Set() })
  const ends = newEndsOf(s, seen.current, Date.now())
  const names = useMemo(() => agentNames(s.agents), [s.agents])
  const isEmpty = map.rows.length === 0
  useEffect(() => {
    if (!box.current) return
    const seen = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0))
    seen.observe(box.current)
    return () => seen.disconnect()
  }, [isEmpty, isOpen])
  const rows = isAll ? [...map.rows, ...map.more] : map.rows
  const open = rows.find(r => r.key === picked)
  useEffect(() => {
    if (!open) setPicked(null)
  }, [open])
  if (isEmpty) return null

  const kindText: Record<DestKind, string> = { db: p.destDb, ssh: p.destSsh, net: p.destNet, k8s: p.destK8s, web: p.destWeb, git: p.destGit, mcp: p.destMcp }
  const isWide = width >= NARROW_PX
  const rowH = isWide ? ROW_H : ROW_H + 8
  const height = Math.max(rows.length, isWide ? calls.length : 0) * rowH
  const at = (i: number) => ({ transform: `translateY(${i * rowH + 4}px)`, height: rowH - 8 })
  const placeOf = new Map(rows.map((r, i) => [r.key, i]))
  const lines = calls.flatMap((c, i) => c.keys.flatMap(key => {
    const to = placeOf.get(key)
    if (to === undefined) return []
    const [x1, x2, y1, y2] = [width * CALLS_TO, width * DESTS_FROM, (i + 0.5) * rowH, (to + 0.5) * rowH]
    const mid = (x1 + x2) / 2
    return [{ ...c, id: `${c.call.id} ${key}`, age: i, path: `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}` }]
  }))

  const toggle = () => {
    setPicked(null)
    setCollapsed('destinations', isOpen)
  }
  const fold = <button type="button" className="icon-btn !h-[26px] !min-w-[26px] !p-0" aria-label={p.dest} title={p.dest} aria-expanded={isOpen} data-testid="dest-fold" onClick={toggle}><ChevronRight size={14} className={`chevron ${isOpen ? 'open' : ''}`} aria-hidden /></button>

  return (
    <Panel id="destinations" title={p.dest} help={p.helpDest} icon={Network} aside={fold} className={isOpen ? '' : '[&>header]:mb-0'}>
      {isOpen ? <div data-testid="destinations" onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)}>
        <div ref={box} className="relative" style={{ height }}>
          {isWide ? (
            <>
              <svg aria-hidden width={width} height={height} className="absolute inset-0">
                {lines.map(x => <path key={x.id} className="dest-line" data-live={x.isRunning || undefined} data-bad={x.call.isFailed || undefined} d={x.path} style={{ d: `path("${x.path}")`, strokeOpacity: x.isRunning ? 1 : Math.max(0.3, 0.8 - x.age * 0.1) } as CSSProperties} />)}
              </svg>
              {lines.map(x => (x.isRunning || ends.get(x.call.id) ? <i key={x.id} aria-hidden className="dest-dot" data-live={x.isRunning || undefined} data-bad={x.call.isFailed || undefined} style={{ offsetPath: `path("${x.path}")` }} /> : null))}
              <div onPointerEnter={() => setOverCalls(true)} onPointerLeave={() => setOverCalls(false)}>
                {calls.map(({ call, isRunning }, i) => {
                  const text = destText(call)
                  const agent = call.agentId === undefined ? undefined : names.get(call.agentId)
                  return (
                    <button key={call.id} type="button" className="dest-node dest-call" data-testid="dest-call" data-live={isRunning || undefined} data-bad={call.isFailed || undefined} data-first={i === 0 || undefined} title={call.what} style={{ ...at(i), left: 0, width: `${CALLS_TO * 100}%` }} onClick={() => openTrace(call)}>
                      <span className="flex min-w-0 flex-1 flex-col leading-4">
                        <span className={`truncate ${text.command === undefined ? 'font-mono' : ''}`}>{text.title}</span>
                        {text.command === undefined ? null : <span className="truncate font-mono text-[11px] text-ink-3">{text.command}</span>}
                      </span>
                      {agent ? <span className="max-w-[30%] shrink-0 truncate text-[11px] text-ink-3" title={agent.full}>{agent.short}</span> : null}
                      <span className="shrink-0 text-[11px] tabular-nums text-ink-3">{time(call.at)}</span>
                    </button>
                  )
                })}
              </div>
            </>
          ) : null}
          {rows.map((r, i) => {
            const Icon = ICONS[r.kind]
            const name = nameOf(r, p)
            const landed = r.calls.find(c => ends.has(c.id))
            return (
              <button key={r.key} type="button" className="dest-node dest-pick" data-live={r.isRunning || undefined} data-bad={r.isLastFailed || undefined} aria-expanded={r.key === picked} style={{ ...at(i), left: isWide ? `${DESTS_FROM * 100}%` : 0, right: 0 }} onClick={() => setPicked(r.key === picked ? null : r.key)}>
                {landed ? <i key={landed.id} aria-hidden className="dest-land" data-bad={landed.isFailed || undefined} style={{ animationDelay: `${isWide && ends.get(landed.id) && lines.some(x => x.call.id === landed.id) ? FLY_MS : 0}ms` }} /> : null}
                <span className="inline-flex shrink-0" title={kindText[r.kind]}><Icon size={16} aria-hidden /><span className="sr-only">{kindText[r.kind]}</span></span>
                <span className="flex min-w-0 flex-1 flex-col leading-4">
                  <span className={`truncate text-[13px] font-medium ${r.name === undefined ? 'text-ink-3 italic' : 'text-ink'}`} title={name}>{name}</span>
                  {!isWide && r.calls[0] ? <span className="truncate font-mono text-[11px] text-ink-3">{remoteText(r.calls[0])}</span> : null}
                </span>
                {r.isRunning ? <span className="shrink-0 text-signal">{p.running}</span> : null}
                {r.failed ? <span className="shrink-0 text-bad">{r.failed} {l.result.failed}</span> : null}
                <span className="shrink-0 tabular-nums text-ink-3">{r.n}</span>
              </button>
            )
          })}
        </div>
        {map.more.length ? <button type="button" className="chip mt-2 ml-auto !flex" aria-pressed={isAll} onClick={() => setAll(!isAll)}>{fill(p.destMore, { n: map.more.length })}</button> : null}
        {open ? (
          <div className="mt-3 max-h-60 overflow-y-auto border-t border-line pt-2">
            {open.calls.map(c => (
              <button key={c.id} type="button" className="flow-call" aria-label={c.what} title={c.what} onClick={() => openTrace(c)}>
                <span className="mr-2 text-ink-3">{time(c.at)}</span><span className={c.isFailed ? 'text-bad' : ''}>{c.what}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div> : null}
    </Panel>
  )
}
