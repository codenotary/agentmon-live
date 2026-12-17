import type { WebSnapshot } from '../../types/index'
import { kindOfTool, type Look, type WorkKind } from './fleet.ts'

// The sound of All sessions: what to play is worked out here from the snapshots, the playing itself below, made in the browser with no files.

// What the page heard: a note for each new call, and a cue when a session starts to wait, gets an urgent item, or finishes its work.
export type Cue =
  | { type: 'call'; kind: WorkKind; isFailed: boolean; isAgent: boolean; at: number }
  | { type: 'wait' | 'look' | 'done'; session: string }

// What was heard before: each session's calls by id, and how each session looked.
export type Heard = { calls: Map<string, Set<string>>; looks: Map<string, Look> }
export const newHeard = (): Heard => ({ calls: new Map(), looks: new Map() })

// More notes than this from one snapshot would be noise; the newest are kept.
export const MAX_NOTES = 16

// The cues since the last snapshot. A session heard for the first time adds its calls to what was heard and plays none of them, so opening the page is quiet.
export function cuesOf(heard: Heard, sessions: ReadonlyMap<string, WebSnapshot>, silent: ReadonlySet<string>, looks: ReadonlyMap<string, Look>): Cue[] {
  const calls: Extract<Cue, { type: 'call' }>[] = []
  for (const [id, s] of sessions) {
    if (s.v !== 1 || silent.has(id) || !s.trace) continue
    const seen = heard.calls.get(id)
    const now = new Set(s.trace.map(c => c.id))
    if (seen) for (const c of s.trace) if (!seen.has(c.id)) calls.push({ type: 'call', kind: kindOfTool(c.tool), isFailed: Boolean(c.isFailed), isAgent: c.agentId !== undefined, at: c.at })
    heard.calls.set(id, now)
  }
  for (const id of heard.calls.keys()) if (!sessions.has(id)) heard.calls.delete(id)
  const moves: Cue[] = []
  for (const [id, look] of looks) {
    const was = heard.looks.get(id)
    heard.looks.set(id, look)
    if (was === undefined || was === look) continue
    if (look === 'wait') moves.push({ type: 'wait', session: id })
    else if (look === 'look') moves.push({ type: 'look', session: id })
    else if (was === 'work' && look === 'idle') moves.push({ type: 'done', session: id })
  }
  for (const id of heard.looks.keys()) if (!looks.has(id)) heard.looks.delete(id)
  const notes = calls.sort((a, b) => a.at - b.at).slice(-MAX_NOTES)
  return [...notes, ...moves]
}

// Each kind of tool on a note of one pentatonic scale, so a busy grid sounds like a tune, not a clatter.
export const NOTE: Record<WorkKind, number> = { other: 440, shell: 523.25, mcp: 587.33, edit: 659.25, read: 783.99, agent: 880, web: 1046.5 }

// How loud and bright the hum under the notes is, by calls a minute: near silent when nothing runs, fuller as the grid gets busy.
export function humOf(callsPerMinute: number): { gain: number; cutoff: number } {
  const busy = Math.min(1, Math.max(0, callsPerMinute) / 80)
  return { gain: callsPerMinute > 0 ? 0.03 + busy * 0.07 : 0, cutoff: 400 + busy * 1800 }
}

// The player: one audio graph, made on the first click (browsers allow sound only after one), a gentle limiter at the end.
export class Player {
  private ctx?: AudioContext
  private out?: GainNode
  private hum?: { gain: GainNode; filter: BiquadFilterNode }

  // Starts or resumes the sound; a page reloaded with sound on waits for the next click or key.
  start(): void {
    if (!this.ctx) {
      const ctx = new AudioContext()
      const limiter = ctx.createDynamicsCompressor()
      limiter.threshold.value = -18
      limiter.ratio.value = 6
      const out = ctx.createGain()
      out.gain.value = 1
      out.connect(limiter).connect(ctx.destination)
      const filter = ctx.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.value = 400
      const gain = ctx.createGain()
      gain.gain.value = 0
      for (const f of [130.81, 130.81 * 1.006, 196, 261.63]) {
        const o = ctx.createOscillator()
        o.type = 'sawtooth'
        o.frequency.value = f
        o.connect(filter)
        o.start()
      }
      filter.connect(gain).connect(out)
      Object.assign(this, { ctx, out, hum: { gain, filter } })
    }
    if (this.ctx!.state === 'suspended') {
      void this.ctx!.resume()
      const again = () => void this.ctx?.resume()
      addEventListener('pointerdown', again, { once: true })
      addEventListener('keydown', again, { once: true })
    }
  }

