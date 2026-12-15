import * as Dialog from '@radix-ui/react-dialog'
import { Clapperboard, Pause, Play, RotateCcw, X } from 'lucide-react'
import { memo, useEffect, useMemo, useState } from 'react'

import type { WebSnapshot } from '../../../types/index'
import { agentNames, callTime, dur, time, whoOf } from '../format.ts'
import { labelsOf } from '../labels.ts'
import { canReplay, clockMap, frameAt, isRetry, replayOf, type Moment, type ReplayData } from '../replay.ts'
import { replayLabels } from '../replayLabels.ts'
import { set } from '../store.ts'
import { xOf } from '../waterfall.ts'
import './replay.css'

// Keep the original snapshot reference while the live store receives replacements.
export const Replay = memo(function Replay({ s }: { s: WebSnapshot }) {
  const turns = useMemo(() => s.turns.map((_, i) => i).filter(i => canReplay(s, i)).reverse(), [s])
  const [turn, choose] = useState(turns[0]!)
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
  const number = (i: number) => s.turnCount - s.turns.length + i + 1
  function changeMode(next: boolean) {
    if (next === short) return
    setPosition(next ? clockMap(at, source, clock) : at - from)
    highlights(next)
  }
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
    setPosition(short ? clockMap(next, source, clock) : next - from)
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
  const x = (value: number) => xOf(value, from, to) + '%'
  const state = (e: Moment) => e.result === 'denied' ? t.denied : e.result === 'empty' ? t.empty : e.result === 'stale' ? p.editsAfterGreen : l.result[e.result] ?? e.result
  function title(e: Moment) {
    if (e.kind === 'gate') return e.gate.ok ? p.gatePassed : e.gate.isSent ? p.gateSent : p.gateOpen
    return ('call' in e ? e.call.tool : l.check[e.check.kind] ?? e.check.kind) + ' · ' + state(e)
  }
  function headline(e: Moment) {
    if (e.kind === 'start' && e.result === 'running') {
      if (isRetry(events, e)) return at === to ? t.open : t.retry
      if (at === to) return e.call.tool + ' · ' + p.runningThen
      if (/^(Agent|Task)$/.test(e.call.tool)) return t.delegated
    }
    if (e.kind === 'finish' && e.result === 'ok' && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(e.call.tool)) return t.changed
    if (e.kind === 'check' && e.check.kind === 'test' && e.result === 'failed') return p.lastTestFailed
    return title(e)
  }
  const detail = event && ('call' in event ? [event.call.who, event.call.what, event.kind === 'finish' && callTime(event.call.ms), event.kind === 'finish' && event.call.error]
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
                  style={{ left: x(b.call.at), width: x(from + b.end - b.call.at) }}
                  onClick={() => seek(b.call.at, events.findIndex(e => e.kind === 'start' && e.call === b.call))} />)}
                <i style={{ left: x(at) }} />
              </div>
            </div>)}
            <div className="rp-row"><span>{p.events}</span><div className="rp-track rp-marks">
              {events.map((e, i) => e.kind === 'gate' || e.kind === 'check' || e.critical ?
                <button key={i} title={title(e)} aria-label={title(e) + ' ' + time(e.at)} data-tone={e.result} style={{ left: x(e.at) }} onClick={() => seek(e.at, i)} /> : null)}
              <i style={{ left: x(at) }} />
            </div></div>
          </div>
          <input aria-label={p.duration} type="range" min={from} max={to} value={Math.round(at)} aria-valuetext={time(at)} onChange={e => seek(e.target.valueAsNumber)} />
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
