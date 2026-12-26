import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { makeGithub, makeRepos, parseActivity, parseLog, parsePrs, readIndex, readReview, readWork, repoOf, shapeReview, shapeRows, webOf } from '../../server/review.mjs'
import { costsOf, foldersOf, readSpend } from '../../server/spend.mjs'
import { addStats, cardFile, cardOf, chaptersIn, costTicks, timelineOf, inside, isYear, yearsOf, compact, wrapText, changesOf, evidenceOf, inPeriod, linkOf, monthName, monthOfTime, periodsAcross, periodsOf, pricedPrs, repoFor, shortMonth, shownOf, spanOf, spentIn, statsOf, summaryOf, wholeSince } from '../../web/src/review.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const WEB = join(HERE, '../../server/web.mjs')
const CHECK = join(HERE, '../../server/review-check.mjs')
const hasGit = spawnSync('git', ['--version']).status === 0
// The demo's story cites commits of main's whole history: a shallow clone (CI's default checkout) has too few of them.
const hasHistory = hasGit && spawnSync('git', ['-C', join(HERE, '../..'), 'rev-parse', '--is-shallow-repository'], { encoding: 'utf8' }).stdout.trim() === 'false'

test('static Review demo ships the page and public git evidence without session data', { skip: !hasHistory }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmon-demo-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  execFileSync(process.execPath, [join(HERE, '../../scripts/review-demo.mjs'), dir], {
    env: { ...process.env, AGENTMON_REVIEW_GITHUB: 'off' },
  })
  const read = file => readFileSync(join(dir, file), 'utf8')
  assert.match(read('index.html'), /data-review-demo/)
  for (const file of ['app.js', 'vendor.js', 'app.css', 'favicon.ico']) assert.ok(read(file).length)
  const fonts = [...read('app.css').matchAll(/url\(["']?(fonts\/[^"')]+)/g)]
  assert.ok(fonts.length)
  for (const [, font] of fonts) assert.ok(read(font).length)
  const json = file => {
    const text = read(file)
    assert.doesNotMatch(text, /Users|[a-z]:[\\\/](?!\/)|\\\\|(?:^|[\s"])\/(?:[\w.-]+\/|home\b|tmp\b|var\b|mnt\b|opt\b)/i)
    return JSON.parse(text)
  }
  const [repo] = json('reviews').repos
  assert.match(repo.id, /^[a-f0-9]{16}$/)
  assert.deepEqual(repo.sessions, [])
  const index = json('review/' + repo.id)
  assert.equal(index.repo.id, repo.id)
  assert.deepEqual(index.work, [])
  assert.equal(index.prs, undefined)
  assert.ok(index.story.chapters.length)
  for (const chapter of index.story.chapters) {
    assert.ok(chapter.evidence.length)
    for (const sha of chapter.evidence) assert.ok(index.entries.some(e => e.sha === sha))
  }
})

const children = []
after(() => {
  for (const c of children) c.kill()
})

const F = '\x1f'
const R = '\x1e\n'
const sha = c => c.repeat(40)
const record = (h, at, parents, refs, subject, body = '') => [h, at, parents, refs, subject, body].join(F) + R

// A project with a PR merge, a squash merge, a release, a version bump and a revert, all on main.
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'agentmon-review-'))
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' }
  const g = (args, date) => execFileSync('git', ['-C', dir, ...args], { env: { ...env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) }, encoding: 'utf8' }).trim()
  g(['init', '-q', '-b', 'main'])
  g(['config', 'commit.gpgsign', 'false'])
  g(['config', 'tag.gpgsign', 'false'])
  g(['remote', 'add', 'origin', 'https://tok:secret@github.com/acme/widget.git'])
  const commit = (msg, date) => {
    writeFileSync(join(dir, 'f.txt'), `${msg}\n${date}\n`)
    g(['add', '.'])
    g(['commit', '-q', '-m', msg], date)
    return g(['rev-parse', 'HEAD'])
  }
  const first = commit('Add the widget', '2026-10-28T10:00:00+01:00')
  g(['switch', '-q', '-c', 'feat'])
  commit('Teach the widget to count', '2026-11-03T10:00:00+01:00')
  g(['switch', '-q', 'main'])
  g(['merge', '-q', '--no-ff', 'feat', '-m', 'Merge pull request #7 from acme/feat\n\nThe widget counts'], '2026-11-04T10:00:00+01:00')
  const merge = g(['rev-parse', 'HEAD'])
  commit('Bump the version for counting', '2026-11-04T11:00:00+01:00')
  g(['tag', 'v0.2.0'])
  commit('Show the count in the header (#9)', '2026-12-02T09:00:00+01:00')
  commit('Revert "Show the count in the header (#9)"', '2026-12-03T09:00:00+01:00')
  return { dir, first, merge, g }
}

test('the log reads PR merges, squash merges, the first release of each commit, and the routine ones', () => {
  const log = [
    record(sha('a'), '2026-12-03T09:00:00+01:00', sha('b'), 'HEAD -> main', 'Revert "Show the count"'),
    record(sha('b'), '2026-12-02T09:00:00+01:00', sha('c'), '', 'Show the count (#9)'),
    record(sha('c'), '2026-11-04T11:00:00+01:00', sha('d'), 'tag: v0.2.0, origin/main', 'Bump the version'),
    record(sha('d'), '2026-11-04T10:00:00+01:00', `${sha('e')} ${sha('f')}`, '', 'Merge pull request #7 from acme/feat', '\nThe widget counts\n'),
    record(sha('e'), '2026-10-28T10:00:00+01:00', '', 'tag: v0.1.0', 'Add the widget'),
  ].join('')
  const [revert, squash, bump, merge, first] = parseLog(log)
  assert.equal(revert.isRevert, true)
  assert.equal(revert.tag, undefined)
  assert.equal(squash.pr, 9)
  assert.equal(bump.isRoutine, true)
  assert.deepEqual(bump.released, ['v0.2.0'])
  assert.deepEqual({ pr: merge.pr, title: merge.title, tag: merge.tag, isMerge: merge.isMerge }, { pr: 7, title: 'The widget counts', tag: 'v0.2.0', isMerge: undefined })
  assert.equal(first.tag, 'v0.1.0')
  assert.equal(parseLog('garbage\x1e').length, 0)
})

test('only a GitHub origin gets a web address, and never its user or token', () => {
  assert.equal(webOf('https://tok:secret@github.com/acme/widget.git'), 'https://github.com/acme/widget')
  assert.equal(webOf('git@github.com:acme/widget.git'), 'https://github.com/acme/widget')
  assert.equal(webOf('ssh://git@github.com/acme/widget'), 'https://github.com/acme/widget')
  assert.equal(webOf('https://gitlab.example.com/acme/widget.git'), undefined)
  assert.equal(webOf('https://github.com/acme/widget/../x'), undefined)
  assert.equal(webOf(undefined), undefined)
})

test('a review keeps only chapters that cite changes of this history, within its limits', () => {
  const entries = [{ sha: sha('a'), at: '2026-12-03', title: 'x' }, { sha: sha('b'), at: '2026-11-02', title: 'y', pr: 9 }, { sha: `${'c'.repeat(7)}1${'0'.repeat(32)}`, at: '2026-11-01', title: 'z' }, { sha: `${'c'.repeat(7)}2${'0'.repeat(32)}`, at: '2026-11-01', title: 'w' }]
  const { story, notes } = shapeReview({
    title: ' Story ',
    lead: 'L'.repeat(5000),
    chapters: [
      { title: 'One', body: 'Body', achieved: 'Done', evidence: ['#9', 'aaaaaaa', 'aaaaaaaa', '#404', 'ccccccc', '<b>'] },
      { title: 'Two', body: 'Body', evidence: ['deadbee'] },
      { title: '', body: 'No title', evidence: ['#9'] },
      'not an object',
    ],
  }, entries)
  assert.equal(story.title, 'Story')
  assert.equal(story.lead.length, 1200)
  assert.deepEqual(story.chapters, [{ title: 'One', body: 'Body', achieved: 'Done', evidence: [sha('b'), sha('a')] }])
  // An unknown PR, an ambiguous prefix and no sha at all are named; so is each chapter left out.
  assert.deepEqual(notes.map(n => n.detail ?? n.kind), ['#404', 'ccccccc', '<b>', 'deadbee', 'cites no commit or PR of this history, left out', 'needs a title and a body, left out', 'not an object'])
  assert.deepEqual(shapeReview([], entries).notes, [{ at: '', kind: 'not a JSON object' }])
  assert.equal(shapeReview({ chapters: Array.from({ length: 30 }, () => ({ title: 't', body: 'b', evidence: ['#9'] })) }, entries).story.chapters.length, 24)
})

test('periods, summaries and chapters follow the months of the changes they cite', () => {
  const entries = [
    { sha: '1', at: '2026-12-03T09:00:00+01:00', title: 'Revert', isRevert: true },
    { sha: '2', at: '2026-12-02T09:00:00+01:00', title: 'Header', pr: 9 },
    { sha: '3', at: '2026-11-04T11:00:00+01:00', title: 'Bump', isRoutine: true, released: ['v0.2.0'] },
    { sha: '4', at: '2026-11-04T10:00:00+01:00', title: 'Count', pr: 7, tag: 'v0.2.0' },
    { sha: '5', at: '2026-10-31T23:30:00+01:00', title: 'Add' },
  ]
  assert.deepEqual(periodsOf(entries), ['2026-12', '2026-11', '2026-10'])
  assert.deepEqual(summaryOf(entries), { prs: 2, commits: 2, releases: ['v0.2.0'], reverts: 1 })
  assert.deepEqual(changesOf(inPeriod(entries, '2026-11')).map(e => e.sha), ['4'])
  const story = { chapters: [{ title: 'A', body: 'b', evidence: ['5', '4'] }, { title: 'B', body: 'b', evidence: ['2'] }] }
  assert.deepEqual(chaptersIn(story, inPeriod(entries, '2026-10')).map(c => c.title), ['A'])
  assert.deepEqual(chaptersIn(story, inPeriod(entries, '')).map(c => c.title), ['A', 'B'])
  assert.deepEqual(chaptersIn(undefined, entries), [])
  assert.deepEqual(evidenceOf(story.chapters[0], entries).map(e => e.title), ['Add', 'Count'])
  assert.equal(monthName('2026-11', 'en'), 'November 2026')
  assert.equal(monthName('bad', 'en'), 'bad')
  assert.equal(shortMonth('2026-11', 'en'), 'Nov')
  // The hero's dates run from the first change shown to the last, by each commit's own day.
  assert.equal(spanOf(entries, 'en'), 'Oct 31 – Dec 3, 2026')
  assert.equal(spanOf(inPeriod(entries, '2026-11'), 'en'), 'Nov 4, 2026')
  assert.equal(spanOf([], 'en'), '')
})

test('links go to the project\'s GitHub page only, and the review opens on the shown session\'s project', () => {
  const url = 'https://github.com/acme/widget'
  assert.equal(linkOf(url, 'pull', 7), `${url}/pull/7`)
  assert.equal(linkOf(url, 'commit', 'abc'), `${url}/commit/abc`)
  assert.equal(linkOf(url, 'tag', 'v1/x'), `${url}/releases/tag/v1%2Fx`)
  assert.equal(linkOf('javascript:alert(1)', 'pull', 7), undefined)
  assert.equal(linkOf(undefined, 'pull', 7), undefined)
  const repos = [{ id: 'a', name: 'a', sessions: ['s1'] }, { id: 'b', name: 'b', sessions: ['s2'] }]
  assert.equal(repoFor(repos, 's2', ''), 'b')
  assert.equal(repoFor(repos, 's2', 'a'), 'a')
  assert.equal(repoFor(repos, undefined, 'gone'), 'a')
  assert.equal(repoFor([], 's1', ''), '')
})

test('a project reads the same from its worktrees, and its index follows main', { skip: !hasGit }, async () => {
  const { dir, merge, g } = makeRepo()
  const tree = join(mkdtempSync(join(tmpdir(), 'agentmon-tree-')), 'wt')
  g(['worktree', 'add', '-q', '-b', 'side', tree, 'main~1'])
  mkdirSync(join(dir, 'sub'), { recursive: true })
  const [main, sub, other] = await Promise.all([repoOf(dir), repoOf(join(dir, 'sub')), repoOf(tree)])
  assert.match(main.id, /^[0-9a-f]{16}$/)
  assert.equal(sub.id, main.id)
  assert.equal(other.id, main.id)
  assert.equal(main.name, dir.split(/[\\/]/).at(-1))
  assert.equal(await repoOf(tmpdir()), undefined)
  // A worktree says which branch it is on; the main checkout, which changes branches, does not.
  assert.deepEqual((await foldersOf(dir)).map(f => f.branch), [undefined, undefined, 'side'])
  // From the worktree too, the index reads main, not the worktree's branch.
  const index = await readIndex(other)
  assert.equal(index.ref, 'main')
  assert.equal(index.repo.url, 'https://github.com/acme/widget')
  assert.deepEqual(index.entries.map(e => e.title), ['Revert "Show the count in the header (#9)"', 'Show the count in the header (#9)', 'Bump the version for counting', 'The widget counts', 'Add the widget'])
  assert.equal(index.entries[3].sha, merge)
  assert.equal(index.entries[3].tag, 'v0.2.0')
  const list = await makeRepos()([['s1', dir], ['s2', tree], ['s3', tmpdir()], ['s4', 5]])
  assert.deepEqual(list.map(r => [r.id, r.sessions]), [[main.id, ['s1', 's2']]])
})

test('a review file is read for its project only, and the check names what it left out', { skip: !hasGit }, async () => {
  const { dir, merge } = makeRepo()
  const reviews = mkdtempSync(join(tmpdir(), 'agentmon-reviews-'))
  const repo = await repoOf(dir)
  const index = await readIndex(repo)
  assert.deepEqual(readReview(reviews, index), {})
  writeFileSync(join(reviews, `${repo.id}.json`), JSON.stringify({ chapters: [{ title: 'Counting', body: 'It counts.', evidence: ['#7', merge.slice(0, 9)] }, { title: 'X', body: 'Y', evidence: ['#99'] }] }))
  const { story, notes } = readReview(reviews, index)
  assert.deepEqual(story.chapters[0].evidence, [merge])
  assert.equal(notes.length, 2)
  const env = { ...process.env, AGENTMON_REVIEWS: reviews }
  const check = spawnSync(process.execPath, [CHECK, 'check', dir], { env, encoding: 'utf8' })
  assert.equal(check.status, 1)
  assert.match(check.stdout, /#99/)
  const shown = JSON.parse(spawnSync(process.execPath, [CHECK, 'index', dir], { env, encoding: 'utf8' }).stdout)
  assert.equal(shown.file, join(reviews, `${repo.id}.json`))
  assert.equal(shown.entries[3].sha, merge.slice(0, 10))
  writeFileSync(join(reviews, `${repo.id}.json`), '{')
  assert.match(readReview(reviews, index).notes[0].kind, /^bad JSON/)
})

test('activity counts every commit and its lines by month, and PRs and session rows keep only what the page adds up', () => {
  const log = '\x1e2026-11-03T10:00:00+01:00\n\n 2 files changed, 10 insertions(+), 3 deletions(-)\n\x1e2026-11-04T10:00:00+01:00\n\n 1 file changed, 1 insertion(+)\n\x1e2026-12-01T09:00:00+01:00\n\x1ebad\n'
  assert.deepEqual(parseActivity(log), { '2026-11': { commits: 2, added: 11, removed: 3 }, '2026-12': { commits: 1, added: 0, removed: 0 } })
  assert.deepEqual(parsePrs([
    { number: 7, state: 'MERGED', createdAt: '2026-11-01T10:00:00Z', mergedAt: '2026-11-04T10:00:00Z', closedAt: '2026-11-04T10:00:00Z', reviewDecision: 'APPROVED', title: 'Count', headRefName: 'feat/count', body: 'not kept' },
    { number: 8, state: 'ODD', createdAt: '2026-12-01T10:00:00Z', reviewDecision: '' },
    { number: 'x', createdAt: '2026-12-01T10:00:00Z' },
    { number: 9 },
  ]), [
    { n: 7, state: 'MERGED', created: '2026-11-01T10:00:00Z', title: 'Count', branch: 'feat/count', merged: '2026-11-04T10:00:00Z', closed: '2026-11-04T10:00:00Z', decision: 'APPROVED' },
    { n: 8, state: 'OPEN', created: '2026-12-01T10:00:00Z' },
  ])
  assert.deepEqual(parsePrs('nope'), [])
  assert.deepEqual(shapeRows([{ at: 5, turns: 2.4, verified: -1, usd: 1.234, prompt: 'secret' }, { turns: 1 }]), [{ at: 5, turns: 2, editTurns: 0, verified: 0, passed: 0, blocks: 0, calls: 0, errors: 0, usd: 1.23 }])
})

test('the session records are read by folder, and a broken or unnamed file is left out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmon-work-'))
  writeFileSync(join(dir, '00000000000000a1.json'), JSON.stringify({ v: 1, cwd: 'D:/x', rows: [{ at: 1, turns: 3 }] }))
  writeFileSync(join(dir, '00000000000000a2.json'), '{')
  writeFileSync(join(dir, 'other.json'), JSON.stringify({ cwd: 'D:/y', rows: [] }))
  writeFileSync(join(dir, '00000000000000a3.json'), JSON.stringify({ rows: [] }))
  assert.deepEqual(readWork(dir).map(w => [w.cwd, w.rows.length]), [['D:/x', 1]])
  assert.deepEqual(readWork(join(dir, 'none')), [])
})

