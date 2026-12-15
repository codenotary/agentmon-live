// The Review page's timeline: each PR as a dot at what it cost, on the day it merged, and below it one row each for
// releases, PRs merged and other commits on the same days. Hover shows a day's numbers; a table lists every change.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { fill } from '../kpi.ts'
import type { Page } from '../labels.ts'
import { costTicks, dayOf, inPeriod, linkOf, pricedPrs, shownOf, spentIn, timelineOf, wholeSince, type Bucket, type PricedPr, type ReviewIndex } from '../review.ts'
import { Ext } from './Ext.tsx'

const LEFT = 78
const RIGHT = 12
const TOP = 20
const PLOT = 150
const LANE = 24
const LANES = 3
const AXIS = 22
const HEIGHT = TOP + PLOT + 10 + LANE * LANES + AXIS
// The dearest PRs carry their number and cost, where the text fits beside the others.
const NAMED = 6
const NAME_W = 96
const NAME_H = 15
// shortcut: the table lists its first 60 changes until asked for all; page it if a project merges far more.
const FIRST_ROWS = 60

const usd = (v: number) => (v >= 100 ? `$${Math.round(v)}` : `$${v.toFixed(2)}`)
// Gridline values: whole dollars without cents, so the axis reads $5, $10, not $5.00, $10.
const tick = (v: number) => (Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`)

function dayLabel(day: string, lang: string, isLong = false): string {
  try {
    return new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', ...(isLong ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(Date.parse(`${day}T12:00:00Z`))
  } catch {
    return day
  }
}

// A squash merge's subject ends in its own number, which stands beside it already.
const titleOf = (title: string) => title.replace(/\s*\(#\d+\)$/, '')

type Name = { c: PricedPr; x: number; y: number; isLeft: boolean }

// Names for the dearest PRs, right of the dot or left of it near the edge; one that would cover another is left to the tooltip.
function namesOf(dots: readonly { c: PricedPr; x: number; y: number }[], width: number): Name[] {
  const placed: Name[] = []
  for (const d of [...dots].sort((a, b) => b.c.usd - a.c.usd).slice(0, NAMED)) {
    const name = { ...d, isLeft: d.x + NAME_W > width - RIGHT }
    const start = (n: Name) => (n.isLeft ? n.x - NAME_W : n.x)
    if (placed.every(o => Math.abs(start(o) - start(name)) >= NAME_W || Math.abs(o.y - name.y) >= NAME_H)) placed.push(name)
  }
  return placed
}

// What landed, newest first, and the PRs that cost something and did not merge. A PR of several commits has its cost on the newest alone.
function rowsOf(index: ReviewIndex, period: string) {
  const known = pricedPrs(index, period)
  const priced = new Map(known.map(c => [c.n, c]))
  const costOf = (pr: number | undefined) => {
    const c = pr === undefined ? undefined : priced.get(pr)
    if (c) priced.delete(c.n)
    return c?.usd
  }
  const landed = shownOf(inPeriod(index.entries, period), known).map(e => ({ key: e.sha, day: dayOf(e), pr: e.pr, sha: e.sha, title: e.title, tag: e.tag, usd: costOf(e.pr), state: undefined }))
  const rest = [...priced.values()].map(c => ({ key: `#${c.n}`, day: c.day, pr: c.n, sha: undefined, title: c.title, tag: undefined, usd: c.usd, state: c.state }))
  return { rows: [...landed, ...rest].sort((a, b) => b.day.localeCompare(a.day)), routine: inPeriod(index.entries, period).length - landed.length }
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(720)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setWidth(Math.max(320, Math.round(el.getBoundingClientRect().width)))
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  return [ref, width] as const
}

