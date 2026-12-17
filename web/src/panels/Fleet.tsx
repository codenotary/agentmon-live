import NumberFlow from '@number-flow/react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'

import { attentionTone, dur, time, usdText } from '../format.ts'
import { fleetOf, sharesOf, type Fleet as FleetData, type FleetRow, type FleetState } from '../fleet.ts'
import { fill } from '../kpi.ts'
import type { Page } from '../labels.ts'
import { openSession, useStore } from '../store.ts'
import { toneVar } from '../ui/Pill.tsx'

const COST_ROWS = 6
const NEED_ROWS = 5

const stateWords = (p: Page): Record<FleetState, string> => ({ waiting: p.allWaiting, active: p.live, idle: p.idle, silent: p.noSignal })

// A wall clock of its own, so its tick redraws nothing else.
function Clock({ lang }: { lang: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <div className="fleet-clock" data-testid="fleet-clock">
      <b>{time(now)}</b>
      <span>{new Date(now).toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
    </div>
  )
}

function Hero({ label, note, tone, isFirst, children }: { label: string; note?: string; tone?: 'signal'; isFirst?: boolean; children: ReactNode }) {
  return (
    <div className={`fleet-hero ${isFirst ? 'first' : ''}`}>
      <span className="fleet-label">{label}</span>
      <span className={`fleet-number ${tone ?? ''}`}>{children}</span>
      {note ? <span className="fleet-note">{note}</span> : null}
    </div>
  )
}

function Tile({ r, p, words }: { r: FleetRow; p: Page; words: Record<FleetState, string> }) {
  const meta = r.isOld ? p.update : [r.model, r.usd > 0 ? usdText(r.usd) : '', r.ctxPct === undefined ? '' : `${p.context} ${Math.round(r.ctxPct)}%`].filter(Boolean).join(' · ')
  return (
    <button type="button" className="fleet-tile" data-state={r.state} data-testid="fleet-tile" title={r.name} onClick={() => openSession(r.id)}>
      <i className={`state-dot mt-[7px] ${r.state}`} aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-mono text-[13px] font-bold text-heading">{r.name}</span>
        {r.doing ? <span className="truncate text-[13px] text-ink-2">{r.doing}</span> : null}
        <span className="truncate text-xs text-ink-3">{meta}</span>
      </span>
      <span className="flex flex-none flex-col items-end gap-0.5 text-xs">
        <span className="fleet-state">{words[r.state]}</span>
        {r.waitMs !== undefined ? <span className="text-ink-2 tabular-nums">{dur(r.waitMs)}</span> : null}
        {r.score !== undefined ? <span className="tabular-nums" style={{ color: toneVar(attentionTone(r.score)) }}>{p.attention} {r.score}%</span> : null}
      </span>
    </button>
  )
}

// The first session that needs the person; the figures above and the list beside say how many more.
function headline(f: FleetData, p: Page): string {
  const { kind, row } = f.head
  if (kind === 'waits' && row) return fill(p.allHeadWaits, { name: row.name, what: row.doing || p.allWaiting })
  if (kind === 'look' && row) return fill(p.allHeadLook, { name: row.name, what: row.need ?? '' })
  return kind === 'working' ? fill(p.allHeadWorking, { n: f.counts.active }) : p.allHeadIdle
}

// Every session on one page, in a few large figures. A click on a session opens its own view.
export function Fleet({ p, lang }: { p: Page; lang: string }) {
  const sessions = useStore(st => st.sessions)
  const silent = useStore(st => st.silent)
  const isDown = useStore(st => st.isDown)
  // With the server gone, no session's state can be trusted.
  const f = useMemo(() => fleetOf(sessions, isDown ? new Set(sessions.keys()) : silent), [sessions, silent, isDown])
  const words = stateWords(p)
  const shares = sharesOf(f.counts)
  const costs = f.rows.filter(r => r.usd > 0).sort((a, b) => b.usd - a.usd).slice(0, COST_ROWS)
  const top = costs[0]?.usd ?? 0
  const needs = f.rows.filter(r => r.need !== undefined).slice(0, NEED_ROWS)
  return (
    <div className="fleet fade-in" data-testid="fleet">
      <header className="fleet-head">
        <h1 className="fleet-title">{p.allSessions}</h1>
        <Clock lang={lang} />
      </header>
      <div className="fleet-grid">
        <section className="fleet-list" aria-label={p.sessions}>
          {f.rows.map(r => <Tile key={r.id} r={r} p={p} words={words} />)}
        </section>
        <div className="flex min-w-0 flex-col gap-7">
          <div className="fleet-heroes">
            <Hero label={p.allWorking} note={fill(p.allListed, { n: f.rows.length })} isFirst><NumberFlow value={f.counts.active} /></Hero>
            <Hero label={p.allWaiting} tone={f.counts.waiting > 0 ? 'signal' : undefined} note={f.longestWaitMs === undefined ? (f.counts.waiting > 0 ? undefined : p.allNoneWaiting) : fill(p.allLongest, { t: dur(f.longestWaitMs) })}><NumberFlow value={f.counts.waiting} /></Hero>
            <Hero label={p.allSpent} note={f.quotaPct === undefined ? undefined : `${p.quota5h} ${Math.round(f.quotaPct)}%`}><NumberFlow value={f.usd} locales="en-US" format={{ style: 'currency', currency: 'USD' }} /></Hero>
          </div>
          <section>
            <h2 className="fleet-label mb-2">{p.allDoing}</h2>
            <div className="fleet-bar" data-testid="fleet-bar">
              {shares.map(x => <span key={x.state} className="fleet-seg" data-state={x.state} style={{ width: `${x.pct}%` }}><span className="truncate">{words[x.state]}</span> <b>{x.n}</b></span>)}
            </div>
          </section>
          <div className="grid gap-7 md:grid-cols-2">
            <section className="min-w-0">
              <h2 className="fleet-label mb-2">{p.allCost}</h2>
              {costs.length === 0 ? <p className="text-ink-3">{p.none}</p> : (
                <ul className="flex flex-col gap-2">
                  {costs.map(r => (
                    <li key={r.id} className="grid grid-cols-[minmax(0,10fr)_minmax(0,9fr)_auto] items-center gap-3 text-[13px]">
                      <span className="truncate font-bold text-heading" title={r.name}>{r.name}</span>
                      <span className="fleet-cost"><i style={{ width: `${top > 0 ? Math.max(2, (r.usd / top) * 100) : 0}%` }} /></span>
                      <span className="font-bold text-heading tabular-nums">{usdText(r.usd)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="min-w-0">
              <h2 className="fleet-label mb-2">{p.needsAttention}</h2>
              {needs.length === 0 ? <p className="text-ink-3">{p.allNothing}</p> : (
                <ul className="flex flex-col gap-1.5">
                  {needs.map(r => (
                    <li key={r.id}>
                      <button type="button" className="fleet-need" data-testid="fleet-need" onClick={() => openSession(r.id)}>
                        <span className="truncate font-bold text-heading">{r.name}</span>
                        <span className="line-clamp-2 text-ink-2">{r.need}{r.urgent > 1 ? ` ${fill(p.allMore, { n: r.urgent - 1 })}` : ''}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
          <div>
            <p className="fleet-headline" data-testid="fleet-headline" role="status">{headline(f, p)}</p>
            <p className="mt-1.5 text-xs text-ink-3">{p.allFoot}</p>
          </div>
        </div>
      </div>
    </div>
  )
}
