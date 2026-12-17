import * as Select from '@radix-ui/react-select'
import { Clapperboard } from 'lucide-react'
import { replayLabels } from './replayLabels.ts'
import { canReplay } from './replay.ts'
import { Fragment, useLayoutEffect, useMemo, useRef } from 'react'
import { Activity, BookOpen, Check, ChevronDown, Command, LayoutGrid, Monitor, Moon, PanelRightClose, PanelRightOpen, Star, Sun, X } from 'lucide-react'

import type { WebSnapshot } from '../../types/index'
import { attentionTone, dur, sessionNames, stateOf, time } from './format.ts'
import { toneVar } from './ui/Pill.tsx'
import { fill } from './kpi.ts'
import { labelsOf, type Page } from './labels.ts'
import { shapeView } from './view.ts'
import { chooseView, dismissQuiet, getState, hasNoSignal, isReviewDemo, openSession, pick, quietSessions, requestPane, set, setMode, setTheme, useClock, useStore, type State, type Theme } from './store.ts'

const NEXT: Record<Theme, Theme> = { auto: 'dark', dark: 'light', light: 'auto' }

const START_ITEM = 'agentmon-start'
const CLEAR_ITEM = 'agentmon-clear'
const ALL_ITEM = 'agentmon-all'
const START_URL = 'https://codenotary.com/agentmon-start'
const STARS = 'https://github.com/codenotary/agentmon-live'

// A Select item, not a link: Radix keeps keyboard focus on its items, so a plain link there could not be reached.
function choose(id: string) {
  if (id === START_ITEM) window.open(START_URL, '_blank', 'noopener')
  else if (id === CLEAR_ITEM) dismissQuiet()
  else if (id === ALL_ITEM) setMode('all')
  // From the page of all sessions a pick opens that session; the Review page keeps its own place.
  else if (getState().mode === 'all') openSession(id)
  else pick(id)
}

const whereOf = (s: WebSnapshot) => `${s.session.cwd}${s.session.branch ? ` · ${s.session.branch}` : ''}`

const stateWord = (x: WebSnapshot, p: Page, st: State) => hasNoSignal(st, x.session.id) ? p.noSignal : ({ waiting: labelsOf(x).status.waiting ?? 'waiting', active: p.live, idle: p.idle })[stateOf(x)]

// When the session last said anything; `useClock` only makes the age tick.
export function LastUpdate({ s, p, className }: { s: WebSnapshot; p: Page; className: string }) {
  useClock(s)
  const at = useStore().receivedAt.get(s.session.id)
  return at === undefined ? null : <span className={className} data-testid="last-update">{fill(p.lastUpdate, { at: time(at), t: dur(Date.now() - at) })}</span>
}

function StateDot({ s, p }: { s: WebSnapshot; p: Page }) {
  const st = useStore()
  // An older version's snapshot may lack what this reads.
  return s.v === 1 ? <i className={`state-dot ${hasNoSignal(st, s.session.id) ? 'silent' : stateOf(s)}`} title={stateWord(s, p, st)} aria-hidden /> : null
}

// A result from before this prompt says nothing about the turn under way.
const currentGate = (x: WebSnapshot | undefined) => (x?.gate && x.gate.at >= (x.main.turnAt ?? 0) ? x.gate : undefined)

// What sets a session apart in the list, besides its folder.
function detailOf(x: WebSnapshot, p: Page, st: State): string {
  if (x.v !== 1) return ''
  const urgent = x.focus.filter(f => f.isUrgent).length
  const score = currentGate(x)?.score
  return [x.session.place === 'sandbox' ? p.sandbox : '', stateWord(x, p, st), x.main.model, urgent ? `${p.events}: ${urgent}` : '', score === undefined ? '' : `${p.attention} ${score}%`, x.build ?? ''].filter(Boolean).join(' · ')
}

