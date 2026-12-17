import { useSyncExternalStore } from 'react'

import type { Call, ViewList, WebSnapshot } from '../../types/index'
import { keepEvents, keptEvents } from './events.ts'
import { DEFAULT_VIEW } from './flow.ts'
import { parseIds } from './format.ts'
import { fill } from './kpi.ts'
import { repoFor, type RepoItem, type ReviewIndex, type Spend } from './review.ts'
import { currentOf, quietIds, sessionOfSlot, SILENT_MS, silentIds, staysAway, withLive, withoutSessions, withSnapshot, type SessionState } from './sessions.ts'

export { currentOf }

export const isReviewDemo = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-review-demo')

const PICK_KEY = 'agentmon-live-session'
const THEME_KEY = 'agentmon-live-theme'
const COLLAPSED_KEY = 'agentmon-live-collapsed'
// Each session's events, so a reload keeps their history.
const EVENTS_KEY = 'agentmon-live-events'
const PASS_KEY = 'agentmon-live-pass'
const VIEW_KEY = 'agentmon-live-view'
const REPO_KEY = 'agentmon-live-repo'
const KEEP_EVENT_SESSIONS = 10
const THEME_FADE_MS = 200
const NOTICE_MS = 2500
const NOTICE_BAD_MS = 10_000
// How often a session off screen, or a hidden tab, redraws the page.
const QUIET_MS = 5000
const WATCH_MS = 5000
const ASK_SLOT_MS = 60_000
// Two of the server's 15 s pings missed, and some margin.
const STALL_MS = 35_000

export type Theme = 'auto' | 'dark' | 'light'
// A row of the calls table or the waterfall, for the drawer.
export type Detail = Omit<Call, 'view'> & { view: string; ms?: number }
export type { Trend } from './sessions.ts'
// The Review page's state: the projects the server found, the one shown and its history. `failed` holds why it could not be read.
// `indexes` holds every project read, for the overview across them; `index` is the one shown.
export type Review = { repos: RepoItem[] | null; repoId: string; index: ReviewIndex | null; indexes: Record<string, ReviewIndex>; period: string; isLoading: boolean; isFailed: boolean }
export type Mode = 'live' | 'all' | 'review'
// The address keeps the page: none is every session, the first page anyone sees; `#review` the review; anything else one session (`#session`, a section link, a Kiro tab's `#kiro=`). `#sessions`, the older address of every session, still leads there.
const MODE_HASH: Record<Mode, string> = { live: '#session', all: '', review: '#review' }
export const modeOfHash = (hash: string): Mode => (hash === MODE_HASH.review ? 'review' : hash === '' || hash === '#' || hash === '#sessions' ? 'all' : 'live')
export type State = SessionState & {
  isDown: boolean
  // The server took this browser for another account's.
  isRefused: boolean
  downAt: number
  // Sessions the server still lists that have posted nothing for too long.
  silent: ReadonlySet<string>
  onlyFailures: boolean
  // The page's sections folded by this viewer.
  collapsed: ReadonlySet<string>
  notice: { text: string; isBad: boolean } | null
  theme: Theme
  call: Detail | null
  isPaletteOpen: boolean
  replay?: { s: WebSnapshot; turn?: number }
  // The view files the server read, and the one on screen ('' for the default page).
  views: ViewList
  viewName: string
  // One session's live view, every session on one page, or the project review.
  mode: Mode
  review: Review
}

function load(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function save(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* A private window keeps the choice for this page only. */
  }
}

const savedTheme = load(THEME_KEY)
let state: State = {
  sessions: new Map(),
  trends: new Map(),
  events: new Map(),
  receivedAt: new Map(),
  picked: load(PICK_KEY),
  shown: null,
  isDown: false,
  isRefused: false,
  downAt: 0,
  silent: new Set(),
  onlyFailures: false,
  whoFilter: null,
  flowView: DEFAULT_VIEW,
  openAgents: new Set(),
  collapsed: new Set(parseIds(load(COLLAPSED_KEY))),
  notice: null,
  theme: savedTheme === 'light' || savedTheme === 'auto' ? savedTheme : 'dark',
  call: null,
  isPaletteOpen: false,
  views: { views: [], active: '' },
  viewName: load(VIEW_KEY) ?? '',
  mode: typeof location !== 'undefined' ? modeOfHash(location.hash) : 'all',
  review: { repos: null, repoId: load(REPO_KEY) ?? '', index: null, indexes: {}, period: '', isLoading: false, isFailed: false },
}
const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