  // Played once sound turns on: the scale's notes going up, so you hear at once that it works and how loud it is.
  hello(): void {
    const ctx = this.ctx
    if (!ctx) return
    const t = ctx.currentTime + 0.05
    ;[NOTE.shell, NOTE.edit, NOTE.read, NOTE.web].forEach((f, i) => this.tone(f, t + i * 0.09, 'sine', 0.18, 0.5))
  }

  stop(): void {
    void this.ctx?.close()
    this.ctx = undefined
    this.out = undefined
    this.hum = undefined
  }

  setHum(callsPerMinute: number): void {
    if (!this.ctx || !this.hum) return
    const { gain, cutoff } = humOf(callsPerMinute)
    this.hum.gain.gain.setTargetAtTime(gain, this.ctx.currentTime, 2)
    this.hum.filter.frequency.setTargetAtTime(cutoff, this.ctx.currentTime, 2)
  }

  // The notes of one snapshot spread over the next second in the order they came, with a little jitter so they do not all strike at once.
  play(cues: readonly Cue[]): void {
    const ctx = this.ctx
    if (!ctx || ctx.state !== 'running' || cues.length === 0) return
    const t0 = ctx.currentTime + 0.05
    const calls = cues.filter((c): c is Extract<Cue, { type: 'call' }> => c.type === 'call')
    const first = calls[0]?.at ?? 0
    const span = Math.max(1, (calls.at(-1)?.at ?? 0) - first)
    for (const c of calls) {
      const when = t0 + ((c.at - first) / span) * 0.9 + Math.random() * 0.06
      if (c.isFailed) this.thud(when)
      else this.tone(NOTE[c.kind] * (c.isAgent ? 2 : 1), when, c.isAgent ? 'triangle' : 'sine', c.isAgent ? 0.12 : 0.2, 0.25)
    }
    let after = t0
    for (const c of cues) {
      if (c.type === 'wait') { // rising, like a doorbell: someone waits
        this.bell(783.99, after)
        this.bell(1046.5, after + 0.14)
      } else if (c.type === 'look') { // falling twice: something went wrong
        for (const k of [0, 0.32]) {
          this.tone(659.25, after + k, 'triangle', 0.22, 0.16)
          this.tone(523.25, after + k + 0.13, 'triangle', 0.22, 0.22)
        }
      } else if (c.type === 'done') { // a soft chord going up: finished
        ;[523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this.tone(f, after + i * 0.07, 'sine', 0.14, 0.6))
      }
      if (c.type !== 'call') after += 0.5
    }
  }

  private tone(freq: number, when: number, type: OscillatorType, peak: number, decay: number): void {
    const ctx = this.ctx!
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    o.type = type
    o.frequency.value = freq
    g.gain.setValueAtTime(0.0001, when)
    g.gain.exponentialRampToValueAtTime(peak, when + 0.006)
    g.gain.exponentialRampToValueAtTime(0.0001, when + decay)
    o.connect(g).connect(this.out!)
    o.start(when)
    o.stop(when + decay + 0.02)
  }

  // A bell: the note and a quiet partial above it, ringing longer.
  private bell(freq: number, when: number): void {
    this.tone(freq, when, 'sine', 0.25, 0.9)
    this.tone(freq * 2.76, when, 'sine', 0.05, 0.4)
  }

  // A failed call: a low, short knock that drops in pitch.
  private thud(when: number): void {
    const ctx = this.ctx!
    const o = ctx.createOscillator()
    const f = ctx.createBiquadFilter()
    const g = ctx.createGain()
    o.type = 'sawtooth'
    o.frequency.setValueAtTime(150, when)
    o.frequency.exponentialRampToValueAtTime(70, when + 0.2)
    f.type = 'lowpass'
    f.frequency.value = 500
    g.gain.setValueAtTime(0.0001, when)
    g.gain.exponentialRampToValueAtTime(0.3, when + 0.01)
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.28)
    o.connect(f).connect(g).connect(this.out!)
    o.start(when)
    o.stop(when + 0.3)
  }
}
