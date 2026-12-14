import { ExternalLink, ImageDown, Printer, Star, X } from 'lucide-react'
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'

import { fill } from '../kpi.ts'
import type { Page } from '../labels.ts'
import { addStats, cardFile, cardOf, changesOf, isYear, yearsOf, chaptersIn, dayOf, evidenceOf, inPeriod, linkOf, monthName, monthOf, periodsAcross, shortMonth, spanOf, statsOf, summaryOf, type Chapter, type ReviewEntry, type ReviewIndex, type Stats } from '../review.ts'
import { saveCard } from '../shareCard.ts'
import { CostChart } from './CostChart.tsx'
import { loadReview, setPeriod, useStore } from '../store.ts'

// shortcut: a long period lists its first 60 changes until asked for all; page the list if a project merges far more.
const FIRST_CHANGES = 60
// Each project card and hero gets its own colours, in turn.
const LOOKS = [
  { icon: '⌁', swatch: '#d6ff82', glow: '#6940de', pop: '#d7ff73' },
  { icon: '≈', swatch: '#91ece2', glow: '#007c87', pop: '#87ffe2' },
  { icon: '◇', swatch: '#ffbc92', glow: '#b64159', pop: '#ffcb85' },
]
const SLOT = '\u0000'
const STARS = 'https://github.com/codenotary/agentmon-live'
// The browser asks for a star once: after the first share or print, the moment the page has just been useful.
const STAR_KEY = 'agentmon-live-star-asked'
const wasAsked = () => {
  try {
    return localStorage.getItem(STAR_KEY) === '1'
  } catch {
    return true
  }
}
const markAsked = () => {
  try {
    localStorage.setItem(STAR_KEY, '1')
  } catch {}
}

function Ext({ href, children }: { href: string | undefined; children: ReactNode }) {
  return href ? <a className="rv-link" href={href} target="_blank" rel="noopener noreferrer">{children}<ExternalLink size={10} aria-hidden /></a> : <span>{children}</span>
}

// A translated sentence with a link where its `{…}` stood: the link stays a React element, never HTML.
function withNode(text: string, key: string, node: ReactNode): ReactNode {
  const [before, after = ''] = fill(text, { [key]: SLOT }).split(SLOT)
  return <>{before}{node}{after}</>
}

const Step = ({ head, sub, isUnknown }: { head: ReactNode; sub: ReactNode; isUnknown?: boolean }) => (
  <div className={`rv-step ${isUnknown ? 'unknown' : ''}`}><b>{head}</b><small>{sub}</small></div>
)

// What can be checked about one change: where it entered the branch, the first release that has it, and what stays unknown.
function Proof({ e, index, p }: { e: ReviewEntry; index: ReviewIndex; p: Page }) {
  const url = index.repo.url
  const sha = <Ext href={linkOf(url, 'commit', e.sha)}>{e.sha.slice(0, 7)}</Ext>
  return (
    <div className="rv-proof" data-testid="review-proof">
      <div className="rv-chain">
        {e.pr !== undefined
          ? <Step head={withNode(p.reviewMergedVia, 'pr', <Ext href={linkOf(url, 'pull', e.pr)}>#{e.pr}</Ext>)} sub={withNode(fill(p.reviewOnMain, { ref: index.ref }), 'sha', sha)} />
          : <Step head={withNode(p.reviewCommitAt, 'sha', sha)} sub={fill(p.reviewOnBranch, { ref: index.ref })} />}
        {e.tag
          ? <Step head={withNode(p.reviewIncluded, 'tag', <Ext href={linkOf(url, 'tag', e.tag)}>{e.tag}</Ext>)} sub={p.reviewAncestry} />
          : <Step head={p.reviewNoRelease} sub={p.reviewAncestry} isUnknown />}
        <Step head={p.reviewDeploy} sub={p.reviewDeployWhy} isUnknown />
      </div>
      <p className="rv-note">{p.reviewVerifyUnknown}</p>
    </div>
  )
}

// One change: a row that opens its proof.
function Evidence({ e, index, p }: { e: ReviewEntry; index: ReviewIndex; p: Page }) {
  const [isOpen, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="rv-story" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)} data-testid="review-change">
        <time dateTime={e.at}>{dayOf(e)}</time>
        <span><b>{e.isRevert ? `${p.reviewRevert}: ` : ''}{e.title}</b><small>{e.pr !== undefined ? `PR #${e.pr}` : e.sha.slice(0, 7)}{e.tag ? ` · ${e.tag}` : ` · ${p.reviewUnreleased}`}</small></span>
        <strong aria-hidden>{isOpen ? '−' : '+'}</strong>
      </button>
      {isOpen ? <Proof e={e} index={index} p={p} /> : null}
    </>
  )
}

