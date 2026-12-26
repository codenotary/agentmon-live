import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import { stateDir } from './kiro.mjs'
import { withFile } from './spool.mjs'

// shortcut: the newest 2000 first-parent commits, enough for a year of most projects; page through `git log --skip` if a longer history is asked for.
export const KEEP_COMMITS = 2000
export const MAX_REVIEW = 64 * 1024
// shortcut: the newest 5000 commits for the activity counts, and 1000 PRs from GitHub; page through both if a project outgrows them.
export const KEEP_ACTIVITY = 5000
export const KEEP_PRS = 1000
const MAX_WORK = 1024 * 1024
const KEEP_WORK = 200
const GITHUB_MS = 10 * 60_000
const GH_MS = 20_000
const GIT_MS = 15_000
const REPO_MS = 60_000
const KEEP_CHAPTERS = 24
const KEEP_EVIDENCE = 40
const TEXT = { title: 200, body: 2000, achieved: 300, lead: 1200, next: 600 }
// A merge commit GitHub makes, a squash merge's subject, and the merges and releases a review folds away.
const PR_MERGE = /^Merge pull request #(\d{1,7}) from \S+/
const SQUASH = /\(#(\d{1,7})\)$/
const ROUTINE = /^(bump\b|release\b|chore\(release\)|v?\d+\.\d+\.\d+$|merge (branch|remote-tracking branch|main|master)\b)/i
const REVERT = /^Revert "/
const SHA = /^[0-9a-f]{7,40}$/
const ID = /^[0-9a-f]{16}$/

export const reviewsDir = () => process.env.AGENTMON_REVIEWS || join(stateDir(), 'reviews')
export const workDir = () => process.env.AGENTMON_WORK || join(stateDir(), 'work')

// Argument arrays only, and no prompt, pager or lock: the folder comes from a session's snapshot, never from a page.
export function git(dir, args) {
  return new Promise(done => {
    execFile('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: GIT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat' } }, (e, out) => done(e ? undefined : out))
  })
}

// The same list as in `hooks/git.ts`, held equal by a test: settings of a repo that name no program git could run.
const PLAIN_CONFIG = /^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol|hookspath)|remote\..+\.(url|pushurl|fetch|push|tagopt|prune|gh-resolved)|(branch|user)\..+|lfs\.(repositoryformatversion|.+\.(access|locksverify))|submodule\..+\.(url|active)|(commit|tag)\.gpgsign|gc\.auto|notes\.rewriteref|(pull|rebase|push|init)\.\w+)$/i
async function isPlainRepo(dir) {
  const out = await git(dir, ['config', '--local', '--list', '--name-only', '-z'])
  return out !== undefined && out.split('\0').every(key => !key || PLAIN_CONFIG.test(key))
}

// One project however many worktrees: the id comes from the common git folder, so it names no path.
export async function repoOf(cwd) {
  const out = await git(cwd, ['rev-parse', '--show-toplevel', '--git-common-dir'])
  const [top, common] = (out ?? '').split('\n').map(s => s.trim())
  if (!top || !common) return undefined
  let real = resolve(cwd, common)
  try {
    real = realpathSync.native(real)
  } catch {}
  const id = createHash('sha256').update(real.replace(/\\/g, '/').toLowerCase()).digest('hex').slice(0, 16)
  // A main checkout's common folder is its `.git`; a bare one names the project itself.
  const name = basename(real) === '.git' ? basename(dirname(real)) : basename(real).replace(/\.git$/, '')
  return { id, name, root: top }
}

// The projects the sessions this server knows work in, each once; a folder outside git is left out.
export function makeRepos(now = () => Date.now()) {
  const cache = new Map()
  const find = cwd => {
    const had = cache.get(cwd)
    if (had && now() - had.at < REPO_MS) return had.repo
    const repo = repoOf(cwd).catch(() => undefined)
    cache.set(cwd, { at: now(), repo })
    if (cache.size > 200) cache.delete(cache.keys().next().value)
    return repo
  }
  // `[session id, folder]`; a folder with no session id (from past sessions' records) lists the project with no session.
  const list = async cwds => {
    const byId = new Map()
    for (const [sessionId, cwd] of cwds) {
      if (typeof cwd !== 'string' || !cwd) continue
      const repo = await find(cwd)
      if (!repo) continue
      const had = byId.get(repo.id) ?? { ...repo, sessions: [] }
      if (sessionId) had.sessions.push(sessionId)
      byId.set(repo.id, had)
    }
    return [...byId.values()]
  }
  list.find = find
  return list
}