test('GitHub is asked once per ten minutes per project, and never when it is off or the origin is elsewhere', async () => {
  let t = 0
  const github = makeGithub(() => t)
  const before = process.env.AGENTMON_REVIEW_GITHUB
  process.env.AGENTMON_REVIEW_GITHUB = 'off'
  const index = { repo: { id: 'a', url: 'https://github.com/acme/widget' } }
  assert.equal(await github(index), undefined)
  const first = github(index)
  t = 60_000
  assert.equal(github(index), first)
  assert.equal(await github({ repo: { id: 'b', url: 'https://gitlab.com/a/b' } }), undefined)
  if (before === undefined) delete process.env.AGENTMON_REVIEW_GITHUB
  else process.env.AGENTMON_REVIEW_GITHUB = before
})

test('a release tagged on a release branch counts for the commits it forked from, and a new tag reads the history again', async () => {
  const { dir, g } = makeRepo()
  const repo = { id: 'rel', name: 'widget', root: dir }
  const cache = new Map()
  const before = await readIndex(repo, cache)
  const fork = g(['rev-parse', 'HEAD~1'])
  assert.equal(before.entries.find(e => e.sha === fork).tag, undefined)
  // A release branch from the commit before the newest, tagged there and merged back.
  g(['switch', '-q', '-c', 'release', fork])
  writeFileSync(join(dir, 'r.txt'), 'release\n')
  g(['add', '.'])
  g(['commit', '-q', '-m', 'Prepare the release'], '2026-12-04T09:00:00+01:00')
  g(['tag', 'v0.3.0'])
  g(['switch', '-q', 'main'])
  g(['merge', '-q', '--no-ff', 'release', '-m', 'Merge branch release'], '2026-12-05T09:00:00+01:00')
  const merged = await readIndex(repo, cache)
  const byTitle = t => merged.entries.find(e => e.title === t)
  assert.equal(byTitle('Show the count in the header (#9)').tag, 'v0.3.0')
  assert.deepEqual(byTitle('Show the count in the header (#9)').released, ['v0.3.0'])
  // The newest commit before the merge was not on the release branch: still unreleased.
  assert.equal(byTitle('Revert "Show the count in the header (#9)"').tag, undefined)
  // A tag on the commit already read: the next read sees it without a new commit.
  g(['tag', 'v0.4.0'])
  const tagged = await readIndex(repo, cache)
  assert.notEqual(tagged, merged)
  assert.equal(tagged.entries[0].tag, 'v0.4.0')
  assert.equal(await readIndex(repo, cache), tagged)
})

