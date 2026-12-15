// The Review page's rules: which commits a period holds, what a chapter cites, and the links. Pure, tested from tests/web/page.test.mjs.

export type ReviewEntry = { sha: string; at: string; title: string; pr?: number; tag?: string; released?: string[]; isMerge?: boolean; isRoutine?: boolean; isRevert?: boolean }
export type Chapter = { title: string; body: string; achieved?: string; evidence: string[] }
export type Story = { title?: string; lead?: string; next?: string; chapters: Chapter[] }
export type ReviewNote = { at: string; kind: string; detail?: string }
// A month of commits on the branch, merges left out.
export type Activity = { commits: number; added: number; removed: number }
// One AgentMon session of the project, as the mod recorded it: counts only.
export type WorkRow = { at: number; turns: number; editTurns: number; verified: number; passed: number; blocks: number; calls: number; errors: number; usd?: number }
// A PR as GitHub lists it.
export type Pr = { n: number; title?: string; state: 'OPEN' | 'MERGED' | 'CLOSED'; created: string; merged?: string; closed?: string; decision?: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' }
// What the requests sent on each PR's branch cost, with the day of the last one, and by month all the project's spending and the part on no PR's branch.
export type Spend = { prs: { n: number; usd: number; last: string }[]; months: Record<string, { usd: number; other: number }> }
export type ReviewIndex = { repo: { id: string; name: string; url?: string }; ref: string; sha: string; entries: ReviewEntry[]; isCut: boolean; story?: Story; notes?: ReviewNote[]; activity?: Record<string, Activity>; work?: WorkRow[]; prs?: Pr[]; spend?: Spend | null }
export type RepoItem = { id: string; name: string; sessions: string[] }

// shortcut: the last twelve months with commits as chips, add a date range when someone reviews further back.
export const KEEP_PERIODS = 12

// `2026-11`, in the commit's own offset: a commit at 23:30 in Zurich stays in its own month.
export const monthOf = (e: ReviewEntry): string => e.at.slice(0, 7)

export function periodsOf(entries: readonly ReviewEntry[]): string[] {
  return [...new Set(entries.map(monthOf))].filter(m => /^\d{4}-\d{2}$/.test(m)).sort().reverse().slice(0, KEEP_PERIODS)
}

// '' is the whole history read.
// A period is '' (the full history), a year ('2026', the Wrapped view) or a month ('2026-11').
export const isYear = (period: string): boolean => /^\d{4}$/.test(period)
// Whether a month ('2026-11') falls in a period.
export const inside = (period: string, month: string | undefined): boolean => month !== undefined && (!period || month === period || (isYear(period) && month.startsWith(`${period}-`)))
export const inPeriod = (entries: readonly ReviewEntry[], period: string): ReviewEntry[] => (period ? entries.filter(e => inside(period, monthOf(e))) : [...entries])

// The years the periods reach, newest first: one Wrapped view each.
export const yearsOf = (periods: readonly string[]): string[] => [...new Set(periods.map(p => p.slice(0, 4)))].filter(y => isYear(y)).sort().reverse()

export type Summary = { prs: number; commits: number; releases: string[]; reverts: number }

// Each commit counts once: a PR merge as a PR, anything else on the line as a commit; routine ones stay out.
export function summaryOf(entries: readonly ReviewEntry[]): Summary {
  const kept = entries.filter(e => !e.isRoutine)
  return {
    prs: kept.filter(e => e.pr !== undefined).length,
    commits: kept.filter(e => e.pr === undefined).length,
    releases: entries.flatMap(e => e.released ?? []),
    reverts: kept.filter(e => e.isRevert).length,
  }
}

// What a period lists: the work, without version bumps and merges of the base branch.
export const changesOf = (entries: readonly ReviewEntry[]): ReviewEntry[] => entries.filter(e => !e.isRoutine)

// A chapter stays in a period when one of the changes it cites landed in it.
export function chaptersIn(story: Story | undefined, entries: readonly ReviewEntry[]): Chapter[] {
  if (!story) return []
  const shas = new Set(entries.map(e => e.sha))
  return story.chapters.filter(c => c.evidence.some(sha => shas.has(sha)))
}

export function evidenceOf(c: Chapter, entries: readonly ReviewEntry[]): ReviewEntry[] {
  const bySha = new Map(entries.map(e => [e.sha, e]))
  return c.evidence.flatMap(sha => bySha.get(sha) ?? [])
}

const GITHUB = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/

// Links only to the project's GitHub page; another origin, or none, gets no link.
export function linkOf(url: string | undefined, kind: 'commit' | 'pull' | 'tag', value: string | number): string | undefined {
  if (!url || !GITHUB.test(url)) return undefined
  const v = encodeURIComponent(String(value))
  return kind === 'commit' ? `${url}/commit/${v}` : kind === 'pull' ? `${url}/pull/${v}` : `${url}/releases/tag/${v}`
}

// The repository the shown session works in, else the one chosen before, else the first.
export function repoFor(repos: readonly RepoItem[], sessionId: string | undefined, picked: string): string {
  if (repos.some(r => r.id === picked)) return picked
  return (sessionId ? repos.find(r => r.sessions.includes(sessionId))?.id : undefined) ?? repos[0]?.id ?? ''
}

export function monthName(period: string, lang: string): string {
  const [y, m] = period.split('-').map(Number)
  if (!y || !m) return period
  try {
    return new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(Date.UTC(y, m - 1, 15))
  } catch {
    return period
  }
}

export const dayOf = (e: ReviewEntry): string => e.at.slice(0, 10)

// The hero's dates: `25 Oct – 9 Dec 2026`, from the first to the last change shown.
export function spanOf(entries: readonly ReviewEntry[], lang: string): string {
  const days = entries.map(dayOf).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()
  if (days.length === 0) return ''
  const at = (d: string, opts: Intl.DateTimeFormatOptions) => {
    try {
      return new Intl.DateTimeFormat(lang, { ...opts, timeZone: 'UTC' }).format(Date.parse(`${d}T12:00:00Z`))
    } catch {
      return d
    }
  }
  const [first, last] = [days[0]!, days.at(-1)!]
  const sameYear = first.slice(0, 4) === last.slice(0, 4)
  const from = at(first, sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' })
  const to = at(last, { day: 'numeric', month: 'short', year: 'numeric' })
  return first === last ? to : `${from} – ${to}`
}

export function shortMonth(period: string, lang: string): string {
  const [y, m] = period.split('-').map(Number)
  if (!y || !m) return period
  try {
    return new Intl.DateTimeFormat(lang, { month: 'short', timeZone: 'UTC' }).format(Date.UTC(y, m - 1, 15))
  } catch {
    return period
  }
}

// A session's month, in this browser's time zone.
export const monthOfTime = (at: number): string => {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const within = inside

export type Stats = {
  projects: number
  // PRs merged into the branch, from its merge commits.
  merged: number
  releases: string[]
  reverts: number
  // From git's commit log, when the server read it.
  commits?: number
  added?: number
  removed?: number
  // From GitHub, when `gh` answered: PRs opened, merged and closed unmerged in the period, those still open, and the review decisions of those merged.
  gh?: { created: number; merged: number; closed: number; open: number; approved: number; changes: number }
  // From the sessions AgentMon recorded: done-gate passes and send-backs, prompts that edited and of those the verified ones.
  work?: { sessions: number; turns: number; passed: number; blocks: number; editTurns: number; verified: number; errors: number }
  // What every session spent in the project, from the transcripts, once the server has read them.
  spent?: number
}

// The project's spending in a period, and the part on no PR's branch.
export function spentIn(spend: Spend | null | undefined, period: string): { usd: number; other: number } {
  const months = Object.entries(spend?.months ?? {}).filter(([m]) => within(period, m)).map(([, v]) => v)
  const sum = (k: 'usd' | 'other') => Math.round(months.reduce((n, v) => n + v[k], 0) * 100) / 100
  return { usd: sum('usd'), other: sum('other') }
}

// What one project's period came to, from each source that has it; a source with no data stays out.
export function statsOf(index: ReviewIndex, period: string): Stats {
  const entries = inPeriod(index.entries, period)
  const s = summaryOf(entries)
  const stats: Stats = { projects: 1, merged: s.prs, releases: s.releases, reverts: s.reverts }
  if (index.activity) {
    const months = Object.entries(index.activity).filter(([m]) => within(period, m)).map(([, a]) => a)
    stats.commits = months.reduce((n, a) => n + a.commits, 0)
    stats.added = months.reduce((n, a) => n + a.added, 0)
    stats.removed = months.reduce((n, a) => n + a.removed, 0)
  }
  if (index.prs) {
    const prs = index.prs
    const merged = prs.filter(p => within(period, p.merged?.slice(0, 7)))
    stats.gh = {
      created: prs.filter(p => within(period, p.created.slice(0, 7))).length,
      merged: merged.length,
      closed: prs.filter(p => p.state === 'CLOSED' && within(period, p.closed?.slice(0, 7))).length,
      open: prs.filter(p => p.state === 'OPEN' && within(period, p.created.slice(0, 7))).length,
      approved: merged.filter(p => p.decision === 'APPROVED').length,
      changes: merged.filter(p => p.decision === 'CHANGES_REQUESTED').length,
    }
  }
  const rows = (index.work ?? []).filter(r => within(period, monthOfTime(r.at)))
  if (rows.length) {
    const sum = (k: keyof WorkRow) => rows.reduce((n, r) => n + (r[k] ?? 0), 0)
    stats.work = { sessions: rows.length, turns: sum('turns'), passed: sum('passed'), blocks: sum('blocks'), editTurns: sum('editTurns'), verified: sum('verified'), errors: sum('errors') }
  }
  const spent = spentIn(index.spend, period).usd
  if (spent) stats.spent = spent
  return stats
}

const plus = (a: number | undefined, b: number | undefined) => (a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0))

// Several projects' stats added up; a source counts where any project has it.
export function addStats(list: readonly Stats[]): Stats {
  return list.reduce<Stats>((t, s) => {
    // GitHub's numbers only when every project has them; otherwise the merged PRs come from git for all, so none drops out.
    const gh = t.projects === 0 ? s.gh : t.gh && s.gh ? Object.fromEntries(Object.entries(t.gh).map(([k, v]) => [k, v + s.gh![k as keyof NonNullable<Stats['gh']>]])) as Stats['gh'] : undefined
    const work = t.work && s.work ? Object.fromEntries(Object.entries(t.work).map(([k, v]) => [k, v + s.work![k as keyof NonNullable<Stats['work']>]])) as Stats['work'] : (t.work ?? s.work)
    const out: Stats = { projects: t.projects + s.projects, merged: t.merged + s.merged, releases: [...t.releases, ...s.releases], reverts: t.reverts + s.reverts }
    const commits = plus(t.commits, s.commits)
    if (commits !== undefined) Object.assign(out, { commits, added: plus(t.added, s.added), removed: plus(t.removed, s.removed) })
    if (gh) out.gh = gh
    if (work) out.work = work
    const spent = plus(t.spent, s.spent)
    if (spent !== undefined) out.spent = Math.round(spent * 100) / 100
    return out
  }, { projects: 0, merged: 0, releases: [], reverts: 0 })
}

// Months with any work across the projects, newest first.
export function periodsAcross(indexes: readonly ReviewIndex[]): string[] {
  const months = new Set<string>()
  for (const x of indexes) {
    for (const e of x.entries) months.add(monthOf(e))
    for (const m of Object.keys(x.activity ?? {})) months.add(m)
    for (const r of x.work ?? []) months.add(monthOfTime(r.at))
    for (const p of x.prs ?? []) for (const at of [p.created, p.merged, p.closed]) if (at) months.add(at.slice(0, 7))
  }
  return [...months].filter(m => /^\d{4}-\d{2}$/.test(m)).sort().reverse().slice(0, KEEP_PERIODS)
}

// The share image's text: who, when, the headline, and up to six numbers. Cost is left out: a shared picture should not tell what the work cost.
export type CardLabels = { prs: string; commits: string; lines: string; releases: string; sentBack: string; verified: string; mark: string }
export type Card = { project: string; span: string; title: string; lead?: string; tiles: { value: string; label: string }[]; mark: string }

// 125774 → "125.8k", in the page's language.
export function compact(n: number, lang: string): string {
  try {
    return new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 }).format(n)
  } catch {
    return String(n)
  }
}