function ChapterView({ c, n, index, p, lang }: { c: Chapter; n: number; index: ReviewIndex; p: Page; lang: string }) {
  const cited = evidenceOf(c, index.entries)
  const months = [...new Set(cited.map(monthOf))].sort()
  return (
    <div className="rv-chapter" data-testid="review-chapter">
      <div className="rv-eyebrow">{fill(p.reviewChapter, { n: String(n).padStart(2, '0') })}&nbsp; / &nbsp;{months.map(m => monthName(m, lang)).join(' – ')}</div>
      <h2>{c.title}</h2>
      <p>{c.body}</p>
      <details>
        <summary>{fill(p.reviewEvidence, { n: cited.length })}</summary>
        {cited.map(e => <Evidence key={e.sha} e={e} index={index} p={p} />)}
      </details>
    </div>
  )
}

const num = (n: number | undefined) => (n === undefined ? '—' : n.toLocaleString())

// The period's numbers from each source: git, GitHub and the sessions AgentMon recorded. A source with no data says so instead of showing 0.
function Tiles({ s, p }: { s: Stats; p: Page }) {
  const gate = s.work ? s.work.passed + s.work.blocks : 0
  const pct = s.work?.editTurns ? Math.round((s.work.verified / s.work.editTurns) * 100) : undefined
  return (
    <div className="rv-tiles" data-testid="review-tiles">
      <article>
        <h3>{p.reviewPrs}</h3>
        {s.gh ? (
          <>
            <div className="rv-pair"><div><strong>{num(s.gh.created)}</strong>{p.reviewOpened}</div><div><strong className="good">{num(s.gh.merged)}</strong>{p.reviewMergedWord}</div></div>
            <p>{p.reviewClosed} · {num(s.gh.closed)} &nbsp; {p.reviewOpen} · {num(s.gh.open)}</p>
          </>
        ) : (
          <>
            <div className="rv-pair"><div><strong className="good">{num(s.merged)}</strong>{p.reviewMergedWord}</div></div>
            <p>{p.reviewNoGithub}</p>
          </>
        )}
      </article>
      <article>
        <h3>{p.reviewCommits}</h3>
        <strong>{num(s.commits)}</strong>
        {s.added !== undefined ? <p>{fill(p.reviewLines, { added: num(s.added), removed: num(s.removed) })}</p> : null}
        {s.reverts ? <p className="caution">{fill(p.reviewReverts, { n: s.reverts })}</p> : null}
      </article>
      <article>
        <h3>{p.reviewReleases}</h3>
        <strong>{num(s.releases.length)}</strong>
        {s.releases.length ? <p className="rv-mono">{s.releases.slice(0, 4).join(' · ')}{s.releases.length > 4 ? ' …' : ''}</p> : null}
      </article>
      <article>
        <h3>{p.reviewDecisions}</h3>
        {s.gh ? (
          <>
            <div className="rv-pair"><div><strong className="good">{num(s.gh.approved)}</strong>{p.reviewApproved}</div><div><strong className="caution">{num(s.gh.changes)}</strong>{p.reviewChangesReq}</div></div>
            <p>{p.reviewDecisionsNote}</p>
          </>
        ) : <><strong>—</strong><p>{p.reviewNoGithub}</p></>}
      </article>
      <article className="dark">
        <h3>{p.reviewGate}</h3>
        {s.work ? (
          <>
            <div className="rv-pair"><div><strong>{num(s.work.passed)}</strong>{p.reviewPassed}</div><div><strong>{num(s.work.blocks)}</strong>{p.reviewSentBack}</div></div>
            {gate ? <div className="rv-mix" aria-hidden><i style={{ flex: s.work.passed, background: '#22b386' }} /><i style={{ flex: s.work.blocks, background: '#ff855b' }} /></div> : null}
            {pct !== undefined ? <p>{fill(p.reviewVerified, { pct })}</p> : null}
          </>
        ) : <><strong>—</strong><p>{p.reviewNoWork}</p></>}
      </article>
      <article>
        <h3>{p.reviewSessions}</h3>
        {s.work ? (
          <>
            <strong>{num(s.work.sessions)}</strong>
            <p>{fill(p.reviewSessionsLine, { turns: num(s.work.turns), errors: num(s.work.errors) })}</p>
            {s.work.usd ? <p>{fill(p.reviewCost, { usd: s.work.usd.toFixed(2) })}</p> : null}
          </>
        ) : <><strong>—</strong><p>{p.reviewNoWork}</p></>}
      </article>
    </div>
  )
}