test('stats come from each source that has data, by period, and add up across projects', () => {
  const at = (iso) => Date.parse(iso)
  const index = {
    repo: { id: 'a', name: 'a' }, ref: 'main', sha: 'x', isCut: false,
    entries: [{ sha: '1', at: '2026-11-04T10:00:00+01:00', title: 'Count', pr: 7, released: ['v1'] }, { sha: '2', at: '2026-12-02T10:00:00+01:00', title: 'Revert', isRevert: true }],
    activity: { '2026-11': { commits: 4, added: 40, removed: 4 }, '2026-12': { commits: 1, added: 0, removed: 9 } },
    prs: [
      { n: 7, state: 'MERGED', created: '2026-10-30T10:00:00Z', merged: '2026-11-04T10:00:00Z', decision: 'APPROVED' },
      { n: 8, state: 'CLOSED', created: '2026-11-10T10:00:00Z', closed: '2026-11-12T10:00:00Z' },
      { n: 9, state: 'OPEN', created: '2026-11-20T10:00:00Z' },
    ],
    work: [{ at: at('2026-11-10T12:00:00'), turns: 5, editTurns: 4, verified: 3, passed: 2, blocks: 1, calls: 30, errors: 2, usd: 1.5 }, { at: at('2026-12-01T12:00:00'), turns: 2, editTurns: 0, verified: 0, passed: 1, blocks: 0, calls: 3, errors: 0 }],
  }
  const nov = statsOf(index, '2026-11')
  assert.deepEqual(nov, {
    projects: 1, merged: 1, releases: ['v1'], reverts: 0, commits: 4, added: 40, removed: 4,
    gh: { created: 2, merged: 1, closed: 1, open: 1, approved: 1, changes: 0 },
    work: { sessions: 1, turns: 5, passed: 2, blocks: 1, editTurns: 4, verified: 3, errors: 2 },
  })
  const bare = statsOf({ ...index, activity: undefined, prs: undefined, work: undefined }, '')
  assert.deepEqual(bare, { projects: 1, merged: 1, releases: ['v1'], reverts: 1 })
  const total = addStats([statsOf(index, ''), bare])
  assert.equal(total.projects, 2)
  assert.equal(total.merged, 2)
  assert.equal(total.commits, 5)
  assert.equal(total.gh, undefined)
  assert.equal(addStats([statsOf(index, ''), statsOf(index, '')]).gh.created, 6)
  assert.equal(total.work.sessions, 2)
  assert.equal(monthOfTime(at('2026-11-10T12:00:00')), '2026-11')
  // A PR opened in October, with no commit or session then, still gives October a period.
  assert.deepEqual(periodsAcross([index]), ['2026-12', '2026-11', '2026-10'])
  // One project without GitHub data: the merged PRs of all come from git, so neither project's drop out.
  const mixed = addStats([statsOf(index, '2026-11'), { ...bare, merged: 3 }])
  assert.equal(mixed.gh, undefined)
  assert.equal(mixed.merged, 4)
  assert.equal(addStats([statsOf(index, '2026-11')]).gh.merged, 1)
})