// With several sessions the working directory is the switch between them.
function SessionPicker({ s, p, sessions }: { s: WebSnapshot; p: Page; sessions: ReadonlyMap<string, WebSnapshot> }) {
  const st = useStore()
  const names = sessionNames(sessions)
  const quiet = quietSessions(st).length
  // On the page of all sessions the switch names that page, so each session in its list is a change and opens it.
  const isAll = st.mode === 'all'
  const allText = `${p.allSessions} (${sessions.size})`
  return (
    <Select.Root value={isAll ? ALL_ITEM : s.session.id} onValueChange={choose}>
      <Select.Trigger className="select-trigger" id="picker" aria-label={isAll ? allText : `${whereOf(s)}, ${s.v === 1 ? stateWord(s, p, st) : ''}`} title={isAll ? allText : whereOf(s)}>
        {isAll ? null : <StateDot s={s} p={p} />}
        <span className="min-w-0 flex-1 truncate text-left"><Select.Value>{isAll ? allText : whereOf(s)}</Select.Value></span>
        <Select.Icon><ChevronDown size={14} className="flex-none text-ink-3" aria-hidden /></Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content className="select-menu" position="popper" sideOffset={4}>
          <Select.Viewport>
            <Select.Item value={ALL_ITEM} className="select-item select-head" data-testid="all-item">
              <Select.ItemIndicator className="select-check"><Check size={14} aria-hidden /></Select.ItemIndicator>
              <Select.ItemText>{allText}</Select.ItemText>
            </Select.Item>
            {[...sessions].map(([id, x]) => (
              <Select.Item key={id} value={id} className="select-item" title={whereOf(x)}>
                <Select.ItemIndicator className="select-check"><Check size={14} aria-hidden /></Select.ItemIndicator>
                <StateDot s={x} p={p} />
                <Select.ItemText>{names.get(id)}</Select.ItemText>
                <span className="select-detail">{detailOf(x, p, st)}</span>
              </Select.Item>
            ))}
            {quiet > 0 ? <Select.Item value={CLEAR_ITEM} className="select-item select-foot" data-testid="clear-quiet"><Select.ItemText>{fill(p.clearQuiet, { n: quiet })}</Select.ItemText></Select.Item> : null}
            <Select.Item value={START_ITEM} className="select-item select-foot" data-testid="start-link"><Select.ItemText>{p.startLink}</Select.ItemText></Select.Item>
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  )
}

// Not a view name: those are a-z, 0-9 and -.
const DEFAULT_ITEM = '(default)'