export function cardOf(a: { project: string; span: string; title: string; lead?: string; stats: Stats; lang: string; labels: CardLabels }): Card {
  const { stats: s, lang, labels: l } = a
  const tiles: Card['tiles'] = [{ value: compact(s.gh?.merged ?? s.merged, lang), label: l.prs }]
  if (s.commits !== undefined) tiles.push({ value: compact(s.commits, lang), label: l.commits })
  if (s.added !== undefined && (s.added || s.removed)) tiles.push({ value: `+${compact(s.added, lang)} −${compact(s.removed ?? 0, lang)}`, label: l.lines })
  tiles.push({ value: compact(s.releases.length, lang), label: l.releases })
  if (s.work) {
    tiles.push({ value: compact(s.work.blocks, lang), label: l.sentBack })
    if (s.work.editTurns) tiles.push({ value: `${Math.round((s.work.verified / s.work.editTurns) * 100)}%`, label: l.verified })
  }
  return { project: a.project, span: a.span, title: a.title, ...(a.lead ? { lead: a.lead } : {}), tiles: tiles.slice(0, 6), mark: l.mark }
}

// Words into lines no wider than `width` by `measure`, at most `max`; the last one ends in … when text is left over. A word wider than a line is cut.
export function wrapText(measure: (s: string) => number, text: string, width: number, max: number): string[] {
  const lines: string[] = []
  let line = ''
  const words = text.split(/\s+/).filter(Boolean)
  for (let i = 0; i < words.length; i += 1) {
    const next = line ? `${line} ${words[i]}` : words[i]!
    if (measure(next) <= width) {
      line = next
      continue
    }
    if (line) lines.push(line)
    line = words[i]!
    if (lines.length === max) {
      line = ''
      const last = lines.pop()!
      lines.push(fitEnd(measure, `${last}…`, width))
      return lines
    }
  }
  if (line) lines.push(fitEnd(measure, line, width))
  if (lines.length > max) {
    const kept = lines.slice(0, max)
    kept[max - 1] = fitEnd(measure, `${kept[max - 1]}…`, width)
    return kept
  }
  return lines
}

