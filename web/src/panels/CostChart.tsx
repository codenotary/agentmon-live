// The Review page's cost chart: recorded session cost per day or week as bars, on one axis, and below it one row each
// for releases, PRs merged and other commits on the same days. Hover shows a day's numbers; a table holds them all.
import { useLayoutEffect, useMemo, useRef, useState } from 'react'

import { fill } from '../kpi.ts'
import type { Page } from '../labels.ts'
import { costTicks, timelineOf, type Bucket, type ReviewIndex } from '../review.ts'

const LEFT = 78
const RIGHT = 12
const TOP = 12
const PLOT = 150
const LANE = 24
const LANES = 3
const AXIS = 22
const HEIGHT = TOP + PLOT + 10 + LANE * LANES + AXIS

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

// A bar with its top corners rounded and its foot square on the baseline.
function barPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, w / 2, h)
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`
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
  if (t.buckets.length === 0) return null
  const n = t.buckets.length
  const slot = (width - LEFT - RIGHT) / n
  const xOf = (i: number) => LEFT + i * slot
  const ticks = costTicks(t.maxUsd)
  const top = ticks.at(-1) ?? 1
  const yOf = (v: number) => TOP + PLOT - (v / top) * PLOT
  const lane = (k: number) => TOP + PLOT + 10 + LANE * k + LANE / 2
  const barW = Math.max(1, slot - 2)
  const nameOf = (b: Bucket) => (t.unit === 'week' ? fill(p.reviewWeekOf, { day: dayLabel(b.day, lang) }) : dayLabel(b.day, lang, true))
  const shown = hover === undefined ? undefined : t.buckets[hover]
  // Date labels at the ends and the middle, where they cannot collide.
  const marks = n === 1 ? [0] : n < 4 ? [0, n - 1] : [0, Math.floor((n - 1) / 2), n - 1]
  const rows = t.buckets.filter(b => b.usd || b.sessions || b.commits || b.prs.length || b.releases.length)

  return (
    <section className="rv-cost" aria-label={p.reviewCostChart} data-testid="review-cost">
      <div className="rv-behind-head"><h3>{p.reviewCostChart}</h3><span className="rv-cost-hint">{t.unit === 'week' ? p.reviewCostWeek : p.reviewCostDay}</span></div>
      <div ref={ref} className="rv-cost-plot" onMouseLeave={() => setHover(undefined)}>
        <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} role="img" aria-label={`${p.reviewCostChart}: ${rows.length}`}>
          {/* The cost axis: recessive gridlines with their values at the left. */}
          {ticks.map(v => (
            <g key={v}>
              <line x1={LEFT} x2={width - RIGHT} y1={yOf(v)} y2={yOf(v)} className="rv-cost-grid" />
              <text x={LEFT - 8} y={yOf(v) + 4} textAnchor="end" className="rv-cost-axis">{tick(v)}</text>
            </g>
          ))}
          <line x1={LEFT} x2={width - RIGHT} y1={TOP + PLOT} y2={TOP + PLOT} className="rv-cost-base" />
          {t.hasCost ? null : <text x={LEFT + (width - LEFT - RIGHT) / 2} y={TOP + PLOT / 2} textAnchor="middle" className="rv-cost-none">{p.reviewCostNone}</text>}
          {shown && hover !== undefined ? <rect x={xOf(hover)} y={TOP} width={slot} height={PLOT + 10 + LANE * LANES} className="rv-cost-hover" /> : null}
          {t.buckets.map((b, i) => (b.usd > 0 ? <path key={b.day} d={barPath(xOf(i) + 1, yOf(b.usd), barW, TOP + PLOT - yOf(b.usd))} className="rv-cost-bar" /> : null))}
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
          <div className="rv-cost-tip" role="status" style={{ left: Math.min(Math.max(xOf(hover) + slot / 2, 110), width - 110) }}>
            <b>{nameOf(shown)}</b>
            <span>{p.reviewCostCol} · {shown.sessions ? `${usd(shown.usd)} (${fill(p.reviewCostSessions, { n: shown.sessions })})` : '—'}</span>
            {shown.releases.length ? <span>{p.reviewReleases} · {shown.releases.slice(0, 3).join(', ')}{shown.releases.length > 3 ? ' …' : ''}</span> : null}
            {shown.prs.length ? <span>{p.reviewCardPrs} · {shown.prs.slice(0, 6).map(n => `#${n}`).join(' ')}{shown.prs.length > 6 ? ' …' : ''}</span> : null}
            {shown.commits ? <span>{p.reviewCommits} · {shown.commits}</span> : null}
          </div>
        ) : null}
      </div>
      {rows.length ? (
        <details className="rv-cost-table">
          <summary>{p.reviewCostTable}</summary>
          <table>
            <thead><tr><th scope="col">{t.unit === 'week' ? p.reviewWeek : p.reviewDay}</th><th scope="col">{p.reviewCostCol}</th><th scope="col">{p.reviewCardPrs}</th><th scope="col">{p.reviewCommits}</th><th scope="col">{p.reviewReleases}</th></tr></thead>
            <tbody>
              {rows.map(b => (
                <tr key={b.day}>
                  <th scope="row">{nameOf(b)}</th>
                  <td>{b.sessions ? usd(b.usd) : '—'}</td>
                  <td>{b.prs.length || '—'}</td>
                  <td>{b.commits || '—'}</td>
                  <td>{b.releases.join(', ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : null}
    </section>
  )
}
