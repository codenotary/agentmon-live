// What the Claude Code sessions on this computer spent, by folder, git branch and day, from their transcripts: numbers only, no prompt or tool text is kept.
import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { costUsd } from './price.mjs'
import { git } from './review.mjs'

const CHUNK = 1024 * 1024
const ASSISTANT = Buffer.from('"type":"assistant"')
const USAGE = Buffer.from('"usage"')
const NEWLINE = 10

export const transcriptsDir = () => process.env.AGENTMON_TRANSCRIPTS || join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')

const two = n => String(n).padStart(2, '0')
const localDay = at => {
  const d = new Date(at)
  return Number.isNaN(d.getTime()) ? undefined : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

// One transcript's requests as `{ cwd, branch, day, usd }`. A message spans several lines with the same usage, so each id counts once, at its highest.
async function readTranscript(file) {
  const rows = new Map()
  const seen = new Map()
  const take = line => {
    if (!line.includes(ASSISTANT) || !line.includes(USAGE)) return
    let o
    try {
      o = JSON.parse(line.toString('utf8'))
    } catch {
      return
    }
    const day = localDay(o.timestamp)
    if (o.type !== 'assistant' || typeof o.cwd !== 'string' || !day) return
    const usd = costUsd(o.message?.model, o.message?.usage ?? {}) ?? 0
    const id = o.message?.id ?? o.uuid
    const more = usd - (seen.get(id) ?? 0)
    if (more <= 0) return
    seen.set(id, usd)
    const branch = typeof o.gitBranch === 'string' ? o.gitBranch : ''
    const key = `${o.cwd}\0${branch}\0${day}`
    const row = rows.get(key) ?? { cwd: o.cwd, branch, day, usd: 0 }
    row.usd += more
    rows.set(key, row)
  }
  let rest = []
  for await (const chunk of createReadStream(file, { highWaterMark: CHUNK })) {
    let from = 0
    for (let end = chunk.indexOf(NEWLINE); end >= 0; end = chunk.indexOf(NEWLINE, from)) {
      const part = chunk.subarray(from, end)
      take(rest.length ? Buffer.concat([...rest, part]) : part)
      rest = []
      from = end + 1
    }
    if (from < chunk.length) rest.push(Buffer.from(chunk.subarray(from)))
  }
  if (rest.length) take(Buffer.concat(rest))
  return [...rows.values()]
}

// Every transcript's rows. `cache` keeps a file's rows until it changes, so only the first read is long.
// shortcut: a forked session's copied messages count twice (under 1% here), keep the message ids per file if forks become common.
export async function readSpend(dir = transcriptsDir(), cache = new Map()) {
  const names = await readdir(dir, { recursive: true }).catch(() => [])
  const files = new Set(names.filter(n => n.endsWith('.jsonl')).map(n => join(dir, n)))
  const out = []
  for (const file of files) {
    const s = await stat(file).catch(() => undefined)
    if (!s?.isFile()) continue
    const had = cache.get(file)
    if (had?.size !== s.size || had.mtime !== s.mtimeMs) cache.set(file, { size: s.size, mtime: s.mtimeMs, rows: await readTranscript(file).catch(() => []) })
    out.push(...cache.get(file).rows)
  }
  for (const file of cache.keys()) if (!files.has(file)) cache.delete(file)
  return out
}

const folded = path => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

// A project's folders: its main checkout and its worktrees, each with the branch it is on. A worktree since removed still counts if it was inside one of them.
export async function foldersOf(root) {
  const out = await git(root, ['worktree', 'list', '--porcelain'])
  // git lists the main checkout first; it changes branches, so the one it is on now says nothing about past requests.
  const listed = (out ?? '').split(/\r?\n\r?\n/).map((block, i) => ({ path: /^worktree (.+)$/m.exec(block)?.[1].trim(), branch: i ? /^branch refs\/heads\/(.+)$/m.exec(block)?.[1].trim() : undefined }))
  return [{ path: root }, ...listed.filter(f => f.path)]
}

const cents = v => Math.round(v * 100) / 100

// What each PR cost: the requests sent on its branch in the project's folders. A branch name used again goes to the first PR still open that day, else to the last.
// `months` holds all the project's spending, and the part on no PR's branch.
// shortcut: a session started outside git writes HEAD for the branch, so its worktree's branch of today counts; read the reflog if worktrees change branches often.
export function costsOf(rows, folders, prs, ref) {
  const inside = folders.map(f => ({ ...f, path: folded(f.path) })).sort((a, b) => b.path.length - a.path.length)
  const byBranch = new Map()
  for (const pr of [...prs].sort((a, b) => a.n - b.n)) if (pr.branch && pr.branch !== ref) byBranch.set(pr.branch, [...(byBranch.get(pr.branch) ?? []), pr])
  const found = new Map()
  const months = {}
  for (const row of rows) {
    const cwd = folded(row.cwd)
    const folder = inside.find(f => cwd === f.path || cwd.startsWith(`${f.path}/`))
    if (!folder) continue
    const named = byBranch.get(row.branch === 'HEAD' ? folder.branch : row.branch) ?? []
    const pr = named.find(p => !(p.merged ?? p.closed) || localDay(p.merged ?? p.closed) >= row.day) ?? named.at(-1)
    const month = (months[row.day.slice(0, 7)] ??= { usd: 0, other: 0 })
    month.usd += row.usd
    if (!pr) {
      month.other += row.usd
      continue
    }
    const had = found.get(pr.n) ?? { n: pr.n, usd: 0, last: row.day }
    had.usd += row.usd
    if (row.day > had.last) had.last = row.day
    found.set(pr.n, had)
  }
  for (const m of Object.values(months)) Object.assign(m, { usd: cents(m.usd), other: cents(m.other) })
  return { prs: [...found.values()].map(p => ({ ...p, usd: cents(p.usd) })).sort((a, b) => a.n - b.n), months }
}