// What the mod wrote of each project's sessions: `{ cwd, rows }`, counts only. A file that cannot be read is left out.
export function readWork(dir) {
  let names = []
  try {
    names = readdirSync(dir).filter(n => /^[0-9a-f]{16}\.json$/.test(n)).slice(0, KEEP_WORK)
  } catch {
    return []
  }
  const found = []
  for (const name of names) {
    try {
      const value = JSON.parse(withFile(join(dir, name), (fd, stat) => {
        if (!stat.isFile() || stat.size > MAX_WORK) throw new Error('skip')
        return readFileSync(fd, 'utf8')
      }))
      if (typeof value?.cwd !== 'string' || !Array.isArray(value.rows)) continue
      found.push({ cwd: value.cwd, rows: shapeRows(value.rows) })
    } catch {}
  }
  return found
}

const count = v => (Number.isFinite(v) && v >= 0 ? Math.round(v) : 0)

// Each row as numbers the page can add up, the newest 300; a row with no time is left out.
export function shapeRows(rows) {
  return rows
    .filter(r => r && Number.isFinite(r.at) && r.at > 0)
    .slice(-300)
    .map(r => ({ at: r.at, turns: count(r.turns), editTurns: count(r.editTurns), verified: count(r.verified), passed: count(r.passed), blocks: count(r.blocks), calls: count(r.calls), errors: count(r.errors), ...(Number.isFinite(r.usd) && r.usd > 0 ? { usd: Math.round(r.usd * 100) / 100 } : {}) }))
}

// Every commit on the branch, merges left out, by month: how many and how many lines they added and removed. `git log --shortstat` output, records split by 0x1e.
export function parseActivity(text) {
  const months = {}
  for (const record of String(text ?? '').split('\x1e')) {
    const lines = record.split('\n').map(s => s.trim()).filter(Boolean)
    const month = /^(\d{4}-\d{2})-\d{2}T/.exec(lines[0] ?? '')?.[1]
    if (!month) continue
    const m = (months[month] ??= { commits: 0, added: 0, removed: 0 })
    m.commits += 1
    const stat = lines.find(l => /files? changed/.test(l)) ?? ''
    m.added += Number(/(\d+) insertions?\(\+\)/.exec(stat)?.[1] ?? 0)
    m.removed += Number(/(\d+) deletions?\(-\)/.exec(stat)?.[1] ?? 0)
  }
  return months
}

// The project's PRs as GitHub lists them, through the person's own `gh` login; none where `gh` is missing, not logged in, or AGENTMON_REVIEW_GITHUB is off.
export function readGithub(url, root) {
  const slug = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)$/.exec(url ?? '')?.[1]
  if (!slug || process.env.AGENTMON_REVIEW_GITHUB === 'off') return Promise.resolve(undefined)
  return new Promise(done => {
    execFile('gh', ['pr', 'list', '-R', slug, '--state', 'all', '--limit', String(KEEP_PRS), '--json', 'number,title,state,headRefName,createdAt,mergedAt,closedAt,reviewDecision'], { cwd: root, encoding: 'utf8', timeout: GH_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } }, (e, out) => {
      if (e) return done(undefined)
      try {
        done(parsePrs(JSON.parse(out)))
      } catch {
        done(undefined)
      }
    })
  })
}

const iso = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? v : undefined)

