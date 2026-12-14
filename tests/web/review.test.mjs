import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { makeRepos, parseLog, readIndex, readReview, repoOf, shapeReview, webOf } from '../../server/review.mjs'
import { chaptersIn, changesOf, evidenceOf, inPeriod, linkOf, monthName, periodsOf, repoFor, shortMonth, spanOf, summaryOf } from '../../web/src/review.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const WEB = join(HERE, '../../server/web.mjs')
const CHECK = join(HERE, '../../server/review-check.mjs')
const hasGit = spawnSync('git', ['--version']).status === 0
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
  assert.deepEqual(summaryOf(entries), { prs: 2, commits: 2, releases: ['v0.2.0'], routine: 1, reverts: 1 })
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
  const port = 27760
  writeFileSync(join(tokenDir, 'web.token'), TOKEN)
  const none = join(mkdtempSync(join(tmpdir(), 'agentmon-kiro-')), 'none')
  const env = { ...process.env, AGENTMON_WEB_TOKEN_FILE: join(tokenDir, 'web.token'), KIROCREW_HOME: none, CODEX_HOME: none, AGENTMON_KIRO_FILE: join(none, 'kiro.json'), AGENTMON_HISTORY: join(none, 'history'), AGENTMON_REVIEWS: join(none, 'reviews') }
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
  assert.equal(repos.length, 1)
  assert.deepEqual(repos[0].sessions, ['s1'])
  assert.equal(Object.hasOwn(repos[0], 'root'), false)
  const got = await raw(port, `/review/${repos[0].id}`, { headers: pass })
  assert.equal(got.status, 200)
  const index = JSON.parse(got.text)
  assert.equal(index.entries.length, 5)
  assert.equal(got.text.includes(dir.replace(/\\/g, '\\\\')), false)
  assert.equal((await raw(port, `/review/${repos[0].id}`, { headers: host })).status, 403)
  assert.equal((await raw(port, `/review/${'0'.repeat(16)}`, { headers: pass })).status, 404)
  // Never through Kiro Crew's gateway, which reaches the server under /api/.
  assert.equal((await raw(port, `/api/reviews`, { headers: pass })).status, 403)
})
