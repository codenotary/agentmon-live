// The Review page's rules: which commits a period holds, what a chapter cites, and the links. Pure, tested from tests/web/page.test.mjs.

export type ReviewEntry = { sha: string; at: string; title: string; pr?: number; tag?: string; released?: string[]; isMerge?: boolean; isRoutine?: boolean; isRevert?: boolean }
export type Chapter = { title: string; body: string; achieved?: string; evidence: string[] }
export type Story = { title?: string; lead?: string; next?: string; chapters: Chapter[] }
export type ReviewNote = { at: string; kind: string; detail?: string }
export type ReviewIndex = { repo: { id: string; name: string; url?: string }; ref: string; sha: string; entries: ReviewEntry[]; isCut: boolean; story?: Story; notes?: ReviewNote[] }
export type RepoItem = { id: string; name: string; sessions: string[] }

// shortcut: the last twelve months with commits as chips, add a date range when someone reviews further back.
export const KEEP_PERIODS = 12

// `2026-11`, in the commit's own offset: a commit at 23:30 in Zurich stays in its own month.
export const monthOf = (e: ReviewEntry): string => e.at.slice(0, 7)

export function periodsOf(entries: readonly ReviewEntry[]): string[] {
  return [...new Set(entries.map(monthOf))].filter(m => /^\d{4}-\d{2}$/.test(m)).sort().reverse().slice(0, KEEP_PERIODS)
}

// '' is the whole history read.
export const inPeriod = (entries: readonly ReviewEntry[], period: string): ReviewEntry[] => (period ? entries.filter(e => monthOf(e) === period) : [...entries])

export type Summary = { prs: number; commits: number; releases: string[]; routine: number; reverts: number }

// Each commit counts once: a PR merge as a PR, anything else on the line as a commit. Routine ones are counted apart.
export function summaryOf(entries: readonly ReviewEntry[]): Summary {
  const kept = entries.filter(e => !e.isRoutine)
  return {
    prs: kept.filter(e => e.pr !== undefined).length,
    commits: kept.filter(e => e.pr === undefined).length,
    releases: entries.flatMap(e => e.released ?? []),
    routine: entries.length - kept.length,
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
