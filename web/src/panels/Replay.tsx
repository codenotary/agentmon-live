import * as Dialog from '@radix-ui/react-dialog'
import { Clapperboard, Pause, Play, RotateCcw, X } from 'lucide-react'
import { memo, useEffect, useMemo, useState } from 'react'

import type { WebSnapshot } from '../../../types/index'
import { agentNames, callText, callTime, dur, time, whoOf } from '../format.ts'
import { labelsOf } from '../labels.ts'
import { canReplay, clockMap, frameAt, isRetry, replayOf, stopsOf, textOf, turnNumber, workOf, type Moment, type ReplayData, type Result } from '../replay.ts'
import { replayLabels } from '../replayLabels.ts'
import { set } from '../store.ts'
import { xOf } from '../waterfall.ts'
import { Desk } from './Desk.tsx'
import './replay.css'

// Keep the original snapshot reference while the live store receives replacements.
export const Replay = memo(function Replay({ s, turn: first }: { s: WebSnapshot; turn?: number }) {
  const turns = useMemo(() => s.turns.map((_, i) => i).filter(i => canReplay(s, i)).reverse(), [s])
  const [turn, choose] = useState(first ?? turns[0]!)
  const data = useMemo(() => replayOf(s, turn), [s, turn])
  return data ? <Player key={turn} data={data} s={s} turn={turn} turns={turns} choose={choose} /> : null
})