// Every project at once: the totals, and a line each, for the period chosen.
function Overview({ indexes, period, p, onPick }: { indexes: ReviewIndex[]; period: string; p: Page; onPick: (id: string) => void }) {
  const each = indexes.map(x => ({ x, s: statsOf(x, period) }))
  const total = addStats(each.map(e => e.s))
  return (
    <section className="rv-overview-box" aria-label={p.reviewOverview} data-testid="review-overview">
      <div className="rv-eyebrow">{p.reviewOverview} · {fill(p.reviewProjects, { n: indexes.length })}</div>
      <ul className="rv-projects">
        {each.map(({ x, s }) => (
          <li key={x.repo.id}>
            <button type="button" onClick={() => onPick(x.repo.id)}><b>{x.repo.name}</b></button>
            <span>{x.story?.title ? `${x.story.title} · ` : ''}{`${p.reviewMergedWord} ${num(s.gh?.merged ?? s.merged)} · ${p.reviewCommits} ${num(s.commits)} · ${p.reviewReleases} ${num(s.releases.length)}`}</span>
          </li>
        ))}
      </ul>
      <Tiles s={total} p={p} />
    </section>
  )
}

// The page's picture: a window with a pulse line in an orbit, in the hero's own colours.
const Art = () => (
  <svg className="rv-art" viewBox="0 0 390 288" aria-hidden>
    <defs>
      <linearGradient id="rv-planet" x2=".8" y2="1"><stop stopColor="#fff" /><stop offset=".4" stopColor="var(--rv-pop)" /><stop offset="1" stopColor="var(--rv-glow)" /></linearGradient>
      <linearGradient id="rv-glass" x2="1" y2="1"><stop stopColor="#424576" /><stop offset="1" stopColor="#14172e" /></linearGradient>
    </defs>
    <g className="rv-orbit" fill="none" stroke="#fff" strokeOpacity=".4"><circle cx="195" cy="144" r="120" strokeDasharray="2 7" /><circle cx="195" cy="144" r="96" /><circle cx="315" cy="144" r="8" fill="var(--rv-pop)" /><circle cx="99" cy="144" r="5" fill="#ffae68" /></g>
    <ellipse cx="195" cy="144" rx="180" ry="62" transform="rotate(-23 195 144)" stroke="#efeaff" strokeOpacity=".65" fill="none" />
    <circle cx="195" cy="144" r="81" fill="url(#rv-planet)" />
    <g transform="rotate(-8 195 144)">
      <rect x="126" y="91" width="138" height="108" rx="22" fill="#10132b" />
      <rect x="126" y="84" width="138" height="108" rx="22" fill="url(#rv-glass)" stroke="#c7c3ff" strokeWidth="2" />
      <circle cx="145" cy="101" r="4" fill="#fc8365" /><circle cx="158" cy="101" r="4" fill="#ffbc57" /><circle cx="171" cy="101" r="4" fill="var(--rv-pop)" />
      <path d="M140 146h22l12-21 16 44 17-52 14 29h27" stroke="var(--rv-pop)" fill="none" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
    </g>
    <g fill="#fff6ac">
      <path id="rv-spark" d="M0-14Q2-2 13 0Q2 2 0 14Q-2 2-13 0Q-2-2 0-14" transform="translate(60 103)" />
      <use href="#rv-spark" x="235" y="106" /><use href="#rv-spark" x="202" y="-68" />
    </g>
    <g transform="translate(300 68) rotate(11)"><circle r="28" fill="var(--rv-pop)" /><path d="M-12 0l8 8L13-9" fill="none" stroke="#161b36" strokeLinecap="round" strokeLinejoin="round" strokeWidth="6" /></g>
    <g transform="translate(80 209) rotate(12)"><rect x="-34" y="-20" width="68" height="40" rx="13" fill="#ff994c" /><path d="M-21 -7l9 7-9 7m17 1h18" stroke="#211538" fill="none" strokeLinecap="round" strokeWidth="4" /></g>
  </svg>
)