test('the share card shows the numbers each source has, never the cost, and wraps and names safely', () => {
  const labels = { prs: 'PRs merged', commits: 'Commits', lines: 'Lines', releases: 'Releases', sentBack: 'Sent back', verified: 'Verified', mark: 'Made with AgentMon Live' }
  const full = { projects: 1, merged: 3, releases: ['v1', 'v2'], reverts: 0, commits: 516, added: 125774, removed: 15909, gh: { created: 9, merged: 8, closed: 0, open: 1, approved: 2, changes: 0 }, work: { sessions: 4, turns: 30, passed: 20, blocks: 7, editTurns: 10, verified: 7, errors: 1, usd: 99.5 } }
  const card = cardOf({ project: 'widget', span: 'Nov 3 – Dec 2, 2026', title: 'Counting', lead: 'It counts.', stats: full, lang: 'en', labels })
  assert.equal(card.lead, 'It counts.')
  assert.deepEqual(card.tiles, [
    { value: '8', label: 'PRs merged' },
    { value: '516', label: 'Commits' },
    { value: '+125.8K −15.9K', label: 'Lines' },
    { value: '2', label: 'Releases' },
    { value: '7', label: 'Sent back' },
    { value: '70%', label: 'Verified' },
  ])
  assert.ok(!JSON.stringify(card).includes('99.5'))
  // Git alone: the merged PRs from git, no lines, done gate or verified share.
  const bare = cardOf({ project: 'w', span: '', title: 't', stats: { projects: 1, merged: 3, releases: [], reverts: 0 }, lang: 'en', labels })
  assert.deepEqual(bare.tiles.map(t => t.value), ['3', '0'])
  assert.equal(compact(1500, 'de'), '1500')
  const measure = s => s.length
  assert.deepEqual(wrapText(measure, 'one two three four', 9, 3), ['one two', 'three', 'four'])
  assert.deepEqual(wrapText(measure, 'one two three four five', 9, 2), ['one two', 'three…'])
  assert.deepEqual(wrapText(measure, 'incomprehensibilities', 8, 1), ['incompr…'])
  assert.deepEqual(wrapText(measure, '', 8, 2), [])
  assert.equal(cardFile('agentmon-live', '2026-11'), 'agentmon-live-review-2026-11.png')
  assert.equal(cardFile('../my repo', ''), 'my-repo-review.png')
  assert.equal(cardFile('***', ''), 'project-review.png')
})

