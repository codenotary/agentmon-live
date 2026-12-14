import { BookOpen, ExternalLink, GitCommitHorizontal, GitPullRequest, Printer, Tag } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'

import { fill } from '../kpi.ts'
import type { Page } from '../labels.ts'
import { changesOf, chaptersIn, dayOf, evidenceOf, inPeriod, linkOf, monthName, monthOf, periodsOf, summaryOf, type ReviewEntry, type ReviewIndex } from '../review.ts'
import { loadReview, setPeriod, useStore } from '../store.ts'

// shortcut: a long month lists its first 60 changes until asked for all; page the list if a project merges far more.
const FIRST_CHANGES = 60

function Ext({ href, children }: { href: string | undefined; children: ReactNode }) {
  return href ? <a className="inline-flex items-center gap-1 underline decoration-line underline-offset-2 hover:text-ink" href={href} target="_blank" rel="noopener noreferrer">{children}<ExternalLink size={11} aria-hidden /></a> : <span>{children}</span>
}

// One change and where it can be checked: the PR or commit, and the first release that has it.
function Change({ e, url, p }: { e: ReviewEntry; url: string | undefined; p: Page }) {
  return (
    <li className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 border-t border-line py-2 text-[13px] first:border-t-0" data-testid="review-change">
      <time className="w-[88px] flex-none font-mono text-[11px] text-ink-3" dateTime={e.at}>{dayOf(e)}</time>
      <span className="min-w-[min(16rem,100%)] flex-1 [overflow-wrap:anywhere]">
        {e.isRevert ? <span className="mr-1.5 rounded bg-warn-soft px-1.5 py-px text-[11px] text-warn">{p.reviewRevert}</span> : null}
        {e.title}
      </span>
      <span className="flex flex-none items-center gap-3 font-mono text-[11px] text-ink-2">
        {e.pr !== undefined ? <Ext href={linkOf(url, 'pull', e.pr)}><GitPullRequest size={11} aria-hidden />#{e.pr}</Ext> : <Ext href={linkOf(url, 'commit', e.sha)}><GitCommitHorizontal size={11} aria-hidden />{e.sha.slice(0, 7)}</Ext>}
        {e.tag ? <Ext href={linkOf(url, 'tag', e.tag)}><Tag size={11} aria-hidden />{fill(p.reviewIn, { tag: e.tag })}</Ext> : <span className="text-ink-3">{p.reviewUnreleased}</span>}
      </span>
    </li>
  )
}

function Story({ index, entries, p, lang }: { index: ReviewIndex; entries: ReviewEntry[]; p: Page; lang: string }) {
  const chapters = chaptersIn(index.story, entries)
  if (chapters.length === 0) return null
  return (
    <section className="panel p-6" aria-label={p.reviewEyebrow} data-testid="review-story">
      <ol className="flex flex-col gap-7">
        {chapters.map(c => {
          // Its place in the whole story, also when a month shows only some chapters.
          const i = index.story?.chapters.indexOf(c) ?? 0
          const cited = evidenceOf(c, index.entries)
          const months = [...new Set(cited.map(monthOf))].sort()
          return (
            <li key={`${i}-${c.title}`} className="review-chapter">
              <span className="eyebrow">{`${String(i + 1).padStart(2, '0')} · ${months.map(m => monthName(m, lang)).join(' – ')}`}</span>
              <h2 className="mt-1 font-display text-xl leading-tight font-bold text-heading">{c.title}</h2>
              <p className="mt-2 max-w-[68ch] text-[15px] leading-relaxed text-ink-2 whitespace-pre-line">{c.body}</p>
              <details className="mt-3 rounded-lg bg-surface-1 px-3 py-2">
                <summary className="cursor-pointer text-xs font-semibold text-ink-2">{fill(p.reviewEvidence, { n: cited.length })}</summary>
                <ul className="mt-1">{cited.map(e => <Change key={e.sha} e={e} url={index.repo.url} p={p} />)}</ul>
              </details>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

export function Review({ p, lang }: { p: Page; lang: string }) {
  const { review } = useStore()
  const { repos, index, period, isLoading, isFailed } = review
  const [isAll, setAll] = useState(false)
  const periods = useMemo(() => periodsOf(index?.entries ?? []), [index])
  const entries = useMemo(() => inPeriod(index?.entries ?? [], period), [index, period])
  const summary = summaryOf(entries)
  const changes = changesOf(entries)
  const shown = isAll ? changes : changes.slice(0, FIRST_CHANGES)
  const chapters = chaptersIn(index?.story, entries)
  const achieved = chapters.flatMap(c => (c.achieved ? [c.achieved] : []))

  return (
    <div className="review fade-in flex min-w-0 flex-col gap-4" data-testid="review">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <span className="eyebrow">{p.reviewEyebrow}</span>
          <h1 className="font-display text-3xl leading-tight font-extrabold text-heading">{index?.story?.title ?? p.reviewHeading}</h1>
        </div>
        {index ? <button type="button" className="icon-btn no-print" onClick={() => window.print()}><Printer size={13} aria-hidden />{p.reviewPrint}</button> : null}
      </div>
      {repos && repos.length > 1 ? (
        <div className="no-print flex flex-wrap gap-1.5" role="group" aria-label={p.reviewEyebrow}>
          {repos.map(r => <button key={r.id} type="button" className="chip" aria-pressed={r.id === review.repoId} onClick={() => void loadReview(r.id)}>{r.name}</button>)}
        </div>
      ) : null}
      {isFailed ? <div className="panel !border-bad bg-bad-soft px-3.5 py-2.5 text-[13px] text-bad" role="status">{p.reviewFailed}</div> : null}
      {repos && repos.length === 0 ? <p className="panel px-5 py-8 text-center text-ink-2">{p.reviewNone}</p> : null}
      {isLoading && !index ? <p className="text-[13px] text-ink-3" role="status">{p.reviewLoading}</p> : null}
      {index ? (
        <>
          <section className="review-hero panel px-6 py-5">
            <span className="eyebrow">{`${index.repo.name} · ${period ? monthName(period, lang) : p.reviewAll}`}</span>
            {index.story?.lead && !period ? <p className="mt-2 max-w-[75ch] text-[15px] leading-relaxed text-ink-2">{index.story.lead}</p> : null}
            <p className="mt-2 font-mono text-xs text-ink-2" data-testid="review-stats">{fill(p.reviewStats, { prs: summary.prs, commits: summary.commits, releases: summary.releases.length })}</p>
            <div className="no-print mt-3 flex flex-wrap gap-1.5" role="group" aria-label={p.reviewAll}>
              {['', ...periods].map(m => <button key={m || 'all'} type="button" className="chip" aria-pressed={m === period} onClick={() => { setAll(false); setPeriod(m) }}>{m ? monthName(m, lang) : p.reviewAll}</button>)}
            </div>
          </section>
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-4">
              <Story index={index} entries={entries} p={p} lang={lang} />
              {!index.story ? <div className="panel no-print flex gap-3 px-4 py-3 text-[13px] text-ink-2" data-testid="review-hint"><BookOpen size={15} className="mt-0.5 flex-none text-signal" aria-hidden />{p.reviewStoryHint}</div> : null}
              <section className="panel p-5" aria-label={p.reviewChanges}>
                <h2 className="mb-2 font-display text-base font-bold text-heading">{p.reviewChanges}</h2>
                {changes.length === 0 ? <p className="text-[13px] text-ink-3">{p.reviewNoChanges}</p> : <ul>{shown.map(e => <Change key={e.sha} e={e} url={index.repo.url} p={p} />)}</ul>}
                {shown.length < changes.length ? <button type="button" className="chip no-print mt-2" onClick={() => setAll(true)}>{fill(p.reviewMore, { n: changes.length })}</button> : null}
                {summary.routine ? <p className="mt-3 text-xs text-ink-3">{fill(p.reviewRoutine, { n: summary.routine })}</p> : null}
              </section>
            </div>
            <aside className="flex min-w-0 flex-col gap-4">
              {achieved.length ? (
                <section className="panel p-5" aria-label={p.reviewAchieved}>
                  <h2 className="mb-2 font-display text-base font-bold text-heading">{p.reviewAchieved}</h2>
                  <ul className="flex flex-col gap-2 text-[13px] text-ink-2">{achieved.map((a, i) => <li key={i} className="review-done">{a}</li>)}</ul>
                  {index.story?.next ? <><h3 className="mt-4 mb-1 text-[13px] font-bold text-heading">{p.reviewNext}</h3><p className="text-[13px] text-ink-2">{index.story.next}</p></> : null}
                </section>
              ) : null}
              {summary.releases.length ? (
                <section className="panel p-5" aria-label={p.reviewReleases}>
                  <h2 className="mb-2 font-display text-base font-bold text-heading">{p.reviewReleases}</h2>
                  <ul className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs">{summary.releases.map(t => <li key={t}><Ext href={linkOf(index.repo.url, 'tag', t)}>{t}</Ext></li>)}</ul>
                </section>
              ) : null}
              {index.notes?.length ? (
                <details className="panel px-5 py-3 text-xs text-warn no-print" data-testid="review-notes">
                  <summary className="cursor-pointer font-semibold">{fill(p.reviewNotes, { n: index.notes.length })}</summary>
                  <ul className="mt-2 flex flex-col gap-1 font-mono">{index.notes.map((n, i) => <li key={i}>{`${n.at || 'file'}: ${n.kind}${n.detail ? ` ${n.detail}` : ''}`}</li>)}</ul>
                </details>
              ) : null}
            </aside>
          </div>
          <p className="text-xs text-ink-3">
            {fill(p.reviewSource, { ref: index.ref, sha: index.sha.slice(0, 7) })}
            {index.isCut ? ` ${fill(p.reviewCut, { n: index.entries.length })}` : ''}
          </p>
        </>
      ) : null}
    </div>
  )
}