// `canAskStar` is false under `feedback: off`.
export function Review({ p, lang, canAskStar = true }: { p: Page; lang: string; canAskStar?: boolean }) {
  const { review } = useStore()
  const { repos, index, period, isLoading, isFailed } = review
  const [isAll, setAll] = useState(false)
  // Oldest first, as the story runs: 01 · Oct, 02 · Nov.
  const all = useMemo(() => Object.values(review.indexes), [review.indexes])
  const periods = useMemo(() => periodsAcross(all).reverse(), [all])
  const entries = useMemo(() => inPeriod(index?.entries ?? [], period), [index, period])
  const summary = summaryOf(entries)
  const changes = changesOf(entries)
  const shown = isAll ? changes : changes.slice(0, FIRST_CHANGES)
  const chapters = chaptersIn(index?.story, entries)
  const look = LOOKS[Math.max(0, repos?.findIndex(r => r.id === review.repoId) ?? 0) % LOOKS.length]!
  const stats = fill(p.reviewStats, { prs: summary.prs, commits: summary.commits, releases: summary.releases.length })
  const projectStats = useMemo(() => (index ? statsOf(index, period) : undefined), [index, period])
  // A month shows its first chapter in the hero, as the story's trail does; a year is the Wrapped view, under the story's lead.
  const isWrapped = isYear(period)
  const lead = period && !isWrapped ? chapters[0] : undefined
  const title = lead?.title ?? (isWrapped ? fill(p.reviewWrappedTitle, { year: period }) : period ? monthName(period, lang) : (index?.story?.title ?? index?.repo.name ?? ''))
  const summaryText = lead?.achieved ?? (isWrapped ? (index?.story?.lead ?? '') : period ? '' : (index?.story?.lead ?? p.reviewStoryHint))
  const years = useMemo(() => yearsOf(periods), [periods])
  const [isStarAsked, setStarAsked] = useState(false)
  const askStar = () => {
    if (!canAskStar || wasAsked()) return
    markAsked()
    setStarAsked(true)
  }
  const achieved = chapters.flatMap(c => (c.achieved ? [c.achieved] : []))
  const [isShareFailed, setShareFailed] = useState(false)
  const share = async () => {
    if (!index || !projectStats) return
    const card = cardOf({ project: index.repo.name, span: spanOf(entries, lang), title, lead: summaryText === p.reviewStoryHint ? undefined : summaryText, stats: projectStats, lang, labels: { prs: p.reviewCardPrs, commits: p.reviewCommits, lines: p.reviewCardLines, releases: p.reviewReleases, sentBack: p.reviewCardSentBack, verified: p.reviewCardVerified, mark: p.reviewMadeWith } })
    const isSaved = await saveCard(card, look, cardFile(index.repo.name, period)).catch(() => false)
    setShareFailed(!isSaved)
    if (isSaved) askStar()
  }

  return (
    <div className="review fade-in flex min-w-0 flex-col" data-testid="review">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="rv-eyebrow">{p.reviewEyebrow}</div>
          <h1 className="rv-title">{p.reviewHeading}</h1>
        </div>
        {index ? (
          <div className="no-print flex flex-wrap gap-2">
            <button type="button" className="rv-ghost" title={p.reviewShareHint} onClick={() => void share()} data-testid="review-share"><ImageDown size={14} aria-hidden />{p.reviewShare}</button>
            <button type="button" className="rv-primary" onClick={() => { window.print(); askStar() }}><Printer size={14} aria-hidden />{p.reviewPrint}</button>
          </div>
        ) : null}
      </div>

      {all.length > 1 ? <Overview indexes={all} period={period} p={p} onPick={id => void loadReview(id)} /> : null}

      {repos && repos.length ? (
        <div className="rv-books no-print" role="group" aria-label={p.reviewChooseProject}>
          {repos.map((r, i) => {
            const l = LOOKS[i % LOOKS.length]!
            const isShown = r.id === review.repoId
            return (
              <button key={r.id} type="button" aria-pressed={isShown} data-icon={l.icon} style={{ '--rv-swatch': l.swatch } as CSSProperties} onClick={() => void loadReview(r.id)}>
                <small>{p.reviewGitHistory}</small>
                <b>{r.name}</b>
                {isShown && index ? <span>{index.story?.title ?? stats}</span> : null}
              </button>
            )
          })}
        </div>
      ) : null}

      {isStarAsked ? (
        <div className="rv-star no-print" role="status" data-testid="review-star">
          <Star size={16} aria-hidden />
          <span>{p.reviewStarAsk}</span>
          <a href={STARS} target="_blank" rel="noopener noreferrer" onClick={() => setStarAsked(false)}>{p.reviewStarLink}</a>
          <button type="button" aria-label={p.reviewStarDismiss} title={p.reviewStarDismiss} onClick={() => setStarAsked(false)}><X size={14} aria-hidden /></button>
        </div>
      ) : null}
      {isShareFailed ? <div className="panel !border-bad bg-bad-soft px-3.5 py-2.5 text-[13px] text-bad no-print" role="status">{p.reviewShareFailed}</div> : null}
      {isFailed ? <div className="panel !border-bad bg-bad-soft px-3.5 py-2.5 text-[13px] text-bad" role="status">{p.reviewFailed}</div> : null}
      {repos && repos.length === 0 ? <p className="panel px-5 py-8 text-center text-ink-2">{p.reviewNone}</p> : null}
      {isLoading && !index ? <p className="text-[13px] text-ink-3" role="status">{p.reviewLoading}</p> : null}

      {index ? (
        <>
          <section className="rv-hero" style={{ '--rv-glow': look.glow, '--rv-pop': look.pop } as CSSProperties} aria-label={index.repo.name}>
            <Art />
            <div className="rv-eyebrow">{index.repo.name}&nbsp; / &nbsp;{spanOf(entries, lang)}</div>
            <h2>{title}</h2>
            {summaryText ? <p>{summaryText}</p> : null}
            <p className="rv-stats" data-testid="review-stats">{stats}</p>
            <div className="rv-trail no-print" role="group" aria-label={p.reviewChooseChapter}>
              <button type="button" aria-pressed={period === ''} onClick={() => { setAll(false); setPeriod('') }}>{p.reviewFullStory}</button>
              {years.map(y => (
                <button key={y} type="button" className="rv-wrapped" aria-pressed={period === y} data-testid="review-wrapped" onClick={() => { setAll(false); setPeriod(y) }}>
                  {fill(p.reviewWrapped, { year: y })}
                </button>
              ))}
              {periods.map((m, i) => (
                <button key={m} type="button" aria-pressed={m === period} onClick={() => { setAll(false); setPeriod(m) }}>
                  {`${String(i + 1).padStart(2, '0')} · ${shortMonth(m, lang)}`}
                </button>
              ))}
            </div>
          </section>

          {projectStats ? (
            <section className="rv-behind" aria-label={p.reviewBehind}>
              <div className="rv-behind-head"><h2>{p.reviewBehind}</h2><span>{p.reviewSources}</span></div>
              <Tiles s={projectStats} p={p} />
              <CostChart index={index} period={period} p={p} lang={lang} />
              <small>{p.reviewWorkNote}</small>
            </section>
          ) : null}

          <div className="rv-book">
            <article className="rv-chapters">
              {chapters.length
                ? chapters.map(c => <ChapterView key={c.title} c={c} n={(index.story?.chapters.indexOf(c) ?? 0) + 1} index={index} p={p} lang={lang} />)
                : <p className="rv-hint" data-testid="review-hint">{index.story ? p.reviewNoChanges : p.reviewStoryHint}</p>}
            </article>
            <aside className="rv-achieved">
              <div className="rv-eyebrow">{index.repo.name}</div>
              <h2>{p.reviewAchieved}</h2>
              <ul>
                {(achieved.length ? achieved : [stats, ...(summary.releases.length ? [`${p.reviewReleases}: ${summary.releases.slice(0, 6).join(', ')}${summary.releases.length > 6 ? ' …' : ''}`] : [])]).map(t => <li key={t}>{t}</li>)}
              </ul>
              {index.story?.next ? <><h3>{p.reviewNext}</h3><p>{index.story.next}</p></> : null}
            </aside>
          </div>

          <div className="rv-source">
            {fill(p.reviewSource, { ref: index.ref, sha: index.sha.slice(0, 7) })}
            {index.isCut ? ` ${fill(p.reviewCut, { n: index.entries.length })}` : ''}
          </div>

          <details className="rv-all" aria-label={p.reviewChanges}>
            <summary>{fill(p.reviewAllChanges, { n: changes.length })}</summary>
            {changes.length === 0 ? <p className="rv-hint">{p.reviewNoChanges}</p> : shown.map(e => <Evidence key={e.sha} e={e} index={index} p={p} />)}
            {shown.length < changes.length ? <button type="button" className="chip no-print mt-2" onClick={() => setAll(true)}>{fill(p.reviewMore, { n: changes.length })}</button> : null}
            {summary.routine ? <p className="mt-3 text-xs text-ink-3">{fill(p.reviewRoutine, { n: summary.routine })}</p> : null}
          </details>

          {index.notes?.length ? (
            <details className="panel no-print mt-4 px-5 py-3 text-xs text-warn" data-testid="review-notes">
              <summary className="cursor-pointer font-semibold">{fill(p.reviewNotes, { n: index.notes.length })}</summary>
              <ul className="mt-2 flex flex-col gap-1 font-mono">{index.notes.map((x, i) => <li key={i}>{`${x.at || 'file'}: ${x.kind}${x.detail ? ` ${x.detail}` : ''}`}</li>)}</ul>
            </details>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
