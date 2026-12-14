import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import { stateDir } from './kiro.mjs'
import { withFile } from './spool.mjs'

// shortcut: the newest 2000 first-parent commits, enough for a year of most projects; page through `git log --skip` if a longer history is asked for.
export const KEEP_COMMITS = 2000
export const MAX_REVIEW = 64 * 1024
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

// Argument arrays only, and no prompt, pager or lock: the folder comes from a session's snapshot, never from a page.
export function git(dir, args) {
  return new Promise(done => {
    execFile('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: GIT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat' } }, (e, out) => done(e ? undefined : out))
  })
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
  return async cwds => {
    const byId = new Map()
    for (const [sessionId, cwd] of cwds) {
      if (typeof cwd !== 'string' || !cwd) continue
      const repo = await find(cwd)
      if (!repo) continue
      const had = byId.get(repo.id) ?? { ...repo, sessions: [] }
      had.sessions.push(sessionId)
      byId.set(repo.id, had)
    }
    return [...byId.values()]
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
export function parseLog(text) {
  const entries = []
  let tag
  for (const record of String(text ?? '').split('\x1e')) {
    const [sha, at, parents, refs, subject, body = ''] = record.replace(/^\s+/, '').split('\x1f')
    if (!sha || !/^[0-9a-f]{40}$/.test(sha)) continue
    // Newest first: the nearest tag at or above a commit is the first release that has it.
    const tags = (refs ?? '').split(', ').filter(r => r.startsWith('tag: ')).map(r => r.slice(5))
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

// The index of one project, kept while its branch stays on the same commit.
export async function readIndex(repo, cache = new Map()) {
  const at = await refOf(repo.root)
  if (!at) return undefined
  const had = cache.get(repo.id)
  if (had?.sha === at.sha) return had.index
  const [log, remote] = await Promise.all([
    git(repo.root, ['log', '--first-parent', `-n${KEEP_COMMITS}`, '--format=%H%x1f%cI%x1f%P%x1f%D%x1f%s%x1f%b%x1e', at.sha]),
    git(repo.root, ['config', '--get', 'remote.origin.url']),
  ])
  if (log === undefined) return undefined
  const entries = parseLog(log)
  const index = { repo: { id: repo.id, name: repo.name, ...(webOf(remote) ? { url: webOf(remote) } : {}) }, ref: at.ref, sha: at.sha, entries, isCut: entries.length >= KEEP_COMMITS }
  cache.set(repo.id, { sha: at.sha, index })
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