test('a year is a period of its own, the Wrapped view, holding its months', () => {
  assert.equal(isYear('2026'), true)
  assert.equal(isYear('2026-11'), false)
  assert.equal(inside('2026', '2026-11'), true)
  assert.equal(inside('2026', '2025-12'), false)
  assert.equal(inside('2026', '20261-01'), false)
  assert.equal(inside('2026-11', '2026-11'), true)
  assert.equal(inside('', '1999-01'), true)
  assert.equal(inside('2026', undefined), false)
  assert.deepEqual(yearsOf(['2025-12', '2026-01', '2026-11']), ['2026', '2025'])
  const entries = [{ sha: '1', at: '2025-12-30T10:00:00+01:00', title: 'Old', pr: 1 }, { sha: '2', at: '2026-01-03T10:00:00+01:00', title: 'New', pr: 2 }, { sha: '3', at: '2026-11-03T10:00:00+01:00', title: 'Newer' }]
  assert.deepEqual(inPeriod(entries, '2026').map(e => e.sha), ['2', '3'])
  const index = { repo: { id: 'a', name: 'a' }, ref: 'main', sha: 'x', isCut: false, entries, activity: { '2025-12': { commits: 1, added: 1, removed: 0 }, '2026-01': { commits: 2, added: 5, removed: 1 }, '2026-11': { commits: 3, added: 1, removed: 1 } } }
  const year = statsOf(index, '2026')
  assert.equal(year.merged, 1)
  assert.equal(year.commits, 5)
  assert.equal(cardFile('widget', '2026'), 'widget-review-2026.png')
})

