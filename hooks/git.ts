import type { EngineInterface } from 'claude-code'

import { DOC_TYPES } from './gate'

// Where the branch stands against its base: `behind` commits on the base HEAD lacks, `files` the base changed since they split (absolute paths, as the session sees them).
export type BaseDrift = { base: string; ahead: number; behind: number; files: string[] }

// `git rev-list --left-right --count HEAD...<base>` prints "<ahead>\t<behind>".
export function parseCounts(out: string): { ahead: number; behind: number } | undefined {
  const m = out.trim().match(/^(\d+)\s+(\d+)$/)
  return m ? { ahead: Number(m[1]), behind: Number(m[2]) } : undefined
}

// Files this session edited that the base changed too: where a rebase meets conflicts.
export function overlap(baseFiles: readonly string[], edited: readonly string[]): string[] {
  const changed = new Set(baseFiles)
  return edited.filter(p => changed.has(p))
}

// The repo root as the session sees it: `cwd` less `git rev-parse --show-prefix`, so a repo opened through a symlink keeps its path.
export function repoRoot(cwd: string, prefix: string): string | undefined {
  const dir = cwd.replace(/\/+$/, '')
  const sub = prefix.replace(/\/+$/, '')
  if (!sub) return dir
  return dir.endsWith(`/${sub}`) ? dir.slice(0, -sub.length - 1) : undefined
}

// No prompt for credentials: a fetch that needs one fails instead of hanging.
async function git($: EngineInterface, cwd: string, args: string[]): Promise<string | undefined> {
  const r = await $.process.run(['git', ...args], { cwd, env: { GIT_TERMINAL_PROMPT: '0' }, timeoutMs: 20_000 })
  return r.exitCode === 0 ? r.stdout.trim() : undefined
}

// Exit 1 says not ignored (a tracked file too); no repo or a timeout counts as ignored, since no commit can take the file.
export async function isIgnored($: EngineInterface, cwd: string, path: string): Promise<boolean> {
  const r = await $.process.run(['git', 'check-ignore', '-q', path], { cwd, timeoutMs: 3000 }).catch(() => undefined)
  return r?.exitCode !== 1
}

// The base is the remote's default branch, else origin/main; no repo or no remote gives undefined.
// `fetch` first updates the base's remote-tracking ref; without it, or in a repo not safe to fetch in, the last fetch, by hand or otherwise, counts.
export async function readBase($: EngineInterface, cwd: string, fetch: boolean): Promise<BaseDrift | undefined> {
  const prefix = await git($, cwd, ['rev-parse', '--show-prefix'])
  if (prefix === undefined) return undefined
  const root = repoRoot(cwd, prefix) ?? (await git($, cwd, ['rev-parse', '--show-toplevel']))
  const base = (await git($, cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])) || 'origin/main'
  if (fetch && (await isPlainRepo($, cwd).catch(() => false))) await git($, cwd, ['fetch', '--no-recurse-submodules', '--quiet', '--no-tags', 'origin', `refs/heads/${base.replace(/^origin\//, '')}`]).catch(() => undefined)
  const counts = parseCounts((await git($, cwd, ['rev-list', '--left-right', '--count', `HEAD...${base}`])) ?? '')
  if (!counts) return undefined
  // Unquoted, so names with non-ASCII characters read as they are.
  const names = counts.behind > 0 ? ((await git($, cwd, ['-c', 'core.quotePath=false', 'diff', '--name-only', `HEAD...${base}`])) ?? '') : ''
  return { base, ...counts, files: names.split('\n').filter(Boolean).map(f => `${root}/${f}`) }
}

// The commit and what tracked files differ from it, docs left out (untracked build or test output is no edit): compared at a turn's start and end to see edits no edit tool made.
export type WorkState = { head: string; text: string; diff: string }
const NOT_DOCS = ['.', ...DOC_TYPES.map(x => `:!*.${x}`)]
const DIFF_ARGS = ['--relative', '--src-prefix=a/', '--dst-prefix=b/', '--no-ext-diff', '--no-color', '--ignore-submodules=all', '--', ...NOT_DOCS]

// Undefined when it cannot say: no repo, a repo not safe to ask, no commit, a timeout, or more output than the host hands over. No optional locks: a status must not get in the way of Claude's own git. No submodules: git would obey their config, which nobody checked.
export async function workState($: EngineInterface, cwd: string): Promise<WorkState | undefined> {
  if (!(await isPlainRepo($, cwd))) return undefined
  const run = (args: string[]) => $.process.run(['git', '--no-optional-locks', ...args], { cwd, timeoutMs: 3000 })
  const [head, status, diff] = await Promise.all([run(['rev-parse', 'HEAD']), run(['status', '--porcelain', '--untracked-files=no', '--ignore-submodules=all', '--', ...NOT_DOCS]), run(['diff', 'HEAD', ...DIFF_ARGS])])
  if ([head, status, diff].some(r => r.exitCode !== 0 || r.isStdoutTruncated)) return undefined
  return { head: head.stdout.trim(), text: `${status.stdout}\n${diff.stdout}`, diff: diff.stdout }
}

// A new commit moves the diff without any edit: that says nothing.
export const isWorkChanged = (a: WorkState | undefined, b: WorkState | undefined): b is WorkState => a !== undefined && b !== undefined && a.head === b.head && a.text !== b.text

const COMMIT_MOVE = /^commit(?: \(amend\))?: /
const REFLOG_ROOM = 50

