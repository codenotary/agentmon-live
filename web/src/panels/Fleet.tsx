import NumberFlow from '@number-flow/react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import type { Tone } from '../format.ts'
import { dur, time, usdText } from '../format.ts'
import { fleetOf, peakOf, pushSample, rateOf, sharesOf, tickerOf, type Fleet as FleetData, type FleetState, type Sample, type TickerItem } from '../fleet.ts'
import { bandTone, fill, paceOf } from '../kpi.ts'
import type { Page } from '../labels.ts'
import { openSession, useStore, useTick } from '../store.ts'
import { toneVar } from '../ui/Pill.tsx'
import { Sparkline } from '../ui/Sparkline.tsx'
import { FleetSonar } from './FleetSonar.tsx'

const COST_ROWS = 6
const NEED_ROWS = 5
const RUN_ROWS = 6
// The page keeps half an hour of what it saw, one sample every few seconds.
const SAMPLE_MS = 5000
const SAMPLES = 360
const PANEL_MS = 11_000
const TICKER_MS = 7000

const stateWords = (p: Page): Record<FleetState, string> => ({ waiting: p.allWaiting, active: p.live, idle: p.idle, silent: p.noSignal })
const hhmm = (at: number) => time(at).slice(0, 5)

function Clock({ lang, resetsAt, p }: { lang: string; resetsAt?: number; p: Page }) {
  useTick()
  const now = Date.now()
  return (
    <div className="fleet-clock" data-testid="fleet-clock">
      <b>{time(now)}</b>
      <span>{new Date(now).toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
      {resetsAt && resetsAt > now ? <span className="hidden md:inline">{fill(p.allResets, { t: hhmm(resetsAt) })}</span> : null}
    </div>
  )
}

function Hero({ label, note, tone, isFirst, children, after }: { label: string; note?: ReactNode; tone?: 'signal'; isFirst?: boolean; children: ReactNode; after?: ReactNode }) {
  return (
    <div className={`fleet-hero ${isFirst ? 'first' : ''}`}>
      <span className="fleet-label">{label}</span>
      <span className={`fleet-number ${tone ?? ''}`}>{children}</span>
      {note ? <span className="fleet-note">{note}</span> : null}
      {after}
    </div>
  )
}

// Half a circle with a needle that settles and trembles, like a meter: the zones say where a value turns bad.
const ANGLE = (pct: number) => -90 + (Math.max(0, Math.min(100, pct)) / 100) * 180
function Dial({ label, pct, zones, note, tick }: { label: string; pct?: number; zones: readonly { to: number; tone: Tone }[]; note?: string; tick?: number }) {
  const arc = (from: number, to: number) => {
    const at = (v: number) => {
      const a = (ANGLE(v) * Math.PI) / 180
      return `${50 + Math.sin(a) * 40},${52 - Math.cos(a) * 40}`
    }
    return `M${at(from)} A40,40 0 0 1 ${at(to)}`
  }
  return (
    <figure className="fleet-dial" role="img" aria-label={`${label}: ${pct === undefined ? '—' : `${Math.round(pct)}%`}${note ? `, ${note}` : ''}`}>
      <svg viewBox="0 0 100 60" aria-hidden>
        {zones.map((z, i) => <path key={i} d={arc(zones[i - 1]?.to ?? 0, z.to)} stroke={toneVar(z.tone)} className="fleet-dial-zone" />)}
        {tick === undefined ? null : <line x1="50" y1="8" x2="50" y2="16" className="fleet-dial-tick" style={{ transform: `rotate(${ANGLE(tick)}deg)` }} />}
        {pct === undefined ? null : (
          <g className="fleet-needle" style={{ transform: `rotate(${ANGLE(pct)}deg)` }}>
            <g className="pin-wobble"><line x1="50" y1="52" x2="50" y2="17" /></g>
          </g>
        )}
        <circle cx="50" cy="52" r="4" className="fleet-dial-hub" />
      </svg>
      <figcaption>
        <b className="block font-display text-[28px] leading-none text-heading tabular-nums">{pct === undefined ? '—' : <NumberFlow value={Math.round(pct)} suffix="%" />}</b>
        <span className="fleet-label">{label}</span>
        {note ? <span className="block text-xs text-ink-3">{note}</span> : null}
      </figcaption>
    </figure>
  )
}

function Bars({ rows, empty }: { rows: { id: string; name: string; pct: number; mark?: number; value: string; tone?: Tone; open?: boolean }[]; empty: string }) {
  if (rows.length === 0) return <p className="text-ink-3">{empty}</p>
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map(r => (
        <li key={r.id}>
          <button type="button" className="fleet-bar-row" onClick={() => openSession(r.id)} title={r.name}>
            <span className="truncate font-bold text-heading">{r.name}</span>
            <span className="fleet-cost">
              <i style={{ width: `${Math.max(2, Math.min(100, r.pct))}%`, background: r.tone ? toneVar(r.tone) : undefined }} />
              {r.mark === undefined ? null : <em style={{ left: `${Math.min(100, r.mark)}%` }} />}
            </span>
            <span className="font-bold text-heading tabular-nums">{r.value}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

// Panels that take turns, like a broadcast; pointing at one, or choosing a dot, holds it, and letting go goes on from where it was, as the progress line does.
function Pager({ panels, label }: { panels: { key: string; title: string; note?: string; body: ReactNode }[]; label: (n: number) => string }) {
  const [at, setAt] = useState(0)
  const [isHeld, setHeld] = useState(false)
  const [round, setRound] = useState(0)
  const left = useRef(PANEL_MS)
  useEffect(() => {
    left.current = PANEL_MS
  }, [round])
  useEffect(() => {
    if (isHeld || panels.length < 2) return
    const started = Date.now()
    const timer = setTimeout(() => {
      setAt(i => (i + 1) % panels.length)
      setRound(n => n + 1)
    }, left.current)
    return () => {
      clearTimeout(timer)
      left.current = Math.max(0, left.current - (Date.now() - started))
    }
  }, [isHeld, panels.length, round])
  const index = at % Math.max(1, panels.length)
  const panel = panels[index]
  if (!panel) return null
  return (
    <section className="fleet-pager" data-testid="fleet-pager" onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <header className="flex items-center gap-3">
        <h2 className="fleet-subhead">{panel.title}</h2>
        <span className="ml-auto flex" role="tablist">
          {panels.map((x, i) => (
            <button key={x.key} type="button" role="tab" aria-selected={i === index} aria-label={label(i + 1)} className="fleet-dot-button" onClick={() => {
              setAt(i)
              setRound(n => n + 1)
            }} />
          ))}
        </span>
      </header>
      <div key={`${panel.key}-${round}`} className="fleet-panel" data-panel={panel.key}>
        {panel.body}
        {panel.note ? <p className="mt-3 text-xs text-ink-3">{panel.note}</p> : null}
      </div>
      <i key={`progress-${round}`} className="fleet-progress" data-held={isHeld || panels.length < 2 || undefined} style={{ animationDuration: `${PANEL_MS}ms` }} aria-hidden />
    </section>
  )
}

// The line along the bottom: the headline, then the newest items across the sessions, one after another. An item keeps its slot to the end, whatever comes meanwhile; the headline stays current.
const HEAD_KEY = 'head'
function Ticker({ head, items }: { head: string; items: readonly TickerItem[] }) {
  const [held, setHeld] = useState<TickerItem>({ key: HEAD_KEY, text: head })
  const latest = useRef(items)
  latest.current = items
  useEffect(() => {
    const timer = setTimeout(() => {
      const list = latest.current
      const at = held.key === HEAD_KEY ? -1 : list.findIndex(x => x.key === held.key)
      // A newer item than the one shown starts the round again from the newest.
      setHeld(list[at + 1] ?? { key: HEAD_KEY, text: '' })
    }, TICKER_MS)
    return () => clearTimeout(timer)
  }, [held])
  const line = held.key === HEAD_KEY ? { key: HEAD_KEY, text: head } : held
  return (
    <footer className="fleet-ticker">
      <p key={line.key} className="fleet-ticker-line" data-tone={line.tone} data-testid="fleet-headline" role="status">
        {line.at === undefined ? null : <b className="tabular-nums">{hhmm(line.at)}</b>}
        {line.who ? <span className="flex-none opacity-75">{line.who}</span> : null}
        <span className="truncate">{line.text}</span>
      </p>
      <span className="hidden flex-none text-xs opacity-70 sm:inline">AgentMon Live</span>
    </footer>
  )
}

function headline(f: FleetData, p: Page): string {
  const { kind, row } = f.head
  if (kind === 'waits' && row) return fill(p.allHeadWaits, { name: row.name, what: row.doing || p.allWaiting })
  if (kind === 'look' && row) return fill(p.allHeadLook, { name: row.name, what: row.need ?? '' })
  return kind === 'working' ? fill(p.allHeadWorking, { n: f.counts.active }) : p.allHeadIdle
}

// Every session on one page: a sonar on the left, a few large figures on the right. A click on a session opens its own view.
export function Fleet({ p, lang }: { p: Page; lang: string }) {
  const sessions = useStore(st => st.sessions)
  const silent = useStore(st => st.silent)
  const isDown = useStore(st => st.isDown)
  const events = useStore(st => st.events)
  const tick = useTick()
  // With the server gone, no session's state can be trusted.
  const f = useMemo(() => fleetOf(sessions, isDown ? new Set(sessions.keys()) : silent), [sessions, silent, isDown])
  const words = useMemo(() => stateWords(p), [p])
  const shares = sharesOf(f.counts)

  // What the page saw over time: kept here, so it starts when the page opens.
  // shortcut: the history lives in this tab only, so a reload starts the spend rate and the peak afresh; keep it on the server if people want it across reloads.
  const samples = useRef<Sample[]>([])
  const latest = useRef(f)
  latest.current = f
  useEffect(() => {
    const at = Date.now()
    const last = samples.current.at(-1)
    if (last && at - last.at < SAMPLE_MS) return
    const fl = latest.current
    samples.current = pushSample(samples.current, { at, usd: Object.fromEntries(fl.rows.filter(r => !r.isOld).map(r => [r.id, r.usd])), waiting: fl.counts.waiting }, SAMPLES)
  }, [tick])
  const rate = rateOf(samples.current)
  const peak = peakOf(samples.current)
  const waitLine = samples.current.map(s => s.waiting)
  const usdLine = samples.current.map(s => Object.values(s.usd).reduce((a, b) => a + b, 0))

  const now = Date.now()
  const pace = paceOf('five_hour', f.quotaResetsAt, now)
  const fullest = f.rows.filter(r => r.ctxPct !== undefined && r.state !== 'silent').sort((a, b) => (b.ctxPct ?? 0) - (a.ctxPct ?? 0))[0]
  const costs = f.rows.filter(r => r.usd > 0).sort((a, b) => b.usd - a.usd).slice(0, COST_ROWS)
  const top = costs[0]?.usd ?? 0
  const contexts = f.rows.filter(r => r.ctxPct !== undefined && r.state !== 'silent').sort((a, b) => (b.ctxPct ?? 0) - (a.ctxPct ?? 0)).slice(0, COST_ROWS)
  const needs = f.rows.filter(r => r.need !== undefined).slice(0, NEED_ROWS)
  const running = f.running.slice(0, RUN_ROWS)
  const agents = f.rows.reduce((n, r) => n + r.agents, 0)

  const panels = [
    {
      key: 'dials',
      title: p.allDials,
      body: (
        <div className="grid grid-cols-3 gap-2">
          <Dial label={p.quota5h} pct={f.quotaPct} tick={pace} zones={[{ to: 70, tone: 'good' }, { to: 90, tone: 'warn' }, { to: 100, tone: 'bad' }]} note={f.quotaResetsAt ? fill(p.allResets, { t: hhmm(f.quotaResetsAt) }) : undefined} />
          <Dial label={p.cacheHit} pct={f.cachePct} zones={[{ to: 50, tone: 'bad' }, { to: 80, tone: 'warn' }, { to: 100, tone: 'good' }]} />
          <Dial label={p.allFullest} pct={fullest?.ctxPct} tick={fullest?.compactAt} zones={[{ to: 60, tone: 'good' }, { to: 85, tone: 'warn' }, { to: 100, tone: 'bad' }]} note={fullest?.name} />
        </div>
      ),
    },
    { key: 'cost', title: p.allCost, body: <Bars empty={p.none} rows={costs.map(r => ({ id: r.id, name: r.name, pct: top > 0 ? (r.usd / top) * 100 : 0, value: usdText(r.usd) }))} /> },
    { key: 'context', title: p.allContextBy, note: p.allContextNote, body: <Bars empty={p.none} rows={contexts.map(r => ({ id: r.id, name: r.name, pct: r.ctxPct ?? 0, mark: r.compactAt, value: `${Math.round(r.ctxPct ?? 0)}%`, tone: bandTone(r.ctxPct ?? 0, 60, 85) }))} /> },
    {
      key: 'running',
      title: p.allRunning,
      body: running.length === 0 ? <p className="text-ink-3">{p.none}</p> : (
        <ul className="flex flex-col gap-2">
          {running.map(c => (
            <li key={c.id}>
              <button type="button" className="fleet-run" onClick={() => openSession(c.session)}>
                <i className={`fleet-run-dot ${c.isAgent ? 'agent' : ''}`} aria-hidden />
                <span className="min-w-0 truncate"><b className="text-heading">{c.name}</b> <span className="text-ink-2">{c.what}</span></span>
                <span className="tabular-nums text-ink-3">{dur(Math.max(0, now - c.startedAt))}</span>
              </button>
            </li>
          ))}
        </ul>
      ),
    },
    {
      key: 'needs',
      title: p.needsAttention,
      body: needs.length === 0 ? <p className="text-ink-3">{p.allNothing}</p> : (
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
      ),
    },
  ]

  return (
    <div className="fleet fade-in" data-testid="fleet">
      <header className="fleet-head">
        <span className="fleet-live" data-down={isDown || undefined}><i aria-hidden />{isDown ? p.noSignal : p.allLive}</span>
        <h1 className="fleet-title">{p.allSessions}</h1>
        <Clock lang={lang} resetsAt={f.quotaResetsAt} p={p} />
      </header>
      <div className="fleet-grid">
        <FleetSonar fleet={f} sessions={sessions} p={p} words={words} isStill={isDown} onOpen={openSession} />
        <div className="flex min-w-0 flex-col gap-6">
          <div className="fleet-heroes">
            <Hero label={p.allWorking} note={fill(p.allListed, { n: f.rows.length })} isFirst><NumberFlow value={f.counts.active} /></Hero>
            <Hero
              label={p.allWaiting}
              tone={f.counts.waiting > 0 ? 'signal' : undefined}
              note={f.longestWaitMs === undefined ? (f.counts.waiting > 0 ? undefined : p.allNoneWaiting) : fill(p.allLongest, { t: dur(f.longestWaitMs) })}
              after={waitLine.length > 1 && peak && peak.n > 0 ? (
                <span className="mt-1 block max-w-40">
                  <Sparkline points={waitLine} label={p.allWaiting} className="h-6 w-full" />
                  <span className="text-[11px] text-ink-3">{fill(p.allPeak, { n: peak.n, t: hhmm(peak.at) })}</span>
                </span>
              ) : null}
            >
              <NumberFlow value={f.counts.waiting} />
            </Hero>
            <Hero
              label={p.allSpent}
              note={rate === undefined ? (f.quotaPct === undefined ? undefined : `${p.quota5h} ${Math.round(f.quotaPct)}%`) : fill(p.allRate, { usd: usdText(rate) })}
              after={usdLine.length > 1 ? <Sparkline points={usdLine} label={p.allSpent} className="mt-1 h-6 w-full max-w-40" /> : null}
            >
              <NumberFlow value={f.usd} locales="en-US" format={{ style: 'currency', currency: 'USD' }} />
            </Hero>
          </div>
          <section>
            <h2 className="fleet-subhead mb-2">{p.allDoing}</h2>
            <div className="fleet-bar" data-testid="fleet-bar">
              {shares.map(x => <span key={x.state} className="fleet-seg" data-state={x.state} style={{ width: `${x.pct}%` }}><span className="truncate">{words[x.state]}</span> <b>{x.n}</b></span>)}
            </div>
            <p className="mt-2 text-xs text-ink-3">{fill(p.allRunningNote, { calls: f.running.length, agents })}</p>
          </section>
          <Pager panels={panels} label={n => fill(p.allPager, { n })} />
        </div>
      </div>
      <Ticker head={headline(f, p)} items={tickerOf(f.rows, events, now)} />
      <p className="-mt-3 text-xs text-ink-3">{p.allFoot}</p>
    </div>
  )
}