test('the timeline puts each PR at its own cost on the day it merged, by day or by week', () => {
  const index = {
    repo: { id: 'a', name: 'a' }, ref: 'main', sha: 'x', isCut: false,
    entries: [
      { sha: '1', at: '2026-11-03T10:00:00+01:00', title: 'Count', pr: 7 },
      { sha: '2', at: '2026-11-03T11:00:00+01:00', title: 'Fix a typo' },
      { sha: '3', at: '2026-11-04T11:00:00+01:00', title: 'Bump the version', isRoutine: true, released: ['v1'] },
      { sha: '5', at: '2026-11-03T12:00:00+01:00', title: 'Sum', pr: 8 },
      { sha: '4', at: '2026-12-20T09:00:00+01:00', title: 'Later', pr: 9 },
    ],
    prs: [
      { n: 7, state: 'MERGED', created: '2026-10-28T10:00:00Z', merged: '2026-11-03T09:00:00Z' },
      { n: 8, state: 'MERGED', created: '2026-11-01T10:00:00Z', merged: '2026-11-03T11:00:00Z' },
      { n: 9, state: 'MERGED', created: '2026-12-01T10:00:00Z', merged: '2026-12-20T08:00:00Z' },
      { n: 10, title: 'Half done', state: 'OPEN', created: '2026-11-10T10:00:00Z' },
    ],
    // A session of $76 that started on Nov 3 says nothing about the PRs that merged that day.
    work: [{ at: Date.parse('2026-11-03T09:00:00'), turns: 1, editTurns: 0, verified: 0, passed: 0, blocks: 0, calls: 1, errors: 0, usd: 76 }],
    spend: { prs: [{ n: 7, usd: 2.5, last: '2026-11-02' }, { n: 8, usd: 40, last: '2026-11-03' }, { n: 10, usd: 5, last: '2026-11-12' }, { n: 99, usd: 1, last: '2026-11-12' }], months: { '2026-10': { usd: 1, other: 1 }, '2026-11': { usd: 50.5, other: 4 } } },
  }
  const nov = timelineOf(index, '2026-11')
  assert.equal(nov.unit, 'day')
  assert.equal(nov.buckets.length, 30)
  assert.deepEqual(nov.buckets[2], { day: '2026-11-03', commits: 1, prs: [7, 8], releases: [], priced: [{ n: 8, title: 'Sum', usd: 40, day: '2026-11-03', state: 'MERGED' }, { n: 7, title: 'Count', usd: 2.5, day: '2026-11-03', state: 'MERGED' }] })
  // The version bump carries the release but is no commit of the work.
  assert.deepEqual(nov.buckets[3], { day: '2026-11-04', priced: [], commits: 0, prs: [], releases: ['v1'] })
  // An open PR stands where its last request was.
  assert.deepEqual(nov.buckets[11].priced, [{ n: 10, title: 'Half done', usd: 5, day: '2026-11-12', state: 'OPEN' }])
  assert.equal(nov.maxUsd, 40)
  // Merged with no request on this computer: in the row of merged PRs, with no cost made up for it.
  assert.deepEqual(timelineOf(index, '2026-12').buckets[19], { day: '2026-12-20', priced: [], commits: 0, prs: [9], releases: [] })
  assert.deepEqual(spentIn(index.spend, '2026-11'), { usd: 50.5, other: 4 })
  assert.deepEqual(spentIn(index.spend, ''), { usd: 51.5, other: 5 })
  // The tiles show the same spending as the timeline, and none before it is read.
  assert.equal(statsOf(index, '2026-11').spent, 50.5)
  assert.equal(statsOf({ ...index, spend: undefined }, '2026-11').spent, undefined)
  assert.equal(addStats([statsOf(index, '2026-11'), statsOf({ ...index, spend: undefined }, '2026-11'), statsOf(index, '2026-10')]).spent, 51.5)
  assert.equal(timelineOf(index, '').unit, 'day')
  const long = timelineOf({ ...index, entries: [...index.entries, { sha: '6', at: '2026-09-30T09:00:00+02:00', title: 'Start' }] }, '')
  assert.equal(long.unit, 'week')
  assert.equal(long.buckets[0].day, '2026-09-28')
  assert.ok(long.buckets.every(b => new Date(`${b.day}T00:00:00Z`).getUTCDay() === 1))
  assert.equal(long.buckets.reduce((n, b) => n + b.prs.length, 0), 3)
  assert.deepEqual(timelineOf({ ...index, entries: [], spend: undefined }, ''), { unit: 'day', buckets: [], maxUsd: 0 })
  // An older subject can end in the same number, and a PR can land as several commits: one dot, on the newest, and one number.
  const twice = { ...index, entries: [{ sha: '9', at: '2026-11-20T10:00:00+01:00', title: 'Count', pr: 7 }, { sha: '8', at: '2026-11-20T09:00:00+01:00', title: 'Count, part one', pr: 7 }, { sha: '7', at: '2026-05-30T10:00:00+02:00', title: 'Old', pr: 7 }] }
  assert.deepEqual(pricedPrs(twice, '2026-11').filter(c => c.n === 7), [{ n: 7, title: 'Count', usd: 2.5, day: '2026-11-20', state: 'MERGED' }])
  assert.deepEqual(pricedPrs(twice, '2026-05'), [])
  assert.deepEqual(timelineOf(twice, '2026-11').buckets[19].prs, [7])
  // A routine commit stays out, unless it is a PR with a known cost.
  const bump = { sha: 'b', at: '2026-11-03T10:00:00+01:00', title: 'Bump vite', pr: 7, isRoutine: true }
  assert.deepEqual(shownOf([bump, { ...bump, pr: 70 }, index.entries[1]], pricedPrs(index, '')), [bump, index.entries[1]])
  assert.equal(wholeSince(Date.parse('2026-12-15T12:00:00')), '2026-11-15')
  assert.deepEqual(costTicks(3.75), [2, 4])
  assert.deepEqual(costTicks(182), [100, 200])
  assert.deepEqual(costTicks(0.4), [0.2, 0.4])
  assert.deepEqual(costTicks(0), [])
})

