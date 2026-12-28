import { Boxes, Database, GitBranch, Globe, Network, Plug, Router, SquareTerminal, type LucideIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'

import type { DestKind, WebSnapshot } from '../../../types/index'
import { DEST_ROWS, destMapOf, type DestAgent, type DestRow } from '../dest.ts'
import { agentNames, MAIN_KEY, time } from '../format.ts'
import { fill } from '../kpi.ts'
import type { Labels } from '../labels.ts'
import { serverOf } from '../replay.ts'
import { Panel } from '../ui/Panel.tsx'
import { openTrace } from './Waterfall.tsx'

const ROW_H = 40
const NARROW_PX = 640
// Where the three columns end and begin, as shares of the width.
const AGENTS_TO = 0.26
const SESSION = [0.39, 0.55] as const
const DESTS_FROM = 0.66

const ICONS: Record<DestKind, LucideIcon> = { db: Database, ssh: SquareTerminal, net: Router, k8s: Boxes, web: Globe, git: GitBranch, mcp: Plug }

const nameOf = (r: DestRow, p: Labels['page']) => (r.kind === 'mcp' && r.calls[0] ? serverOf(r.calls[0].tool)?.name : undefined) ?? r.name ?? p.destUnknown

function Curve({ from, to, x, isLive, isBad }: { from: number; to: number; x: readonly [number, number]; isLive: boolean; isBad?: boolean }) {
  const mid = (x[0] + x[1]) / 2
  return <path className={isLive ? 'dest-live' : undefined} d={`M${x[0]} ${from}C${mid} ${from} ${mid} ${to} ${x[1]} ${to}`} fill="none" strokeWidth={1.5} stroke={isLive ? 'var(--signal)' : isBad ? 'var(--bad)' : 'var(--line)'} />
}

export function Destinations({ s, l }: { s: WebSnapshot; l: Labels }) {
  const p = l.page
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [isAll, setAll] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const [isOver, setOver] = useState(false)
  // A row that moves is hard to click, and an open list must not lose its row: both hold the order, not the numbers.
  const isHeld = isOver || picked !== null
  const order = useRef<string[]>([])
  const map = useMemo(() => destMapOf(s, isHeld ? order.current : []), [s.trace, s.active, isHeld])
  order.current = [...map.rows, ...map.more].map(r => r.key)
  const names = useMemo(() => agentNames(s.agents), [s.agents])
  const isEmpty = map.rows.length === 0
  useEffect(() => {
    if (!box.current) return
    const seen = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0))
    seen.observe(box.current)
    return () => seen.disconnect()
  }, [isEmpty])
  const rows = isAll ? [...map.rows, ...map.more] : map.rows
  const open = rows.find(r => r.key === picked)
  useEffect(() => {
    if (!open) setPicked(null)
  }, [open])
  if (isEmpty) return null

  const kindText: Record<DestKind, string> = { db: p.destDb, ssh: p.destSsh, net: p.destNet, k8s: p.destK8s, web: p.destWeb, git: p.destGit, mcp: p.destMcp }
  const isWide = width >= NARROW_PX
  const agents: DestAgent[] = map.agents.slice(0, DEST_ROWS)
  const moreAgents = map.agents.length - agents.length
  const height = Math.max(rows.length, isWide ? agents.length + Number(moreAgents > 0) : 0) * ROW_H
  const yOf = (i: number, n: number) => height / 2 + (i - (n - 1) / 2) * ROW_H
  const agentText = (a: DestAgent) => (a.key === MAIN_KEY ? l.main : names.get(a.key)?.short ?? a.key)
  const at = (i: number, n: number) => ({ top: yOf(i, n) - ROW_H / 2 + 4, height: ROW_H - 8 })
  const agentSlots = agents.length + Number(moreAgents > 0)

  return (
    <Panel id="destinations" title={p.dest} help={p.helpDest} icon={Network}>
      <div data-testid="destinations" onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)}>
        <div ref={box} className="relative" style={{ height }}>
          {isWide ? (
            <>
              <svg aria-hidden width={width} height={height} className="absolute inset-0">
                {agents.map((a, i) => <Curve key={a.key} from={yOf(i, agentSlots)} to={height / 2} x={[width * AGENTS_TO, width * SESSION[0]]} isLive={a.isRunning} />)}
                {rows.map((r, i) => <Curve key={r.key} from={height / 2} to={yOf(i, rows.length)} x={[width * SESSION[1], width * DESTS_FROM]} isLive={r.isRunning} isBad={r.isLastFailed} />)}
              </svg>
              {agents.map((a, i) => (
                <div key={a.key} className="dest-node" data-live={a.isRunning || undefined} style={{ ...at(i, agentSlots), left: 0, width: `${AGENTS_TO * 100}%` }}>
                  <span className="min-w-0 flex-1 truncate" title={names.get(a.key)?.full}>{agentText(a)}</span>
                  <span className="tabular-nums text-ink-3">{a.n}</span>
                </div>
              ))}
              {moreAgents > 0 ? <div className="dest-node" style={{ ...at(agents.length, agentSlots), left: 0, width: `${AGENTS_TO * 100}%` }}>{fill(p.destMore, { n: moreAgents })}</div> : null}
              <div className="dest-node justify-center" style={{ ...at(0, 1), left: `${SESSION[0] * 100}%`, width: `${(SESSION[1] - SESSION[0]) * 100}%` }}>
                <span className="truncate" title={s.session.cwd}>{s.session.cwd.split('/').at(-1)}</span>
              </div>
            </>
          ) : null}
          {rows.map((r, i) => {
            const Icon = ICONS[r.kind]
            const name = nameOf(r, p)
            return (
              <button key={r.key} type="button" className="dest-node dest-pick" data-live={r.isRunning || undefined} aria-expanded={r.key === picked} style={{ ...at(i, rows.length), left: isWide ? `${DESTS_FROM * 100}%` : 0, right: 0 }} onClick={() => setPicked(r.key === picked ? null : r.key)}>
                <span className="inline-flex shrink-0" title={kindText[r.kind]}><Icon size={14} aria-hidden /><span className="sr-only">{kindText[r.kind]}</span></span>
                <span className={`min-w-0 flex-1 truncate ${r.name === undefined ? 'text-ink-3 italic' : ''}`} title={name}>{name}</span>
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
      </div>
    </Panel>
  )
}
