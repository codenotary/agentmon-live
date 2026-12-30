import NumberFlow from '@number-flow/react'
import { Volume2, VolumeX } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { dur, time, usdText } from '../format.ts'
import { activityOf, fleetOf, lookOf, mixOf, nameOf, routesOf, paceWord, pushSample, rateOf, tickerOf, type Fleet as FleetData, type Look, type Pace, type Sample, type TickerItem, type WorkKind } from '../fleet.ts'
import { fill } from '../kpi.ts'
import type { Page } from '../labels.ts'
import { cuesOf, newHeard, Player } from '../sound.ts'
import { openSession, useStore, useTick } from '../store.ts'
import { FleetFlow } from './FleetFlow.tsx'

// The page keeps half an hour of what it saw, one sample every few seconds.
const SAMPLE_MS = 5000
const SAMPLES = 360
const TICKER_MS = 7000
const SOUND_KEY = 'agentmon-live-sound'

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

// Money that runs like a meter: from what it showed toward each new total, at an even pace over the time a snapshot takes to come, never past the true sum.
const RUN_MS = 5000
function RunningUsd({ value, testId }: { value: number; testId?: string }) {
  const out = useRef<HTMLSpanElement>(null)
  const move = useRef({ from: value, to: value, start: 0 })
  useEffect(() => {
    const m = move.current
    const shown = m.start ? m.from + (m.to - m.from) * Math.min(1, (performance.now() - m.start) / RUN_MS) : value
    move.current = { from: Math.min(shown, value), to: value, start: performance.now() }
  }, [value])
  useEffect(() => {
    let frame = 0
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const draw = () => {
      const m = move.current
      const shown = still ? m.to : m.from + (m.to - m.from) * Math.min(1, (performance.now() - m.start) / RUN_MS)
      if (out.current) out.current.textContent = usdText(shown)
      frame = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [])
  return <span ref={out} className="tabular-nums" data-testid={testId}>{usdText(value)}</span>
}

// A line of the last minutes under a large figure, its newest point breathing at the end.
function Line({ points, tone, label }: { points: readonly number[]; tone: 'work' | 'alarm'; label: string }) {
  if (points.length < 2) return <span className="fleet-line" aria-hidden />
  const top = Math.max(1, ...points)
  const x = (i: number) => (i / (points.length - 1)) * 100
  const y = (v: number) => 31 - (v / top) * 27
  return (
    <span className="fleet-line" data-tone={tone} role="img" aria-label={`${label}: ${points.join(', ')}`}>
      <svg viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden>
        <polyline points={points.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
      </svg>
      <i style={{ top: `${(y(points.at(-1)!) / 34) * 100}%` }} aria-hidden />
    </span>
  )
}


const KIND_ORDER: readonly WorkKind[] = ['shell', 'edit', 'read', 'agent', 'web', 'mcp', 'other']
const LIST_ROWS = 8
// Narrower than this, a part of the bar has no room for its name below; its title still names it.
const MIX_NAMED_PCT = 7

function headline(f: FleetData, p: Page): string {
  const { kind, row } = f.head
  if (kind === 'waits' && row) return fill(p.allHeadWaits, { name: row.name, what: row.doing || p.allWaiting })
  if (kind === 'look' && row) return fill(p.allHeadLook, { name: row.name, what: row.need ?? '' })
  return kind === 'working' ? fill(p.allHeadWorking, { n: f.counts.active }) : p.allHeadIdle
}

// Every session on one page: a flow map on the left, a few large figures and the sessions on the right. A click on the map opens a session; in the list it picks one, and a double click opens it.
export function Fleet({ p, lang }: { p: Page; lang: string }) {
  const sessions = useStore(st => st.sessions)
  const silent = useStore(st => st.silent)
  const isDown = useStore(st => st.isDown)
  const events = useStore(st => st.events)
  const tick = useTick()
  // With the server gone, no session's state can be trusted.
  const f = useMemo(() => fleetOf(sessions, isDown ? new Set(sessions.keys()) : silent), [sessions, silent, isDown])
  const quiet = isDown ? new Set(sessions.keys()) : silent
  // Whole minutes: a new one starts the chart, so it moves on the minute, not each second.
  const minute = Math.floor(Date.now() / 60_000)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const activity = useMemo(() => activityOf(sessions, quiet, (minute + 1) * 60_000), [sessions, quiet, minute])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const mix = useMemo(() => mixOf(sessions, quiet, Date.now()), [sessions, quiet, minute])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const routes = useMemo(() => routesOf(sessions, quiet, Date.now()), [sessions, quiet, minute])
  const full = activity.calls.slice(0, -1)
  const lastMinute = full.at(-1) ?? 0
  const paceIs = paceWord(activity.calls)
  const paceText: Record<Pace, string> = { busy: p.allPaceBusy, normal: p.allPaceNormal, quiet: p.allPaceQuiet }
  const kindText = useMemo((): Record<WorkKind, string> => ({ shell: p.allKindShell, edit: p.allKindEdit, read: p.allKindRead, agent: p.allKindAgent, web: p.allKindWeb, mcp: p.allKindMcp, other: p.allKindOther }), [p])
  const lookText = useMemo((): Record<Look, string> => ({ work: p.live, wait: p.allWaiting, look: p.allStopLook, idle: p.idle, off: p.noSignal }), [p])

  // What the page saw over time: kept here, so it starts when the page opens.
  // shortcut: the history lives in this tab only, so a reload starts the spend rate and the waiting line afresh; keep it on the server if people want it across reloads.
  const samples = useRef<Sample[]>([])
  const latest = useRef(f)
  latest.current = f
  useEffect(() => {
    const at = Date.now()
    const last = samples.current.at(-1)
    if (last && at - last.at < SAMPLE_MS) return
    const fl = latest.current
    samples.current = pushSample(samples.current, { at, usd: Object.fromEntries(fl.rows.filter(r => !r.isOld).map(r => [r.id, r.usd])), waiting: fl.counts.waiting + fl.rows.filter(r => r.state !== 'waiting' && r.need !== undefined).length }, SAMPLES)
  }, [tick])
  const rate = rateOf(samples.current)
  const needLine = samples.current.map(s => s.waiting)
  const toLook = f.rows.filter(r => r.state !== 'waiting' && r.state !== 'silent' && r.need !== undefined).length
  const needs = f.counts.waiting + toLook

  // The session the detail below the list shows: the one picked, else the first that waits or needs a look, else the first.
  const [picked, setPicked] = useState<string>()
  const list = f.rows.filter(r => !r.isOld).slice(0, LIST_ROWS)
  const shown = f.rows.find(r => r.id === picked) ?? f.stops[0]?.row ?? list[0]
  const now = Date.now()

  // Sound, off until someone turns it on; the choice is kept in this browser.
  const [isSound, setSound] = useState(() => localStorage.getItem(SOUND_KEY) === 'on')
  const player = useRef<Player>(undefined)
  const heard = useRef(newHeard())
  useEffect(() => {
    if (!isSound) return
    const pl = new Player()
    pl.start()
    pl.hello()
    player.current = pl
    heard.current = newHeard()
    return () => {
      pl.stop()
      player.current = undefined
    }
  }, [isSound])
  useEffect(() => {
    if (!player.current) return
    const looks = new Map(f.rows.filter(r => !r.isOld).map(r => [r.id, lookOf(r)]))
    player.current.play(cuesOf(heard.current, sessions, quiet, looks))
    player.current.setHum(isDown ? 0 : lastMinute)
  }, [f, isSound]) // eslint-disable-line react-hooks/exhaustive-deps
  const toggleSound = () => {
    localStorage.setItem(SOUND_KEY, isSound ? 'off' : 'on')
    setSound(!isSound)
  }

  return (
    <div className="fleet fade-in" data-testid="fleet">
      <header className="fleet-head">
        <span className="fleet-live" data-down={isDown || undefined}><i aria-hidden />{isDown ? p.noSignal : p.allLive}</span>
        <h1 className="fleet-title">{p.allSessions}</h1>
        <button type="button" className="fleet-sound" data-testid="fleet-sound" aria-pressed={isSound} title={p.allSoundHint} onClick={toggleSound}>
          {isSound ? <Volume2 size={15} aria-hidden /> : <VolumeX size={15} aria-hidden />}
          <span>{isSound ? p.allSoundOn : p.allSoundOff}</span>
        </button>
        <Clock lang={lang} resetsAt={f.quotaResetsAt} p={p} />
      </header>
      <div className="fleet-grid">
        <FleetFlow fleet={f} routes={routes} p={p} kindText={kindText} lookText={lookText} picked={shown?.id} isStill={isDown} onOpen={openSession} />
        <div className="flex min-w-0 flex-col gap-7">
          <div className="fleet-stats">
            <div>
              <h2 className="fleet-label">{p.allCallsMin}{paceIs ? <i className="fleet-chip" data-tone={paceIs}>{paceText[paceIs]}</i> : null}</h2>
              <b className="fleet-big"><NumberFlow value={lastMinute} /></b>
              <span className="fleet-note">{fill(p.allCallsNote, { failed: mix.failed, pct: mix.agentPct })}</span>
              <Line points={full} tone="work" label={p.allCallsMin} />
            </div>
            <div>
              <h2 className="fleet-label">{p.needsAttention}</h2>
              <b className={`fleet-big ${needs > 0 ? 'alarm' : ''}`}><NumberFlow value={needs} /></b>
              <span className="fleet-note">{needs === 0 ? p.allNothing : fill(p.allNeedsNote, { w: f.counts.waiting, u: toLook })}{f.longestWaitMs === undefined ? '' : ` · ${fill(p.allLongest, { t: dur(f.longestWaitMs) })}`}</span>
              <Line points={needLine} tone="alarm" label={p.needsAttention} />
            </div>
          </div>
          <section>
            <header className="fleet-between"><h2 className="fleet-subhead">{p.allMix}</h2><span className="fleet-note">{p.allLast10}</span></header>
            <div className="fleet-mix" data-testid="fleet-bar">
              {mix.parts.length === 0 ? <span className="fleet-mix-empty">{p.allMixNone}</span> : [...mix.parts].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)).map(x => (
                <span key={x.kind} className="fleet-mix-part" data-kind={x.kind} style={{ flexGrow: Math.max(x.pct, 4) }} title={`${kindText[x.kind]} ${Math.round(x.pct)}%`}>
                  {x.pct >= 4 ? <b>{Math.round(x.pct)}%</b> : null}
                  {x.pct >= MIX_NAMED_PCT ? <span className="fleet-mix-below">{kindText[x.kind]}</span> : null}
                </span>
              ))}
            </div>
            {mix.calls ? <p className="mt-8 text-[13px] text-ink-2">{fill(p.allMixNote, { calls: mix.calls, sessions: mix.sessions, failed: mix.failed })}</p> : null}
          </section>
          <section>
            <header className="fleet-between">
              <h2 className="fleet-subhead">{p.allList}</h2>
              <span className="fleet-note tabular-nums">{p.allSpent} <b className="text-heading"><RunningUsd value={f.usd} testId="fleet-spent" /></b>{rate === undefined ? '' : ` · ${fill(p.allRate, { usd: usdText(rate) })}`}</span>
            </header>
            <ul className="fleet-list">
              {list.map(r => {
                const look = lookOf(r)
                return (
                  <li key={r.id}>
                    <button type="button" className="fleet-row" data-testid="fleet-row" aria-pressed={shown?.id === r.id} data-look={look} onClick={() => setPicked(r.id)} onDoubleClick={() => openSession(r.id)}>
                      <i className="fleet-row-dot" aria-hidden />
                      <span className="min-w-0">
                        <span className="block truncate text-heading">{nameOf(r)}</span>
                        <small className="block truncate text-ink-3">{r.model ? `${r.model} · ` : ''}<em>{look === 'wait' && r.waitMs !== undefined ? `${lookText[look]} ${dur(r.waitMs)}` : lookText[look]}</em>{r.agents ? ` · ${fill(p.allAgents, { n: r.agents })}` : ''}</small>
                      </span>
                      <RunningUsd value={r.usd} />
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
          {shown ? (
            <section key={shown.id} className="fleet-detail" data-look={lookOf(shown)} data-testid="fleet-detail" aria-live="polite">
              <strong>{shown.need ?? (shown.doing || lookText[lookOf(shown)])}</strong>
              <p>
                {nameOf(shown)}
                {shown.ctxPct === undefined ? '' : ` · ${p.context} ${Math.round(shown.ctxPct)}%`}
                {shown.urgent > 1 ? ` · ${fill(p.allMore, { n: shown.urgent - 1 })}` : ''}
              </p>
              <button type="button" className="fleet-open" onClick={() => openSession(shown.id)}>{p.allOpen} →</button>
            </section>
          ) : null}
        </div>
      </div>
      <Ticker head={headline(f, p)} items={tickerOf(f.rows, events, now)} />
      <p className="-mt-3 text-xs text-ink-3">{p.allFoot}</p>
    </div>
  )
}