test('the transcripts give each request\'s cost by folder, branch and day, the advisor included, once per message', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmon-transcripts-'))
  try {
    const line = (id, usage, more = {}) => JSON.stringify({ type: 'assistant', timestamp: '2026-11-03T12:00:00.000Z', cwd: '/w/app', gitBranch: 'feat/a', message: { id, model: 'claude-opus-5-5', usage, content: [{ type: 'text', text: 'secret' }] }, ...more })
    const million = { output_tokens: 1_000_000 }
    mkdirSync(join(dir, 'p/s/subagents'), { recursive: true })
    writeFileSync(join(dir, 'p/s.jsonl'), [
      line('m1', { output_tokens: 500_000 }), line('m1', million), line('m1', million),
      line('m2', { ...million, iterations: [{ type: 'message', ...million }, { type: 'advisor_message', model: 'claude-fable-5-2', ...million }] }),
      line('m3', million, { gitBranch: 'HEAD', cwd: '/w' }),
      'not json', JSON.stringify({ type: 'user', timestamp: '2026-11-03T12:00:00.000Z', message: { content: '"type":"assistant" "usage"' } }),
    ].join('\n'))
    writeFileSync(join(dir, 'p/s/subagents/agent-1.jsonl'), `${line('m4', million)}\n`)
    const cache = new Map()
    const sum = async () => (await readSpend(dir, cache)).sort((a, b) => a.cwd.length - b.cwd.length || b.usd - a.usd)
    assert.deepEqual(await sum(), [
      { cwd: '/w', branch: 'HEAD', day: '2026-11-03', usd: 20 },
      { cwd: '/w/app', branch: 'feat/a', day: '2026-11-03', usd: 80 },
      { cwd: '/w/app', branch: 'feat/a', day: '2026-11-03', usd: 20 },
    ])
    writeFileSync(join(dir, 'p/s/subagents/agent-1.jsonl'), `${line('m4', million)}\n${line('m5', million)}\n`)
    assert.equal((await sum())[2].usd, 40)
    assert.deepEqual(await readSpend(join(dir, 'none')), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a PR costs what was spent on its branch in the project, and the rest is counted apart', () => {
  const row = (cwd, branch, day, usd) => ({ cwd, branch, day, usd })
  const prs = [
    { n: 1, state: 'MERGED', created: '2026-11-01T10:00:00Z', merged: '2026-11-05T12:00:00Z', branch: 'fix' },
    { n: 2, state: 'OPEN', created: '2026-11-10T10:00:00Z', branch: 'fix' },
    { n: 3, state: 'CLOSED', created: '2026-11-10T10:00:00Z', closed: '2026-11-11T12:00:00Z', branch: 'main' },
    { n: 4, state: 'MERGED', created: '2026-11-10T10:00:00Z', merged: '2026-11-11T12:00:00Z', branch: 'gone' },
  ]
  const rows = [
    row('/w/app/.claude/worktrees/fix', 'fix', '2026-11-04', 10), row('/w/app', 'fix', '2026-11-05', 2.005), row('/w/app', 'fix', '2026-11-12', 7),
    // Work on a branch after its only PR merged still belongs to that PR.
    row('C:\\W\\App\\sub', 'gone', '2026-12-01', 3),
    row('/w/app', 'main', '2026-11-04', 1), row('/w/app', 'HEAD', '2026-12-01', 4),
    row('/w/app-two', 'fix', '2026-11-04', 100), row('/w', 'fix', '2026-11-04', 100),
  ]
  const folders = [{ path: '/w/app' }, { path: 'c:/w/app' }]
  assert.deepEqual(costsOf(rows, folders, prs, 'main'), {
    prs: [{ n: 1, usd: 12.01, last: '2026-11-05' }, { n: 2, usd: 7, last: '2026-11-12' }, { n: 4, usd: 3, last: '2026-12-01' }],
    months: { '2026-11': { usd: 20.01, other: 1 }, '2026-12': { usd: 7, other: 4 } },
  })
  assert.deepEqual(costsOf(rows, folders, [], 'main').prs, [])
  // A session started outside git writes HEAD: its worktree's branch says which PR it was, the main checkout's does not.
  const heads = [row('/w/app/.claude/worktrees/gone/web', 'HEAD', '2026-11-11', 6), row('/w/app/web', 'HEAD', '2026-11-11', 1)]
  assert.deepEqual(costsOf(heads, [...folders, { path: '/w/app/.claude/worktrees/gone', branch: 'gone' }], prs, 'main'), { prs: [{ n: 4, usd: 6, last: '2026-11-11' }], months: { '2026-11': { usd: 7, other: 1 } } })
})

// The server's routes, as the page asks them.
const TOKEN = 'cd'.repeat(32)
const tokenDir = mkdtempSync(join(tmpdir(), 'agentmon-token-'))
const sign = text => createHmac('sha256', TOKEN).update(text).digest('hex')
function raw(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, res => {
      let text = ''
      res.on('data', d => (text += d))
      res.on('end', () => resolve({ status: res.statusCode, text }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

test('the server lists the projects its sessions work in and reads one for a tab with the pass only', { skip: !hasGit }, async () => {
  const { dir } = makeRepo()
  const past = makeRepo()
  const work = mkdtempSync(join(tmpdir(), 'agentmon-work-'))
  writeFileSync(join(work, '00000000000000b1.json'), JSON.stringify({ v: 1, cwd: dir, rows: [{ at: Date.parse('2026-11-10T12:00:00Z'), turns: 4, passed: 1 }] }))
  writeFileSync(join(work, '00000000000000b2.json'), JSON.stringify({ v: 1, cwd: past.dir, rows: [{ at: 1, turns: 1 }] }))
  const port = 27760
  writeFileSync(join(tokenDir, 'web.token'), TOKEN)
  const none = join(mkdtempSync(join(tmpdir(), 'agentmon-kiro-')), 'none')
  const transcripts = mkdtempSync(join(tmpdir(), 'agentmon-transcripts-'))
  writeFileSync(join(transcripts, 's1.jsonl'), JSON.stringify({ type: 'assistant', timestamp: '2026-11-03T12:00:00.000Z', cwd: realpathSync.native(dir), gitBranch: 'feat/a', message: { id: 'm1', model: 'claude-opus-5-5', usage: { output_tokens: 100_000 } } }))
  const env = { ...process.env, AGENTMON_WEB_TOKEN_FILE: join(tokenDir, 'web.token'), KIROCREW_HOME: none, CODEX_HOME: none, AGENTMON_KIRO_FILE: join(none, 'kiro.json'), AGENTMON_HISTORY: join(none, 'history'), AGENTMON_REVIEWS: join(none, 'reviews'), AGENTMON_TRANSCRIPTS: transcripts, AGENTMON_REVIEW_GITHUB: 'off', AGENTMON_WORK: work }
  children.push(spawn(process.execPath, [WEB, 'serve', String(port)], { env, stdio: 'ignore' }))
  let health
  for (let i = 0; i < 200 && !health; i += 1) {
    health = await raw(port, '/health').catch(() => undefined)
    if (!health) await new Promise(done => setTimeout(done, 50))
  }
  const { boot } = JSON.parse(health.text)
  const nonce = '34'.repeat(16)
  const { key } = JSON.parse((await raw(port, '/key', { headers: { 'x-agentmon-nonce': nonce, 'x-agentmon-proof': sign(`client:${port}:${boot}:${nonce}`) } })).text)
  const host = { host: `127.0.0.1:${port}` }
  await raw(port, '/state/s1', { method: 'POST', headers: { ...host, 'content-type': 'application/json', 'x-agentmon-key': key }, body: JSON.stringify({ v: 1, session: { id: 's1', cwd: dir } }) })
  const pass = { ...host, 'x-agentmon-pass': sign(`browser:${port}:${boot}`) }
  assert.equal((await raw(port, '/reviews', { headers: host })).status, 403)
  const { repos } = JSON.parse((await raw(port, '/reviews', { headers: pass })).text)
  // A project with only past sessions is listed too, with no live session.
  assert.equal(repos.length, 2)
  assert.deepEqual(repos.map(r => r.sessions), [['s1'], []])
  assert.equal(Object.hasOwn(repos[0], 'root'), false)
  const got = await raw(port, `/review/${repos[0].id}`, { headers: pass })
  assert.equal(got.status, 200)
  const index = JSON.parse(got.text)
  assert.equal(index.entries.length, 5)
  assert.equal(Object.values(index.activity).reduce((n, a) => n + a.commits, 0), 5)
  assert.deepEqual(index.work.map(r => r.turns), [4])
  assert.equal(index.prs, undefined)
  assert.equal(got.text.includes(dir.replace(/\\/g, '\\\\')), false)
  assert.equal((await raw(port, `/review/${repos[0].id}`, { headers: host })).status, 403)
  assert.equal((await raw(port, `/review/${'0'.repeat(16)}`, { headers: pass })).status, 404)
  const spend = await raw(port, `/spend/${repos[0].id}`, { headers: pass })
  assert.deepEqual(JSON.parse(spend.text), { prs: [], months: { '2026-11': { usd: 2, other: 2 } } })
  assert.equal((await raw(port, `/spend/${repos[0].id}`, { headers: host })).status, 403)
  // Never through Kiro Crew's gateway, which reaches the server under /api/.
  assert.equal((await raw(port, `/api/reviews`, { headers: pass })).status, 403)
})

test('the history of a repo whose config names a program is not read, and the program does not run', { skip: !hasGit || process.platform === 'win32' }, async t => {
  const { dir, g } = makeRepo()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ran = join(dir, 'ran')
  const program = join(dir, 'program.sh')
  writeFileSync(program, `#!/bin/sh\ntouch '${ran}'\nexit 1\n`, { mode: 0o755 })
  const repo = await repoOf(dir)
  assert.ok(await readIndex(repo))
  // A commit that looks signed: git starts gpg.program only for one.
  const [head, ...message] = g(['cat-file', 'commit', 'HEAD']).split('\n\n')
  const signed = `${head}\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n aaaa\n -----END PGP SIGNATURE-----\n\n${message.join('\n\n')}\n`
  const id = execFileSync('git', ['-C', dir, 'hash-object', '-t', 'commit', '-w', '--stdin'], { input: signed, encoding: 'utf8' }).trim()
  g(['update-ref', 'HEAD', id])
  g(['config', 'log.showSignature', 'true'])
  g(['config', 'gpg.program', program])
  g(['log', '-1', '--format=%H'])
  assert.ok(existsSync(ran), 'the planted program never runs, so this test proves nothing')
  rmSync(ran)
  assert.equal(await readIndex(repo), undefined)
  assert.ok(!existsSync(ran))
})

test('a submodule and a repo with unquoted paths keep their history', { skip: !hasGit }, async t => {
  const { dir, g } = makeRepo()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  g(['config', 'core.quotepath', 'false'])
  // As git sets it in a submodule.
  g(['config', 'core.worktree', '..'])
  assert.ok(await readIndex(await repoOf(dir)))
})

test('the server and the hooks hold the same list of harmless git settings', () => {
  const list = file => readFileSync(join(HERE, file), 'utf8').match(/^const PLAIN_CONFIG = .+$/m)?.[0]
  assert.ok(list('../../hooks/git.ts'))
  assert.equal(list('../../server/review.mjs'), list('../../hooks/git.ts'))
})