// `gh pr list --json` as the page reads it: number, title, state, branch, when it opened, merged or closed, and the review decision.
export function parsePrs(list) {
  if (!Array.isArray(list)) return []
  return list.flatMap(p => {
    const created = iso(p?.createdAt)
    if (!Number.isInteger(p?.number) || !created) return []
    const state = ['OPEN', 'MERGED', 'CLOSED'].includes(p.state) ? p.state : 'OPEN'
    const pr = { n: p.number, state, created }
    if (textOf(p.title, TEXT.title)) pr.title = textOf(p.title, TEXT.title)
    if (typeof p.headRefName === 'string' && p.headRefName) pr.branch = p.headRefName
    if (iso(p.mergedAt)) pr.merged = p.mergedAt
    if (iso(p.closedAt)) pr.closed = p.closedAt
    if (['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(p.reviewDecision)) pr.decision = p.reviewDecision
    return [pr]
  })
}

// GitHub answers for ten minutes per project, failures included, so a page that reloads asks it seldom.
export function makeGithub(now = () => Date.now()) {
  const cache = new Map()
  return (index, root) => {
    const had = cache.get(index.repo.id)
    if (had && now() - had.at < GITHUB_MS) return had.prs
    const prs = readGithub(index.repo.url, root)
    cache.set(index.repo.id, { at: now(), prs })
    return prs
  }
}

// GitHub's web address for the origin, with any user or token taken out; another host gets no links.
// shortcut: GitHub only, add GitLab's `-/commit/` and `-/merge_requests/` paths when someone asks.
export function webOf(remote) {
  const text = String(remote ?? '').trim()
  const m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|[^@/\s]+@)github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(text)
  return m ? `https://github.com/${m[1]}/${m[2]}` : undefined
}

// The commits of the first-parent line, newest first, and the first tag each reached. `git log` output: fields split by 0x1f, records by 0x1e.
// `extra` maps a commit of the line to tags made off it (on a release branch): they count as if they were on that commit.
export function parseLog(text, extra = new Map()) {
  const entries = []
  let tag
  for (const record of String(text ?? '').split('\x1e')) {
    const [sha, at, parents, refs, subject, body = ''] = record.replace(/^\s+/, '').split('\x1f')
    if (!sha || !/^[0-9a-f]{40}$/.test(sha)) continue
    // Newest first: the nearest tag at or above a commit is the first release that has it.
    const tags = [...new Set([...(refs ?? '').split(', ').filter(r => r.startsWith('tag: ')).map(r => r.slice(5)), ...(extra.get(sha) ?? [])])]
    if (tags.length) tag = tags[0]
    const merged = PR_MERGE.exec(subject ?? '')
    const squashed = merged ? undefined : SQUASH.exec(subject ?? '')
    const title = merged ? (body.split('\n').map(s => s.trim()).find(Boolean) ?? subject) : subject
    const entry = { sha, at, title: (title ?? '').slice(0, TEXT.title) }
    if (merged || squashed) entry.pr = Number((merged ?? squashed)[1])
    if (tag) entry.tag = tag
    if (tags.length) entry.released = tags.slice(0, 8)
    if ((parents ?? '').trim().split(' ').length > 1 && !merged) entry.isMerge = true
    if (ROUTINE.test(subject ?? '')) entry.isRoutine = true
    if (REVERT.test(subject ?? '')) entry.isRevert = true
    entries.push(entry)
  }
  return entries
}

// The branch a review reads: main, else master, else what is checked out. Pinned to its commit.
export async function refOf(root) {
  for (const ref of ['refs/heads/main', 'refs/heads/master', 'HEAD']) {
    const sha = (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]))?.trim()
    if (sha && /^[0-9a-f]{40}$/.test(sha)) return { ref: ref.replace('refs/heads/', ''), sha }
  }
  return undefined
}

// The project's tags, newest first: name and the commit it points at. Also what the index is kept by, so a new tag reads the history again.
// shortcut: the newest 200 tags; page through them if a project's release branches go further back.
const KEEP_TAGS = 200
async function tagsOf(root) {
  const out = await git(root, ['for-each-ref', '--sort=-creatordate', `--count=${KEEP_TAGS}`, '--format=%(refname:short)%1f%(objectname)%1f%(*objectname)', 'refs/tags'])
  return (out ?? '').split('\n').flatMap(line => {
    const [name, object, peeled] = line.split('\x1f')
    const commit = peeled || object
    return name && /^[0-9a-f]{40}$/.test(commit ?? '') ? [{ name, commit }] : []
  })
}

// Tags whose commit is not on the first-parent line, such as a release tagged on a release branch: each goes on the newest commit of the line that the tagged commit contains, so that commit and the older ones count as released in it.
// shortcut: a release branch of at most 500 commits; walk further if one runs longer.
const KEEP_WALK = 500
async function offLineTags(root, tags, onLine) {
  const extra = new Map()
  const off = tags.filter(t => !onLine.has(t.commit))
  // Back along the tagged commit's own first parents to where its branch left the line; a tag of unrelated history never gets there.
  const walks = await Promise.all(off.map(t => git(root, ['rev-list', '--first-parent', `-n${KEEP_WALK}`, t.commit])))
  off.forEach((t, i) => {
    const base = (walks[i] ?? '').split('\n').map(s => s.trim()).find(c => onLine.has(c))
    if (base) extra.set(base, [...(extra.get(base) ?? []), t.name])
  })
  return extra
}