// What the work tree differs in from the prompt's commit. Once the head moved, only when nothing but commits moved it: a pull or a checkout is not the turn's work.
// `now` came from `workState`, so the repo was just found safe to ask.
// shortcut: the newest 50 reflog entries, and a stash pop, a `git checkout <ref> -- file` or someone else's edit in the folder reads as the turn's; upgrade when turns commit more often or that misleads.
export async function diffSince($: EngineInterface, cwd: string, before: WorkState, now: WorkState): Promise<string | undefined> {
  if (before.head === now.head) return now.diff
  const run = (args: string[]) => $.process.run(['git', '--no-optional-locks', ...args], { cwd, timeoutMs: 3000 })
  const log = await run(['log', '-g', `-n${REFLOG_ROOM}`, '--no-show-signature', '--format=%H %gs', 'HEAD'])
  if (log.exitCode !== 0) return undefined
  const moves = log.stdout.split('\n').filter(Boolean)
  const at = moves.findIndex(m => m.startsWith(`${before.head} `))
  if (at < 0 || !moves.slice(0, at).every(m => COMMIT_MOVE.test(m.slice(m.indexOf(' ') + 1)))) return undefined
  const diff = await run(['diff', before.head, ...DIFF_ARGS])
  return diff.exitCode === 0 && !diff.isStdoutTruncated ? diff.stdout : undefined
}

// The lines under `cwd`, as they are or in the commit `ref`, that hold one of the fixed strings, docs left out; undefined when git cannot say. `-e` takes a pattern that starts with a dash. A word comes with the lines above it, where Rust marks a test.
export async function grepLines($: EngineInterface, cwd: string, patterns: readonly string[], isWord: boolean, ref?: string): Promise<string[] | undefined> {
  const r = await $.process.run(['git', '--no-optional-locks', 'grep', '-h', '-I', '-F', '--no-color', '--no-line-number', '--no-column', ...(isWord ? ['-w', '-B4'] : []), ...(ref ? [] : ['--untracked']), '--no-recurse-submodules', ...patterns.flatMap(p => ['-e', p]), ...(ref ? [ref] : []), '--', ...NOT_DOCS], { cwd, timeoutMs: 3000 }).catch(() => undefined)
  if (r?.exitCode === 1) return []
  return r?.exitCode === 0 && !r.isStdoutTruncated ? r.stdout.split('\n').filter(Boolean) : undefined
}

const MAX_DIRTY = 500
// A repo's own config can name programs that git runs in `status`, `diff` and `fetch`; Claude Code turns some off for a mod's git (hooks, fsmonitor, gpg), not all (a filter, ssh, uploadpack), and a command may have entered a downloaded one: these keys name none.
const PLAIN_CONFIG = /^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol|hookspath|quotepath|worktree)|remote\..+\.(url|pushurl|fetch|push|tagopt|prune|gh-resolved)|(branch|user)\..+|lfs\.(repositoryformatversion|.+\.(access|locksverify))|submodule\..+\.(url|active)|(commit|tag)\.gpgsign|gc\.auto|notes\.rewriteref|(pull|rebase|push|init)\.\w+)$/i

export async function isPlainRepo($: EngineInterface, cwd: string): Promise<boolean> {
  const r = await $.process.run(['git', '--no-optional-locks', 'config', '--local', '--list', '--name-only', '-z'], { cwd, timeoutMs: 3000 })
  return r.exitCode === 0 && !r.isStdoutTruncated && r.stdout.split('\0').every(key => !key || PLAIN_CONFIG.test(key))
}

// The files in `cwd`'s repo written between two times, first written first: a shell command's, among what git lists as changed or committed since.
// Undefined when git cannot say or is not safe to ask.
// shortcut: a deleted or ignored file and a copy that keeps its old time are not seen, and commands that ran at once share their files; upgrade when that misleads.
export async function shellChanges($: EngineInterface, cwd: string, from: number, to: number): Promise<string[] | undefined> {
  if (!(await isPlainRepo($, cwd))) return undefined
  const run = (args: string[]) => $.process.run(['git', '--no-optional-locks', ...args], { cwd, timeoutMs: 3000 })
  const [prefix, status, log] = await Promise.all([
    run(['rev-parse', '--show-prefix']),
    run(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=all']),
    run(['log', `--since=${Math.floor(from / 1000)}`, '-z', '--name-only', '--format=']),
  ])
  const root = repoRoot(cwd, prefix.stdout.trim())
  if (prefix.exitCode !== 0 || status.exitCode !== 0 || status.isStdoutTruncated || root === undefined) return undefined
  // A repo with no commit yet has no log.
  const committed = log.exitCode === 0 ? log.stdout.split('\0') : []
  const paths = [...new Set([...status.stdout.split('\0').map(x => x.slice(3)), ...committed].filter(Boolean))].map(p => `${root}/${p}`)
  if (paths.length > MAX_DIRTY) return undefined
  const written = await Promise.all(paths.map(path => $.fs.stat(path).then(s => ({ path, at: s.kind === 'file' ? s.mtimeMs : 0 }), () => ({ path, at: 0 }))))
  return written.filter(f => f.at >= from && f.at <= to).sort((a, b) => a.at - b.at).map(f => f.path)
}

// Each file's part of a `git diff --relative`, by its path in the session folder.
// shortcut: a path git quotes (spaces, non-ASCII) has no part here, so the edit counts but its name is missing; upgrade when such names matter.
export function partsByFile(diff: string): Map<string, string> {
  return new Map(diff.split(/^(?=diff --git )/m).flatMap(part => {
    const path = part.match(/^diff --git a\/(.+?) b\//)?.[1]
    return path === undefined ? [] : [[path, part] as const]
  }))
}

// The files whose diff against the commit changed between two states: what the turn edited, by any means.
export function changedFiles(a: WorkState, b: WorkState): string[] {
  const [x, y] = [partsByFile(a.diff), partsByFile(b.diff)]
  return [...new Set([...x.keys(), ...y.keys()])].filter(path => x.get(path) !== y.get(path))
}