function fitEnd(measure: (s: string) => number, text: string, width: number): string {
  let s = text
  while (s.length > 1 && measure(s) > width) s = `${s.replace(/…$/, '').slice(0, -1).trimEnd()}…`
  return s
}

// "agentmon-live-review-2026-11.png", or "…-review.png" for the full story; only letters, digits, dots and dashes.
export function cardFile(project: string, period: string): string {
  const name = project.replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'project'
  return `${name}-review${period ? `-${period}` : ''}.png`
}

// A PR with a known cost, on the day it merged or closed; an open one on the day of its last request.
export type PricedPr = { n: number; title: string; usd: number; day: string; state: Pr['state'] }

export function pricedPrs(index: ReviewIndex, period: string): PricedPr[] {
  // Newest first, and an older subject can end in the same number, an issue's for one: the newest is the PR.
  const landed = new Map<number, ReviewEntry>()
  for (const e of index.entries) if (e.pr !== undefined && !landed.has(e.pr)) landed.set(e.pr, e)
  const listed = new Map((index.prs ?? []).map(p => [p.n, p]))
  return (index.spend?.prs ?? []).flatMap(({ n, usd, last }) => {
    const [pr, e] = [listed.get(n), landed.get(n)]
    if (!pr) return []
    const end = pr.merged ?? pr.closed
    const day = e ? dayOf(e) : end ? dayOfTime(Date.parse(end)) : last
    return inside(period, day.slice(0, 7)) ? [{ n, title: e?.title ?? pr.title ?? '', usd, day, state: pr.state }] : []
  })
}