// The index of one project, kept while its branch stays on the same commit and its tags stay the same.
export async function readIndex(repo, cache = new Map()) {
  if (!(await isPlainRepo(repo.root))) return undefined
  const [at, tags] = await Promise.all([refOf(repo.root), tagsOf(repo.root)])
  if (!at) return undefined
  const key = `${at.sha} ${tags.map(t => `${t.name}=${t.commit}`).join(',')}`
  const had = cache.get(repo.id)
  if (had?.key === key) return had.index
  const [log, remote, activity] = await Promise.all([
    git(repo.root, ['log', '--first-parent', `-n${KEEP_COMMITS}`, '--format=%H%x1f%cI%x1f%P%x1f%D%x1f%s%x1f%b%x1e', at.sha]),
    git(repo.root, ['config', '--get', 'remote.origin.url']),
    git(repo.root, ['log', '--no-merges', `-n${KEEP_ACTIVITY}`, '--format=%x1e%cI', '--shortstat', at.sha]),
  ])
  if (log === undefined) return undefined
  const onLine = new Set([...log.matchAll(/(?:^|\x1e)\s*([0-9a-f]{40})\x1f/g)].map(m => m[1]))
  const entries = parseLog(log, await offLineTags(repo.root, tags, onLine))
  const index = { repo: { id: repo.id, name: repo.name, ...(webOf(remote) ? { url: webOf(remote) } : {}) }, ref: at.ref, sha: at.sha, entries, isCut: entries.length >= KEEP_COMMITS, activity: parseActivity(activity) }
  cache.set(repo.id, { key, index })
  return index
}

const textOf = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

// A review file as the page may draw it, with what it left out: every chapter cites commits or PRs this index holds, and only those.
export function shapeReview(value, entries) {
  const notes = []
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { notes: [{ at: '', kind: 'not a JSON object' }] }
  const bySha = entries.map(e => e.sha)
  const byPr = new Map(entries.filter(e => e.pr !== undefined).map(e => [e.pr, e.sha]))
  const find = ref => {
    const r = String(ref ?? '').trim().toLowerCase()
    if (/^#\d{1,7}$/.test(r)) return byPr.get(Number(r.slice(1)))
    if (!SHA.test(r)) return undefined
    const hits = bySha.filter(s => s.startsWith(r))
    return hits.length === 1 ? hits[0] : undefined
  }
  const chapters = []
  const list = Array.isArray(value.chapters) ? value.chapters : []
  if (!Array.isArray(value.chapters)) notes.push({ at: 'chapters', kind: 'missing or not a list' })
  if (list.length > KEEP_CHAPTERS) notes.push({ at: 'chapters', kind: `over ${KEEP_CHAPTERS}, cut` })
  list.slice(0, KEEP_CHAPTERS).forEach((c, i) => {
    const at = `chapters[${i}]`
    if (c === null || typeof c !== 'object') return void notes.push({ at, kind: 'not an object' })
    const title = textOf(c.title, TEXT.title)
    const body = textOf(c.body, TEXT.body)
    if (!title || !body) return void notes.push({ at, kind: 'needs a title and a body, left out' })
    const evidence = []
    for (const ref of (Array.isArray(c.evidence) ? c.evidence : []).slice(0, KEEP_EVIDENCE)) {
      const sha = find(ref)
      if (sha === undefined) notes.push({ at: `${at}.evidence`, kind: 'not in this history, or not one commit', detail: String(ref).slice(0, 60) })
      else if (!evidence.includes(sha)) evidence.push(sha)
    }
    if (evidence.length === 0) return void notes.push({ at, kind: 'cites no commit or PR of this history, left out' })
    const achieved = textOf(c.achieved, TEXT.achieved)
    chapters.push({ title, body, ...(achieved ? { achieved } : {}), evidence })
  })
  const story = { chapters }
  for (const key of ['title', 'lead', 'next']) {
    const t = textOf(value[key], TEXT[key] ?? TEXT.title)
    if (t) story[key] = t
  }
  return { story, notes }
}

// The project's review file, shaped against its index; none when Claude has not written one.
export function readReview(dir, index) {
  if (!ID.test(index.repo.id)) return {}
  let text
  try {
    text = withFile(join(dir, `${index.repo.id}.json`), (fd, stat) => {
      if (!stat.isFile()) throw new Error('not a file')
      if (stat.size > MAX_REVIEW) throw new Error(`larger than ${MAX_REVIEW / 1024} KB`)
      return readFileSync(fd, 'utf8')
    })
  } catch (e) {
    return e?.code === 'ENOENT' ? {} : { notes: [{ at: '', kind: String(e?.message ?? e) }] }
  }
  try {
    return shapeReview(JSON.parse(text), index.entries)
  } catch (e) {
    return { notes: [{ at: '', kind: `bad JSON: ${e.message}` }] }
  }
}