function Player({ s, data, turn, turns, choose }: { s: WebSnapshot; data: ReplayData; turn: number; turns: number[]; choose: (index: number) => void }) {
  const { from, to, events, source, clock, duration, bars } = data
  const l = labelsOf(s)
  const p = l.page
  const t = replayLabels(s.lang)
  const [position, setPosition] = useState(duration)
  const [selected, select] = useState<number>()
  const [playing, play] = useState(false)
  const [short, highlights] = useState(true)
  const [speed, rate] = useState(1)
  const limit = short ? duration : to - from
  const at = short ? clockMap(position, clock, source) : from + position
  const positionOf = (value: number) => short ? clockMap(value, source, clock) : value - from
  const number = (i: number) => turnNumber(s, i)
  function changeMode(next: boolean) {
    if (next === short) return
    setPosition(next ? clockMap(at, source, clock) : at - from)
    highlights(next)
  }
  const stops = useMemo(() => short ? data.stops : stopsOf(bars, value => value - from), [data, short])
  const lanes = useMemo(() => {
    const names = agentNames(s.agents)
    const rows = new Map<string, { name: string; items: typeof bars }>()
    for (const bar of bars) {
      const id = bar.call.agentId ?? ''
      const row = rows.get(id) ?? { name: whoOf(bar.call, names), items: [] }
      row.items.push(bar)
      rows.set(id, row)
    }
    return [...rows.values()]
  }, [bars, s])
  useEffect(() => {
    if (!playing) return
    const pause = () => { if (document.hidden) play(false) }
    document.addEventListener('visibilitychange', pause)
    let last = performance.now()
    const timer = window.setInterval(() => {
      const now = performance.now()
      const elapsed = (now - last) * speed
      last = now
      setPosition(prev => Math.min(limit, prev + elapsed))
    }, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 250 : 50)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', pause)
    }
  }, [playing, limit, speed])
  useEffect(() => { if (position >= limit) play(false) }, [position, limit])

  function seek(next: number, index?: number) {
    play(false)
    select(index)
    setPosition(positionOf(next))
  }
  function drag(next: number) {
    play(false)
    select(undefined)
    setPosition(Math.min(limit, next))
  }
  function toggle() {
    if (at === to) setPosition(0)
    select(undefined)
    play(!playing)
  }
  const frame = frameAt(data, at)
  const index = selected ?? frame.index
  const event = events[index]
  const keyEvents = useMemo(() => events.map((e, i) => ({ e, i })).filter(({ e }) => e.critical || e.kind === 'gate').slice(-4), [events])
  // The lanes follow the play time, so a short call that Highlights slows down is as wide as it is long to watch.
  const x = (value: number) => xOf(positionOf(value), 0, limit)
  const state = (result: Result) => result === 'denied' ? t.denied : result === 'empty' ? t.empty : result === 'stale' ? p.editsAfterGreen : l.result[result] ?? result
  function title(e: Moment) {
    if (e.kind === 'gate') return e.gate.ok ? p.gatePassed : e.gate.isSent ? p.gateSent : p.gateOpen
    return ('call' in e && !e.isTest ? e.call.tool : l.check[e.kind === 'check' ? e.check.kind : 'test'] ?? 'tests') + ' · ' + state(e.result)
  }
  function headline(e: Moment) {
    if (e.kind === 'start' && e.result === 'running') {
      if (isRetry(events, e)) return at === to ? t.open : t.retry
      if (at === to) return e.call.tool + ' · ' + p.runningThen
      if (workOf(e.call) === 'agent') return t.delegated
    }
    if ('call' in e && (e.result === 'running' || e.result === 'ok')) return e.call.label && workOf(e.call) !== 'edit' ? e.call.label : e.call.tool + ' · ' + callText(e.call)
    if (e.kind === 'check' && e.check.kind === 'test' && e.result === 'failed') return p.lastTestFailed
    return title(e)
  }
  const detail = event && ('call' in event ? [event.call.who, textOf(event.call), event.kind === 'finish' && callTime(event.call.ms), event.kind === 'finish' && workOf(event.call) === 'shell' && event.call.files?.length && `${t.edits}: ${event.call.files.map(f => f.split('/').pop()).join(', ')}`, event.kind === 'finish' && event.call.error]
    : event.kind === 'gate' ? [event.gate.at > to && time(event.gate.at), event.gate.text, event.gate.score !== undefined && p.attention + ' ' + event.gate.score + '/100']
    : [event.check.who, event.check.command, time(event.check.at)])
  const PlayIcon = playing ? Pause : at === to ? RotateCcw : Play
  return <Dialog.Root open onOpenChange={open => { if (!open) set({ replay: undefined }) }}>
    <Dialog.Portal>
      <Dialog.Overlay className="overlay" />
      <Dialog.Content className="replay" data-testid="replay">
        <header>
          <Clapperboard size={19} />
          <Dialog.Title>{t.title}</Dialog.Title>
          <Dialog.Description>{t.partial}</Dialog.Description>
          <select aria-label={p.turn} value={turn} onChange={e => choose(Number(e.target.value))}>
            {turns.map(i => <option key={i} value={i}>{p.turn} {number(i)} · {time(s.turns[i]!.startedAt)}</option>)}
          </select>
          <Dialog.Close aria-label={p.dismiss}><X size={18} /></Dialog.Close>
        </header>
        <section className="rp-stage">
          <div className="rp-meta"><span>{time(at)}</span><span>{p.calls} {frame.started}/{bars.length}</span>
            <span>{t.edits} {frame.edits}</span><span>{p.failuresWord} {frame.failures}</span><span>{dur(at - from)} / {dur(to - from)}</span></div>
          <h2 data-tone={event?.result}>{event ? headline(event) : p.turn + ' ' + number(turn)}</h2>
          <div className="rp-detail">{detail?.filter(Boolean).join(' · ')}</div>
          <Desk s={s} data={data} stops={stops} at={at} position={position} positionOf={positionOf} speed={speed} l={l} t={t} state={state} />
          {keyEvents.length > 0 && <div className="rp-beats">
            {keyEvents.map(({ e, i }) => <button key={i} data-tone={e.result} aria-pressed={index === i} onClick={() => seek(e.at, i)}>
              <span>{e.kind === 'gate' && e.gate.at > to ? time(e.gate.at) : dur(e.at - from)}</span>{title(e)}{e.kind === 'gate' && e.gate.score !== undefined && ' · ' + e.gate.score + '/100'}
            </button>)}
          </div>}
          <div className="rp-lanes">
            {lanes.map(({ name, items }, i) => <div className="rp-row" key={i}>
              <span title={name}>{name}</span>
              <div className="rp-track">
                {items.map(b => <button key={b.call.id} aria-label={b.call.tool + ' ' + time(b.call.at)} title={b.call.tool + ' · ' + time(b.call.at)}
                  data-tone={at >= b.knownAt ? b.result : 'running'} data-future={b.call.at > at}
                  style={{ left: `${x(b.call.at)}%`, width: `${x(b.end) - x(b.call.at)}%` }}
                  onClick={() => seek(b.call.at, events.findIndex(e => e.kind === 'start' && e.call === b.call))} />)}
                <i style={{ left: `${position / limit * 100}%` }} />
              </div>
            </div>)}
            <div className="rp-row"><span>{p.events}</span><div className="rp-track rp-marks">
              {events.map((e, i) => e.kind === 'gate' || e.kind === 'check' || e.critical ?
                <button key={i} title={title(e)} aria-label={title(e) + ' ' + time(e.at)} data-tone={e.result} style={{ left: `${x(e.at)}%` }} onClick={() => seek(e.at, i)} /> : null)}
              <i style={{ left: `${position / limit * 100}%` }} />
            </div></div>
          </div>
          <input aria-label={p.duration} type="range" min={0} max={Math.ceil(limit)} value={Math.round(position)} aria-valuetext={time(at)} onChange={e => drag(e.target.valueAsNumber)} />
          <div className="rp-controls">
            <button onClick={toggle}><PlayIcon size={15} />{playing ? t.pause : t.play}</button>
            <button aria-pressed={short} onClick={() => changeMode(true)}>{t.highlights} · {dur(duration)}</button>
            <button aria-pressed={!short} onClick={() => changeMode(false)}>{t.full}</button>
            <select aria-label={t.speed} value={speed} onChange={e => rate(Number(e.target.value))}>{[0.5, 1, 2, 4, 8].map(n => <option key={n} value={n}>{n}×</option>)}</select>
          </div>
        </section>
        <footer>
          <label>{t.evidence}
            <select value={index} onChange={e => { const i = Number(e.target.value); seek(events[i]!.at, i) }}>
              <option value={-1} disabled>{p.events}</option>
              {events.map((e, i) => <option key={i} value={i}>{time(e.kind === 'gate' ? e.gate.at : e.at)} · {title(e)} · {'call' in e ? e.call.who : e.kind === 'check' ? e.check.who : ''}</option>)}
            </select>
          </label>
          <button onClick={() => seek(to)}>{to === s.now ? t.cutoff : t.cut} ↗</button>
          {to === s.now && <span style={{ visibility: at === to ? 'visible' : 'hidden' }}>{s.usage.credits !== undefined ? p.credits + ' ' + s.usage.credits : s.usage.usd > 0 ? p.cost + ' $' + s.usage.usd.toFixed(2) : null}{s.usage.ctxPct !== undefined && ' · ' + p.context + ' ' + s.usage.ctxPct + '%'}</span>}
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