// What the timeline and its table list: the changes, and a routine PR whose cost is known.
export const shownOf = (entries: readonly ReviewEntry[], priced: readonly PricedPr[]): ReviewEntry[] => entries.filter(e => !e.isRoutine || priced.some(c => c.n === e.pr))

// Claude Code deletes a transcript after 30 days unless its settings say otherwise, so a cost from before this day can be too low.
export const wholeSince = (now: number): string => addDays(dayOfTime(now), -30)

// The timeline: the period cut into days (a month, or up to nine weeks of history) or weeks (from Monday), each with the
// PRs whose cost is known, the dearest first, and what landed on the branch: PRs merged, other commits, releases.
export type Bucket = { day: string; priced: PricedPr[]; commits: number; prs: number[]; releases: string[] }
export type Timeline = { unit: 'day' | 'week'; buckets: Bucket[]; maxUsd: number }

const MAX_DAYS = 62
const dayOfTime = (at: number): string => {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
// Calendar arithmetic on 'YYYY-MM-DD', in UTC so a change of clock time never skips or repeats a day.
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)
const mondayOf = (day: string): string => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7))
const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d)

export function timelineOf(index: ReviewIndex, period: string): Timeline {
  const entries = inPeriod(index.entries, period).filter(e => isDay(dayOf(e)))
  const priced = pricedPrs(index, period)
  const days = [...entries.map(dayOf), ...priced.map(c => c.day)].sort()
  let from = days[0]
  let to = days.at(-1)
  // A month spans the whole month, so its days line up whatever landed when.
  if (/^\d{4}-\d{2}$/.test(period)) {
    from = `${period}-01`
    to = addDays(`${monthAfter(period)}-01`, -1)
  }
  if (!from || !to) return { unit: 'day', buckets: [], maxUsd: 0 }
  const unit = daysBetween(from, to) + 1 > MAX_DAYS ? 'week' : 'day'
  const keyOf = (day: string) => (unit === 'week' ? mondayOf(day) : day)
  const buckets = new Map<string, Bucket>()
  for (let d = keyOf(from); d <= to; d = addDays(d, unit === 'week' ? 7 : 1)) buckets.set(d, { day: d, priced: [], commits: 0, prs: [], releases: [] })
  for (const c of [...priced].sort((a, b) => b.usd - a.usd)) buckets.get(keyOf(c.day))?.priced.push(c)
  // Releases from every commit, as version bumps carry most tags; PRs and commits from the work alone.
  for (const e of entries) {
    const b = buckets.get(keyOf(dayOf(e)))
    if (b && e.released) b.releases.push(...e.released)
  }
  for (const e of shownOf(entries, priced)) {
    const b = buckets.get(keyOf(dayOf(e)))
    if (!b) continue
    if (!e.pr) b.commits += 1
    else if (!b.prs.includes(e.pr)) b.prs.push(e.pr)
  }
  return { unit, buckets: [...buckets.values()], maxUsd: Math.max(0, ...priced.map(c => c.usd)) }
}

const monthAfter = (month: string): string => {
  const [y, m] = month.split('-').map(Number)
  return m === 12 ? `${y! + 1}-01` : `${y}-${String(m! + 1).padStart(2, '0')}`
}

// Gridline steps for a cost axis: 1, 2 or 5 times a power of ten, three or four of them up to the top.
export function costTicks(max: number): number[] {
  if (max <= 0) return []
  const raw = max / 3
  const pow = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 5, 10].map(f => f * pow).find(s => s >= raw) ?? raw
  const ticks: number[] = []
  for (let v = step; v < max + step; v += step) ticks.push(Math.round(v * 100) / 100)
  return ticks
}