let quietTimer: ReturnType<typeof setTimeout> | undefined
function emit(): void {
  clearTimeout(quietTimer)
  quietTimer = undefined
  for (const fn of listeners) fn()
}
function emitSoon(): void {
  quietTimer ??= setTimeout(emit, QUIET_MS)
}

// For a listener that outlives the render it was made in.
export const getState = (): State => state
export function set(patch: Partial<State>): void {
  state = { ...state, ...patch }
  emit()
}
// With a selector, a panel redraws only when its own part changes: pick one field per call, so the value compares by identity.
export function useStore(): State
export function useStore<T>(pick: (st: State) => T): T
export function useStore<T>(pick?: (st: State) => T): T | State {
  return useSyncExternalStore(subscribe, () => (pick ? pick(state) : state))
}
// What a session last said can no longer be trusted.
export const hasNoSignal = (st: Pick<State, 'isDown' | 'silent'>, id: string) => st.isDown || st.silent.has(id)

// In Kiro Crew's tab, the chat beside it, from `#kiro=<slot>`: picked once when its session is here, so a pick by hand afterwards stays.
let wantSlot = ''
export function pick(id: string, isSaved = true): void {
  // By hand: kept, ends the wait for the chat, and drops the address's section link; an automatic pick keeps `#kiro=` for a reload.
  if (isSaved) {
    save(PICK_KEY, id)
    wantSlot = ''
    history.replaceState(null, '', location.pathname + location.search)
  }
  set({ picked: id, shown: id, whoFilter: null, flowView: DEFAULT_VIEW, openAgents: new Set() })
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined
export function notify(text: string, isBad = false): void {
  clearTimeout(noticeTimer)
  set({ notice: { text, isBad } })
  // A failed copy shows the text to copy by hand: it stays longer.
  noticeTimer = setTimeout(() => set({ notice: null }), isBad ? NOTICE_BAD_MS : NOTICE_MS)
}

export function setCollapsed(id: string, isCollapsed: boolean): void {
  if (state.collapsed.has(id) === isCollapsed) return
  const collapsed = new Set(state.collapsed)
  if (isCollapsed) collapsed.add(id)
  else collapsed.delete(id)
  save(COLLAPSED_KEY, JSON.stringify([...collapsed]))
  set({ collapsed })
}

export function setTheme(theme: Theme): void {
  save(THEME_KEY, theme)
  document.documentElement.classList.add('theme-fade')
  setTimeout(() => document.documentElement.classList.remove('theme-fade'), THEME_FADE_MS)
  set({ theme })
}

export function setView(viewName: string): void {
  save(VIEW_KEY, viewName)
  set({ viewName })
}
// A broken file says why instead of switching.
export function chooseView(name: string, broken: string): void {
  const error = state.views.views.find(v => v.name === name)?.error
  if (error) notify(fill(broken, { error }), true)
  else setView(name)
}
// A choice made in chat wins when it changes; until then a reload keeps this tab's own.
let serverActive: string | undefined
function receivedViews(views: ViewList): void {
  const isChange = serverActive === undefined ? load(VIEW_KEY) === null && views.active !== '' : views.active !== serverActive
  serverActive = views.active
  if (isChange) save(VIEW_KEY, views.active)
  set(isChange ? { views, viewName: views.active } : { views })
}

// Between snapshots the session's clock runs on, from when the last one came; with no signal it stands at that last update.
export function clockOf(s: WebSnapshot): number {
  const got = state.receivedAt.get(s.session.id) ?? Date.now()
  return hasNoSignal(state, s.session.id) ? s.now : s.now + Date.now() - got
}

// Put away by the person in this tab. The server sends a stopped session again on each connection: it stays away until it reports anew, an idle one until it works again.
const dismissed = new Set<string>()
const idleAway = new Set<string>()

export function dismiss(id: string): void {
  dismissed.add(id)
  const silent = new Set(state.silent)
  silent.delete(id)
  state = { ...withoutSessions(state, x => x === id), silent }
  emit()
}

export const quietSessions = (st: State) => quietIds(st.sessions, st.isDown ? new Set(st.sessions.keys()) : st.silent, currentOf(st)?.session.id)

export function dismissQuiet(): void {
  for (const id of quietSessions(state)) {
    if (!hasNoSignal(state, id)) idleAway.add(id)
    dismiss(id)
  }
}

// One timer for every panel's clock, and none of it in a hidden tab.
const CLOCK_MS = 1000
const clocks = new Set<() => void>()
let ticks = 0
let clockTimer: ReturnType<typeof setInterval> | undefined
function tick(): void {
  if (document.hidden) return
  ticks += 1
  for (const fn of clocks) fn()
}
function onTick(fn: () => void): () => void {
  clocks.add(fn)
  clockTimer ??= setInterval(tick, CLOCK_MS)
  return () => {
    clocks.delete(fn)
    if (clocks.size > 0) return
    clearInterval(clockTimer)
    clockTimer = undefined
  }
}

// Redraws once a second on the shared timer; the count of ticks so far.
export const useTick = (): number => useSyncExternalStore(onTick, () => ticks)

export function useClock(s: WebSnapshot): number {
  useTick()
  return clockOf(s)
}

// The tab's chat stays named to the server while the tab shows it, so an idle one is listed too.
let tabSlot = ''
let askedAt = 0
function askSlot(): void {
  if (!tabSlot || !pass) return
  askedAt = Date.now()
  void fetch(`kiro/${encodeURIComponent(tabSlot)}`, { method: 'POST', headers: { 'x-agentmon-pass': pass } }).catch(() => undefined)
}
const readSlot = () => {
  const slot = new URLSearchParams(location.hash.slice(1)).get('kiro')
  if (slot) [wantSlot, tabSlot] = [slot, slot]
}
function followSlot(): void {
  const id = wantSlot ? sessionOfSlot(state.sessions, wantSlot) : undefined
  if (id === undefined) return
  wantSlot = ''
  if (state.picked !== id) pick(id, false)
}
if (typeof window !== 'undefined') {
  readSlot()
  window.addEventListener('hashchange', () => {
    readSlot()
    askSlot()
    followSlot()
  })
}

const focusKeys = (s: WebSnapshot | undefined) => s?.focus?.map(f => f.key).join('\n')

// Only a session on screen redraws at once; a hidden tab waits too, unless what needs the person changed, which the tab title shows.
const savedEvents = new Map<string, string>()
function received(id: string, snapshot: WebSnapshot, age = 0): void {
  if (dismissed.has(id)) {
    if (staysAway(snapshot, age, idleAway.has(id))) return
    dismissed.delete(id)
    idleAway.delete(id)
  }
  const before = focusKeys(state.sessions.get(id))
  const now = Date.now()
  if (!state.events.has(id)) {
    const kept = keptEvents(load(EVENTS_KEY), id)
    if (kept.length) state = { ...state, events: new Map(state.events).set(id, kept) }
  }
  state = withSnapshot(state, id, snapshot, now - age)
  // Saved when an event comes, goes or clears; texts that count up every second (a quiet agent's time) are no reason to write.
  const list = state.events.get(id)
  const shape = list?.map(e => `${e.key}|${e.at}|${e.clearedAt ?? ''}`).join('\n')
  if (list && shape !== savedEvents.get(id)) {
    savedEvents.set(id, shape ?? '')
    save(EVENTS_KEY, keepEvents(load(EVENTS_KEY), id, list, KEEP_EVENT_SESSIONS))
  }
  // At once, not on the next watch: a fresh snapshot ends "no signal", and an old replay starts it.
  state = { ...state, silent: silentIds(state.receivedAt, now) }
  // The page of all sessions has every session on screen.
  const isShown = state.mode === 'all' || currentOf(state)?.session.id === id
  if (isShown && (!document.hidden || focusKeys(snapshot) !== before)) emit()
  else emitSoon()
  if (wantSlot && snapshot.session.slot === wantSlot) followSlot()
}

// The session applies it within a second and says so in its next snapshot, which moves the button.
export function requestPane(id: string, isOpen: boolean): void {
  if (isReviewDemo) return
  void fetch(`pane/${encodeURIComponent(id)}/${isOpen ? 'open' : 'close'}`, { method: 'POST', headers: { 'x-agentmon-pass': pass } }).catch(() => undefined)
}

const setReview = (patch: Partial<Review>) => set({ review: { ...state.review, ...patch } })

// The address keeps the page, so a reload or a link from `/agentmon review` opens it.
export function setMode(mode: State['mode']): void {
  if (isReviewDemo && mode !== 'review') return
  if (mode === state.mode) return
  history.replaceState(null, '', location.pathname + location.search + MODE_HASH[mode])
  set({ mode })
  if (mode === 'review') void loadRepos()
}

// From the page of all sessions to one of them.
export function openSession(id: string): void {
  setMode('live')
  pick(id)
  window.scrollTo({ top: 0 })
}

async function getJson<T>(path: string): Promise<T | undefined> {
  const r = await fetch(path, { headers: { 'x-agentmon-pass': pass } }).catch(() => undefined)
  return r?.ok ? ((await r.json().catch(() => undefined)) as T | undefined) : undefined
}

export async function loadRepos(): Promise<void> {
  setReview({ isLoading: true, isFailed: false })
  const got = await getJson<{ repos: RepoItem[] }>('reviews')
  if (!got) return setReview({ isLoading: false, isFailed: true })
  const repoId = repoFor(got.repos, currentOf(state)?.session.id, state.review.repoId)
  setReview({ repos: got.repos, repoId })
  if (!repoId) return setReview({ isLoading: false })
  await loadReview(repoId)
  // The others after the one shown, for the overview; each arrives on its own.
  // shortcut: the first twelve projects, add paging to the overview if people review more at once.
  await Promise.all(got.repos.filter(r => r.id !== repoId).slice(0, 11).map(async r => {
    const index = await getJson<ReviewIndex>(`review/${encodeURIComponent(r.id)}`)
    if (!index) return
    setReview({ indexes: { ...state.review.indexes, [r.id]: index } })
    await loadSpend(r.id)
  }))
}

export async function loadReview(repoId: string): Promise<void> {
  save(REPO_KEY, repoId)
  const isOther = repoId !== state.review.index?.repo.id
  setReview({ repoId, isLoading: true, isFailed: false, ...(isOther ? { index: state.review.indexes[repoId] ?? null } : {}) })
  const got = await getJson<ReviewIndex>(`review/${encodeURIComponent(repoId)}`)
  // A later choice won: this answer is for a project no longer shown.
  if (state.review.repoId !== repoId) return
  if (!got) return setReview({ isLoading: false, isFailed: true })
  // The cost already shown stays until the new one arrives.
  const index = { ...got, spend: state.review.indexes[repoId]?.spend ?? undefined }
  setReview({ index, indexes: { ...state.review.indexes, [repoId]: index }, isLoading: false })
  void loadSpend(repoId)
}

// The cost comes after the history: the server's first read of the sessions' transcripts takes seconds.
async function loadSpend(repoId: string): Promise<void> {
  const got = isReviewDemo ? { prs: [], months: {} } : await getJson<Spend>(`spend/${encodeURIComponent(repoId)}`)
  const had = state.review.indexes[repoId]
  if (!had) return
  // null: it could not be read, and no earlier answer is here to keep.
  const index = { ...had, spend: got ?? had.spend ?? null }
  setReview({ indexes: { ...state.review.indexes, [repoId]: index }, ...(state.review.index?.repo.id === repoId ? { index } : {}) })
}

export const setPeriod = (period: string) => setReview({ period })

// What lets this tab read: the server gives it to a browser of its own account, or for the one-time code in the address a session opened.
// Kept for a later visit where only the code can get it; in this page's own storage, which no other port's page reads.
let pass = ''
async function enter(): Promise<void> {
  const code = new URLSearchParams(location.search).get('c')
  if (code) history.replaceState(null, '', location.pathname + location.hash)
  const r = await fetch('enter', { method: 'POST', headers: code ? { 'x-agentmon-code': code } : {} }).catch(() => undefined)
  // A server that cannot be reached is down, not refusing.
  const isRefused = r?.status === 403
  if (isRefused !== state.isRefused) set({ isRefused })
  if (r?.ok) {
    pass = ((await r.json()) as { pass: string }).pass
    save(PASS_KEY, pass)
  } else pass = load(PASS_KEY) ?? ''
}

export function connect(): void {
  if (isReviewDemo) {
    if (state.mode === 'review') void loadRepos()
    else setMode('review')
    return
  }
  let build: string | undefined
  let lastEventAt = Date.now()
  const open = () => {
    const events = new EventSource(`events?p=${encodeURIComponent(pass)}`)
    const seen = () => {
      lastEventAt = Date.now()
    }
    for (const name of ['open', 'ping', 'build', 'sessions', 'snapshot', 'removed', 'views']) events.addEventListener(name, seen)
    // A newer server took over: this tab still runs the old page.
    events.addEventListener('build', e => {
      if (build !== undefined && build !== e.data) location.reload()
      build = e.data
    })
    // A `removed` sent while the connection was down is lost: the server names who is left first thing, and keeps panels and their filters mounted through a reconnect.
    events.addEventListener('open', () => set({ isDown: false }))
    events.addEventListener('sessions', e => {
      state = withLive(state, JSON.parse(e.data) as string[], Date.now())
      emit()
    })
    events.addEventListener('views', e => receivedViews(JSON.parse(e.data) as ViewList))
    events.addEventListener('error', () => {
      if (!state.isDown) set({ isDown: true, downAt: Date.now() })
    })
    events.addEventListener('snapshot', e => {
      const { id, snapshot, age } = JSON.parse(e.data) as { id: string; snapshot: WebSnapshot; age?: number }
      received(id, snapshot, age)
    })
    events.addEventListener('removed', e => {
      const { id, isSilent } = JSON.parse(e.data) as { id: string; isSilent?: boolean }
      // A session that went silent stays on the page with its last state, until the person dismisses it.
      if (isSilent) return
      state = withoutSessions(state, x => x === id)
      emit()
    })
    return events
  }
  let events: EventSource | undefined
  const reopen = () =>
    void enter().then(() => {
      events = open()
      askSlot()
      if (state.mode === 'review' && !state.review.isLoading) void loadRepos()
    })
  reopen()
  setInterval(() => {
    const now = Date.now()
    // A connection that hangs without closing fires no `error`, and one the browser gave up on never retries. A refused one (a new secret) needs a new pass too.
    if (now - lastEventAt > STALL_MS) {
      events?.close()
      lastEventAt = now
      if (!state.isDown) set({ isDown: true, downAt: now })
      reopen()
    }
    if (now - askedAt > ASK_SLOT_MS) askSlot()
    const silent = silentIds(state.receivedAt, now)
    if ([...silent].join('\n') !== [...state.silent].join('\n')) set({ silent })
  }, WATCH_MS)
}

if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => {
  if (document.hidden) return
  if (quietTimer !== undefined) emit()
  // The clocks stood still while hidden.
  tick()
})

// A link to `#review` on an open page, or the back button, changes only the hash.
if (typeof window !== 'undefined') window.addEventListener('hashchange', () => {
  // A section link (`#section-log`) on the live page is no change of page.
  const mode = modeOfHash(location.hash)
  if (mode !== 'live' || state.mode !== 'live') setMode(mode)
})