// Shown once Claude wrote a view: the default page, then each file; a broken one says why instead of switching.
function ViewPicker({ p }: { p: Page }) {
  const st = useStore()
  // A view whose file is gone draws the default page, and the menu says so.
  const value = st.views.views.some(v => v.name === st.viewName && !v.error) ? st.viewName : DEFAULT_ITEM
  // A view goes by its title, and says how much of its file the page left out.
  const shown = useMemo(() => st.views.views.map(v => {
    const view = v.view === undefined ? undefined : shapeView(v.view)
    return { name: v.name, label: view?.title ?? v.name, error: v.error, notes: view?.notes?.length ?? 0, isShipped: v.isShipped === true }
  }), [st.views])
  return (
    <Select.Root value={value} onValueChange={name => chooseView(name === DEFAULT_ITEM ? '' : name, p.viewBroken)}>
      <Select.Trigger className="select-trigger" aria-label={p.views} title={p.views} data-testid="view-picker">
        <span className="truncate"><Select.Value /></span>
        <Select.Icon><ChevronDown size={14} className="flex-none text-ink-3" aria-hidden /></Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content className="select-menu" position="popper" sideOffset={4}>
          <Select.Viewport>
            {[{ name: DEFAULT_ITEM, label: p.viewDefault, error: undefined, notes: 0, isShipped: false }, ...shown].map((v, i, list) => (
              <Fragment key={v.name}>
              {/* A line between the person's views and the ones that come with the mod. */}
              {v.isShipped && !list[i - 1]!.isShipped ? <Select.Separator className="my-1 h-px bg-line" data-testid="view-shipped" /> : null}
              <Select.Item value={v.name} className="select-item">
                <Select.ItemIndicator className="select-check"><Check size={14} aria-hidden /></Select.ItemIndicator>
                <Select.ItemText>{v.label}</Select.ItemText>
                {v.notes ? <span className="select-detail text-warn" title={fill(p.viewNotes, { n: v.notes })} data-testid="view-note-count">{v.notes}</span> : null}
                {v.error ? <span className="select-detail max-w-[32ch] truncate text-bad" title={v.error}>{v.error}</span> : null}
              </Select.Item>
              </Fragment>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  )
}

export function TopBar({ s, p }: { s: WebSnapshot | undefined; p: Page }) {
  const st = useStore()
  // Only a current snapshot is sure to hold these. The page of all sessions shows no one session's model or gate.
  const isAll = st.mode === 'all'
  const live = s?.v === 1 && !isAll ? s : undefined
  const now = live ? stateOf(live) : 'idle'
  const isSilent = live !== undefined && st.silent.has(live.session.id)
  const isLive = now === 'active' && !isSilent
  const state = st.isDown ? { text: <><X size={12} aria-hidden /><span title={st.isRefused ? p.refused : p.disconnected}>{p.disconnectedWord}</span></>, cls: 'text-bad', dot: 'var(--bad)' } : isSilent ? { text: p.noSignal, cls: 'text-warn', dot: 'var(--warn)' } : live && now === 'waiting' ? { text: stateWord(live, p, st), cls: 'text-signal', dot: 'var(--signal-bright)' } : isLive ? { text: p.live, cls: 'text-good', dot: 'var(--good)' } : { text: p.idle, cls: 'text-ink-3', dot: 'var(--ink-3)' }
  const gate = currentGate(live)
  const themeLabel = { auto: p.themeAuto, dark: p.themeDark, light: p.themeLight }[st.theme]
  const ThemeIcon = { auto: Monitor, dark: Moon, light: Sun }[st.theme]
  // The bar takes as many rows as its content needs; the side navigation and the section links start below it.
  const bar = useRef<HTMLElement>(null)
  const fit = () => bar.current && document.documentElement.style.setProperty('--bar', `${bar.current.offsetHeight}px`)
  // At each draw too: the first one scrolls to a link's section before the observer reports.
  useLayoutEffect(() => void fit())
  useLayoutEffect(() => {
    const seen = new ResizeObserver(fit)
    seen.observe(bar.current!)
    return () => seen.disconnect()
  }, [])
  return (
    <header ref={bar} className="z-30 border-b border-line bg-header lg:sticky lg:top-0">
      <div className="flex flex-wrap items-center gap-x-4 xl:flex-nowrap gap-y-1.5 px-4 py-2.5 sm:px-6">
        <span className="font-display text-[15px] font-extrabold whitespace-nowrap">AgentMon Live</span>
        {live?.build ? <span className="font-mono text-[11px] whitespace-nowrap text-ink-3" data-testid="build">{live.build}</span> : null}
        {/* One session's state; the page of all sessions shows each in its list, and only a lost connection here. */}
        {isAll && !st.isDown ? null : (
          <span className={`inline-flex min-w-[88px] items-center gap-1.5 text-[11px] font-bold tracking-[.09em] uppercase ${state.cls}`} role="status">
            <i className={`size-2 rounded-full ${isLive && !st.isDown ? 'rec' : ''}`} style={{ background: state.dot }} aria-hidden />
            {state.text}
          </span>
        )}
        {s && !isAll && hasNoSignal(st, s.session.id) ?<LastUpdate s={s} p={p} className="hidden font-mono text-[11px] whitespace-nowrap text-ink-2 lg:inline" /> : null}
        {live ? <span className="text-[13px] font-bold text-signal">{live.main.model}{live.main.effort ? ` (${live.main.effort})` : ''}</span> : null}
        {s && st.sessions.size > 1 ? <SessionPicker s={s} p={p} sessions={st.sessions} /> : s ? <span className="min-w-0 font-mono text-xs text-ink-2 [overflow-wrap:anywhere] lg:truncate">{whereOf(s)}</span> : null}
        {gate ? <span className={`font-mono text-[11px] whitespace-nowrap ${gate.ok ? 'text-good' : 'text-warn'}`} title={gate.text || undefined} data-testid="gate-chip">{gate.ok ? p.gatePassed : gate.isSent ? p.gateSent : p.gateOpen}</span> : null}
        {gate?.score !== undefined ? <span className="font-mono text-[11px] whitespace-nowrap" style={{ color: toneVar(attentionTone(gate.score)) }} title={gate.why?.join('\n') || undefined} data-testid="attention-chip">{p.attention} {gate.score}%</span> : null}
        <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2 xl:flex-nowrap">
          {st.views.views.length && st.mode === 'live' ? <ViewPicker p={p} /> : null}
          {!isReviewDemo && st.mode === 'live' && live && canReplay(live) && (
            <button type="button" className="icon-btn whitespace-nowrap" aria-label={replayLabels(live.lang).title} title={replayLabels(live.lang).title} data-testid="replay-toggle" onClick={() => set({ replay: { s: live } })}>
              <Clapperboard size={14} aria-hidden /><span className="max-md:hidden xl:max-2xl:hidden">{replayLabels(live.lang).title}</span>
            </button>
          )}
          {isReviewDemo || isAll || !s ? null : <button type="button" className="icon-btn whitespace-nowrap" title={p.allHint} data-testid="all-toggle" onClick={() => setMode('all')}><LayoutGrid size={13} aria-hidden /><span className="max-sm:hidden">{p.allSessions}</span></button>}
          {isReviewDemo ? null : st.mode === 'review' ? (
            <button type="button" className="icon-btn whitespace-nowrap" data-testid="review-toggle" onClick={() => setMode('all')}><Activity size={13} aria-hidden /><span className="max-sm:hidden">{p.reviewBack}</span></button>
          ) : (
            <button type="button" className="icon-btn whitespace-nowrap" title={p.reviewHint} data-testid="review-toggle" onClick={() => setMode('review')}><BookOpen size={13} aria-hidden /><span className="max-sm:hidden">{p.review}</span></button>
          )}
          {live?.isPaneOpen === undefined ? null : (
            <button type="button" className="icon-btn" aria-pressed={live.isPaneOpen} aria-label={live.isPaneOpen ? p.paneHide : p.paneShow} title={live.isPaneOpen ? p.paneHide : p.paneShow} data-testid="pane-toggle" onClick={() => requestPane(live.session.id, !live.isPaneOpen)}>
              {live.isPaneOpen ? <PanelRightClose size={14} aria-hidden /> : <PanelRightOpen size={14} aria-hidden />}
            </button>
          )}
          {live?.isStarShown ? <a className="icon-btn" href={STARS} target="_blank" rel="noopener noreferrer" aria-label={p.star} title={p.star} data-testid="star-link"><Star size={13} aria-hidden /><span className="max-sm:hidden">{p.star}</span></a> : null}
          <button type="button" className="icon-btn" aria-label={p.commands} onClick={() => set({ isPaletteOpen: true })}>
            <Command size={13} aria-hidden /><span className="max-sm:hidden">{p.commands}</span><kbd className="max-sm:hidden">⌘K</kbd>
          </button>
          <button type="button" className="icon-btn" aria-label={themeLabel} title={themeLabel} onClick={() => setTheme(NEXT[st.theme])}><ThemeIcon size={14} aria-hidden /></button>
        </div>
      </div>
    </header>
  )
}