export function CostChart({ index, period, p, lang }: { index: ReviewIndex; period: string; p: Page; lang: string }) {
  const t = useMemo(() => timelineOf(index, period), [index, period])
  const [ref, width] = useWidth()
  const [hover, setHover] = useState<number | undefined>(undefined)
  const [isAll, setAll] = useState(false)
  const { rows, routine } = useMemo(() => rowsOf(index, period), [index, period])
  useEffect(() => {
    setHover(undefined)
    setAll(false)
  }, [index.repo.id, period])
  if (t.buckets.length === 0) return null
  const n = t.buckets.length
  const slot = (width - LEFT - RIGHT) / n
  const xOf = (i: number) => LEFT + i * slot
  const ticks = costTicks(t.maxUsd)
  const top = ticks.at(-1) ?? 1
  const yOf = (v: number) => TOP + PLOT - (v / top) * PLOT
  const lane = (k: number) => TOP + PLOT + 10 + LANE * k + LANE / 2
  const dots = t.buckets.flatMap((b, i) => b.priced.map(c => ({ c, x: xOf(i) + slot / 2, y: yOf(c.usd) })))
  const spent = spentIn(index.spend, period)
  const whole = wholeSince(Date.now())
  const nameOf = (b: Bucket) => (t.unit === 'week' ? fill(p.reviewWeekOf, { day: dayLabel(b.day, lang) }) : dayLabel(b.day, lang, true))
  const stateOf = (s: PricedPr['state'] | undefined) => (s === 'OPEN' ? `${p.reviewOpen} · ` : s === 'CLOSED' ? `${p.reviewClosed} · ` : '')
  const shown = hover === undefined ? undefined : t.buckets[hover]
  // Date labels at the ends and the middle, where they cannot collide.
  const marks = n === 1 ? [0] : n < 4 ? [0, n - 1] : [0, Math.floor((n - 1) / 2), n - 1]

  return (
    <section className="rv-cost" aria-label={p.reviewCostChart} data-testid="review-cost">
      <div className="rv-behind-head"><h3>{p.reviewCostChart}</h3><span className="rv-cost-hint">{t.unit === 'week' ? p.reviewCostWeek : p.reviewCostDay}</span></div>
      <div ref={ref} className="rv-cost-plot" onMouseLeave={() => setHover(undefined)}>
        <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} role="img" aria-label={`${p.reviewCostChart}: ${dots.length}`}>
          {/* The cost axis: recessive gridlines with their values at the left. */}
          {ticks.map(v => (
            <g key={v}>
              <line x1={LEFT} x2={width - RIGHT} y1={yOf(v)} y2={yOf(v)} className="rv-cost-grid" />
              <text x={LEFT - 8} y={yOf(v) + 4} textAnchor="end" className="rv-cost-axis">{tick(v)}</text>
            </g>
          ))}
          <line x1={LEFT} x2={width - RIGHT} y1={TOP + PLOT} y2={TOP + PLOT} className="rv-cost-base" />
          {dots.length ? null : <text x={LEFT + (width - LEFT - RIGHT) / 2} y={TOP + PLOT / 2} textAnchor="middle" className="rv-cost-none">{index.spend === undefined ? p.reviewCostLoading : !index.spend ? p.reviewCostFailed : index.prs ? p.reviewCostNone : p.reviewCostNoGithub}</text>}
          {shown && hover !== undefined ? <rect x={xOf(hover)} y={TOP} width={slot} height={PLOT + 10 + LANE * LANES} className="rv-cost-hover" /> : null}
          {t.buckets.map((b, i) => (b.priced[0] ? <line key={b.day} x1={xOf(i) + slot / 2} x2={xOf(i) + slot / 2} y1={TOP + PLOT} y2={yOf(b.priced[0].usd)} className="rv-cost-stem" /> : null))}
          {dots.map(d => <circle key={d.c.n} cx={d.x} cy={d.y} r={5} className={`rv-cost-dot ${d.c.state === 'MERGED' ? '' : 'unmerged'}`} data-pr={d.c.n} />)}
          {namesOf(dots, width).map(d => <text key={d.c.n} x={d.x + (d.isLeft ? -9 : 9)} y={d.y + 4} textAnchor={d.isLeft ? 'end' : 'start'} className="rv-cost-name">#{d.c.n} {usd(d.c.usd)}</text>)}
          {/* The marker rows, each named at the left, so no mark is told apart by colour alone. */}
          {[p.reviewReleases, p.reviewCardPrs, p.reviewCommits].map((name, k) => (
            <g key={name}>
              <line x1={LEFT} x2={width - RIGHT} y1={lane(k)} y2={lane(k)} className="rv-cost-lane" />
              <text x={LEFT - 8} y={lane(k) + 4} textAnchor="end" className="rv-cost-axis">{name}</text>
            </g>
          ))}
          {t.buckets.map((b, i) => {
            const cx = xOf(i) + slot / 2
            const r = Math.min(5, Math.max(3, slot / 2 - 1))
            return (
              <g key={b.day}>
                {b.releases.length ? <path d={`M${cx},${lane(0) - r - 1}L${cx + r + 1},${lane(0)}L${cx},${lane(0) + r + 1}L${cx - r - 1},${lane(0)}Z`} className="rv-cost-release" /> : null}
                {b.prs.length ? <circle cx={cx} cy={lane(1)} r={r} className="rv-cost-pr" /> : null}
                {b.commits ? <line x1={cx} x2={cx} y1={lane(2) - Math.min(9, 3 + b.commits * 2)} y2={lane(2) + Math.min(9, 3 + b.commits * 2)} className="rv-cost-commit" /> : null}
              </g>
            )
          })}
          {marks.map(i => (
            <text key={i} x={i === 0 ? LEFT : i === n - 1 ? width - RIGHT : xOf(i) + slot / 2} y={HEIGHT - 6} textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'} className="rv-cost-axis">{dayLabel(t.buckets[i]!.day, lang)}</text>
          ))}
          {/* Hit targets: the whole column of a day, wider than any mark in it. */}
          {t.buckets.map((b, i) => <rect key={b.day} x={xOf(i)} y={TOP} width={slot} height={PLOT + 10 + LANE * LANES} fill="transparent" onMouseEnter={() => setHover(i)} />)}
        </svg>
        {shown && hover !== undefined ? (
          <div className="rv-cost-tip" role="status" style={{ left: Math.min(Math.max(xOf(hover) + slot / 2, 150), width - 150) }}>
            <b>{nameOf(shown)}</b>
            {shown.priced.slice(0, 5).map(c => <span key={c.n} className="rv-cost-line"><b>{usd(c.usd)}</b> #{c.n} {stateOf(c.state)}{titleOf(c.title)}</span>)}
            {shown.priced.length > 5 ? <span>…</span> : null}
            {shown.releases.length ? <span>{p.reviewReleases} · {shown.releases.slice(0, 3).join(', ')}{shown.releases.length > 3 ? ' …' : ''}</span> : null}
            {shown.prs.length ? <span>{p.reviewCardPrs} · {shown.prs.slice(0, 6).map(n => `#${n}`).join(' ')}{shown.prs.length > 6 ? ' …' : ''}</span> : null}
            {shown.commits ? <span>{p.reviewCommits} · {shown.commits}</span> : null}
          </div>
        ) : null}
      </div>
      {spent.usd ? <p className="rv-cost-note">{index.prs ? fill(p.reviewCostOther, { usd: usd(spent.usd), other: usd(spent.other) }) : fill(p.reviewCost, { usd: spent.usd.toFixed(2) })}</p> : null}
      {index.spend && t.buckets[0]!.day < whole ? <p className="rv-cost-note">{fill(p.reviewCostOld, { day: dayLabel(whole, lang, true) })}</p> : null}
      {rows.length ? (
        <details className="rv-cost-table">
          <summary>{p.reviewCostTable} ({rows.length})</summary>
          <table>
            <thead><tr><th scope="col">{p.reviewDay}</th><th scope="col">{p.reviewChanges}</th><th scope="col">{p.reviewCostCol}</th><th scope="col">{p.reviewReleases}</th></tr></thead>
            <tbody>
              {(isAll ? rows : rows.slice(0, FIRST_ROWS)).map(r => (
                <tr key={r.key}>
                  <td>{dayLabel(r.day, lang, true)}</td>
                  <td><Ext href={r.pr !== undefined ? linkOf(index.repo.url, 'pull', r.pr) : linkOf(index.repo.url, 'commit', r.sha ?? '')}>{r.pr !== undefined ? `#${r.pr}` : r.sha?.slice(0, 7)}</Ext> {stateOf(r.state)}{r.pr === undefined ? r.title : titleOf(r.title)}</td>
                  <td>{r.usd === undefined ? '—' : usd(r.usd)}</td>
                  <td>{r.tag ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!isAll && rows.length > FIRST_ROWS ? <button type="button" className="chip no-print mt-2" onClick={() => setAll(true)}>{fill(p.reviewMore, { n: rows.length })}</button> : null}
          {routine ? <p className="rv-cost-note">{fill(p.reviewRoutine, { n: routine })}</p> : null}
        </details>
      ) : null}
    </section>
  )
}
