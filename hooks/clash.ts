import { atom, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { shortPath } from './format'
import { isPlainRepo } from './git'
import { CLASH_MS } from './insights'
import { workName } from './learning'
import { cfg, INIT } from './state'

const insights = atom({ plugin: 'agentmon-live', key: 'insights' } as const, INIT.insights)

// When each session last edited a file, for sessions side by side: `<folder>/<2 hex>.json` maps a file's hashed path to session ids and times.
// 256 small files, not one entry in `$.store`: every session rewrites that file whole, and an edit here must not cost a learned record.
// shortcut: two sessions writing one file in the same instant lose an entry, so a warning; lock it if that shows.
type Edits = Record<string, Record<string, number>>
const ENDED = 'ended'

async function folder($: EngineInterface): Promise<string | undefined> {
  const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE'))
  return home ? `${home}/.claude/agentmon-live/edits` : undefined
}

async function load<T>($: EngineInterface, file: string): Promise<Record<string, T>> {
  const v: unknown = await $.fs.read(file).then(JSON.parse, () => undefined)
  return v && typeof v === 'object' ? (v as Record<string, T>) : {}
}

const isRecent = (at: unknown, now: number) => typeof at === 'number' && now - at < CLASH_MS

// The other session's edit is in no commit yet. Where git cannot answer, or its config is not safe to run it with, there is no warning: the drafted check needs `git diff`.
async function isUncommitted($: EngineInterface, path: string, at: number): Promise<boolean> {
  const dir = path.replace(/[\\/][^\\/]*$/, '') || '/'
  if (!(await isPlainRepo($, dir).catch(() => false))) return false
  const r = await $.process.run(['git', '--no-optional-locks', 'log', '-1', '--format=%ct', '--', path], { cwd: dir, timeoutMs: 3000 }).catch(() => undefined)
  // A file in no commit prints nothing, which counts as time 0.
  return r?.exitCode === 0 && Number(r.stdout.trim()) * 1000 + 999 < at
}

let last: Promise<unknown> = Promise.resolve()
// One after the other: a session's parallel edits can meet in one file.
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = last.then(work)
  last = run.catch(() => undefined)
  return run
}

// After an edit: takes the file for this session, and warns when another open session edited it too and did not commit that.
// shortcut: edits by shell commands are not seen, and one file under two paths (a symlink) counts as two; resolve paths if that gets missed.
export function noteClash($: EngineInterface, path: string, at: number): Promise<void> {
  return inTurn(async () => {
    const dir = await folder($)
    if (!dir) return
    const id = await $.session.id()
    const key = workName(path)
    const file = `${dir}/${key.slice(0, 2)}.json`
    const edits: Edits = await load($, file)
    const recent = (e: Edits[string]) => Object.entries(e).filter(([, t]) => isRecent(t, at))
    const known = recent(edits[key] ?? {})
    const kept = Object.entries(edits).map(([k, e]) => [k, Object.fromEntries(recent(e))] as const).filter(([, e]) => Object.keys(e).length > 0)
    await $.fs.write(file, JSON.stringify({ ...Object.fromEntries(kept), [key]: { ...Object.fromEntries(known), [id]: at } }))
    const ended = await load<number>($, `${dir}/${ENDED}.json`)
    const other = known.filter(([s, t]) => s !== id && (ended[s] ?? 0) < t).sort((a, b) => b[1] - a[1])[0]
    if (!other || !(await isUncommitted($, path, other[1]))) return
    let isNew = false
    await update($, insights, v => {
      isNew = v.clashes?.[path]?.id !== other[0]
      return { ...v, clashes: { ...v.clashes, [path]: { id: other[0], at: other[1] } } }
    })
    if (isNew) $.ui.toast(cfg.t.ins.clashToast(shortPath(path)))
  })
}

// A closed session's edits are no clash: most often the person goes on in a new one.
export function noteEnd($: EngineInterface, id: string): Promise<void> {
  return inTurn(async () => {
    const dir = await folder($)
    if (!dir) return
    const now = await $.clock.now()
    const file = `${dir}/${ENDED}.json`
    const kept = Object.entries(await load<number>($, file)).filter(([, at]) => isRecent(at, now))
    await $.fs.write(file, JSON.stringify({ ...Object.fromEntries(kept), [id]: now }))
  })
}

// A resumed session is open again, with the edits it made before.
export function noteStart($: EngineInterface, id: string): Promise<void> {
  return inTurn(async () => {
    const dir = await folder($)
    if (!dir) return
    const file = `${dir}/${ENDED}.json`
    const { [id]: endedAt, ...rest } = await load<number>($, file)
    if (endedAt !== undefined) await $.fs.write(file, JSON.stringify(rest))
  })
}
