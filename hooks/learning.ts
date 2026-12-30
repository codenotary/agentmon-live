import { atom, read, update } from 'claude-code'
import type { ContextMcpTool, EngineInterface } from 'claude-code'

import type { Bench, BenchRow, Learned, PromptBench, SessionRecord } from '../types'
import { addPrompt, benchReport, emptyBench, gapKinds, KEEP_BENCH, upsertRow } from './bench'
import { debug } from './debuglog'
import { addGaps, causeOf, KEEP_SESSIONS, lt, metBefore, newRecord, parseTranscript, serverOf, shapeLearned, storeKey, tally, totals, upsert, isFlaky, errorShare, trimTools } from './learn'
import { memRules, refsOf } from './memcheck'
import type { MemFile } from './memcheck'
import { keysOf, oldestOfOthers, rowKey, sameId, sessKey, toDrop } from './records'
import { cfg, INIT } from './state'

const learned = atom({ plugin: 'agentmon-live', key: 'learned' } as const, INIT.learned)

// This session's own record; it is rebuilt from the store on a reload.
let rec: SessionRecord | undefined
// The session's bench as it stood when this prompt came in: each turn end recomputes the prompt's part from it, so a turn the done gate sent back counts once.
let base: Bench | undefined
let cwd = ''
let memQueued = false
const warned = new Set<string>()

export async function configDir($: EngineInterface): Promise<{ conf: string; home: string }> {
  const home = (await $.env.get('HOME')) ?? ''
  return { conf: (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${home}/.claude`, home }
}

// A file name for a project folder: two FNV-1a hashes of its path, so the name says nothing of the path.
export function workName(dir: string): string {
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let i = 0; i < dir.length; i += 1) {
    const c = dir.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193) >>> 0
    b = Math.imul(b ^ c, 0x811c9dc5) >>> 0
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')
}

// The numbers the Review page reads from a bench row: counts and cost only, no prompts, file paths or names.
export function workRows(bench: readonly BenchRow[]) {
  return bench.map(r => {
    const usd = r.totalUsd ?? r.usd
    return { at: r.at, turns: r.turns, editTurns: r.editTurns, verified: r.verified, passed: r.passed, blocks: r.blocks, calls: r.calls, errors: r.errors, ...(usd ? { usd: Math.round(usd * 100) / 100 } : {}) }
  })
}

// The project's session rows for the web view's Review page, which reads them by the folder they name.
// shortcut: under $HOME/.claude/agentmon-live even with CLAUDE_CONFIG_DIR set, where the server looks; have the server say its folder if the two ever differ.
async function writeWork($: EngineInterface, bench: readonly BenchRow[]): Promise<void> {
  // The server looks under the account's home, which Windows names in USERPROFILE when HOME is unset.
  const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE')) || ''
  if (!home || !cwd || bench.length === 0) return
  await $.fs.write(`${home}/.claude/agentmon-live/work/${workName(cwd)}.json`, JSON.stringify({ v: 1, cwd, rows: workRows(bench) }))
}

// The project's folder under `projects/`, as Claude Code names it.
export function slug(dir: string): string {
  return dir.replace(/[^a-zA-Z0-9]/g, '-')
}

export function isMemoryPath(path: string): boolean {
  return /(^|\/)(CLAUDE(\.local)?\.md|MEMORY\.md)$|\/memory\/[^/]+\.md$/.test(path)
}

// Writes run one after another inside this session, so a memory check and a turn end that overlap do not interleave.
let saving = Promise.resolve()
function queue(job: () => Promise<void>): Promise<void> {
  saving = saving.then(job).catch(() => undefined)
  return saving
}

const EVICT_ROUNDS = 5
const EVICT_BATCH = 20

function keysNow($: EngineInterface): Promise<string[]> {
  return $.store.keys().catch(() => [])
}
function valueOf<T>($: EngineInterface, key: string): Promise<T | undefined> {
  return $.store.get(key).then(v => v as T | undefined, () => undefined)
}

// shortcut: a second failed write of any kind is taken for a full store; match the host's cap error once known.
async function putRoom($: EngineInterface, key: string, value: unknown): Promise<boolean> {
  for (let round = 0; round < EVICT_ROUNDS; round++) {
    if (await $.store.set(key, value).then(() => true, () => false)) return true
    if (round === 0) continue
    const victims = oldestOfOthers(await keysNow($), cwd, EVICT_BATCH)
    if (victims.length === 0) return false
    await dropKeys($, victims)
    void debug($, 'store.evict', { keys: victims.length })
  }
  return false
}

async function dropKeys($: EngineInterface, keys: readonly string[]) {
  for (const k of keys) await $.store.delete(k).catch(() => undefined)
}

// Returns whether the row is stored; a live row is not replaced by a transcript's copy, which counts as stored.
async function putRow($: EngineInterface, row: BenchRow, keys: readonly string[]): Promise<boolean> {
  const key = rowKey(cwd, row)
  const same = sameId(keys, 'row', cwd, row.id, key)
  const current = await Promise.all(same.map(k => valueOf<BenchRow>($, k)))
  if (!row.live && current.some(c => c?.live)) return true
  if (!(await putRoom($, key, row))) return false
  await dropKeys($, same)
  return true
}

// Keeps the last KEEP_SESSIONS sessions and KEEP_BENCH bench rows of this project.
async function prune($: EngineInterface) {
  const keys = await keysNow($)
  await dropKeys($, [...toDrop(keys, 'sess', cwd, KEEP_SESSIONS), ...toDrop(keys, 'row', cwd, KEEP_BENCH)])
}

// Returns whether the session and its bench row are stored.
async function putSession($: EngineInterface, r: SessionRecord): Promise<boolean> {
  const keys = await keysNow($)
  const key = sessKey(cwd, r)
  if (!(await putRoom($, key, trimTools(r)))) return false
  await dropKeys($, sameId(keys, 'sess', cwd, r.id, key))
  const [row] = upsertRow([], r)
  const isRowStored = row ? await putRow($, row, keys) : true
  await prune($)
  return isRowStored
}

// The last `keep` records of one id each, oldest first.
function mergeById<T extends { id: string; at: number }>(list: T[], keep: number): T[] {
  return [...new Map(list.map(x => [x.id, x] as const)).values()].sort((a, b) => a.at - b.at).slice(-keep)
}

// This project as the store holds it: its sessions and bench rows, and the memory findings. `entry` is the old single entry when the caller has read it already.
async function loadProject($: EngineInterface, entry?: Learned): Promise<Learned> {
  const keys = await keysNow($)
  const [sessions, rows, legacy] = await Promise.all([
    Promise.all(keysOf(keys, 'sess', cwd).slice(-KEEP_SESSIONS).map(k => valueOf<SessionRecord>($, k))),
    Promise.all(keysOf(keys, 'row', cwd).slice(-KEEP_BENCH).map(k => valueOf<BenchRow>($, k))),
    entry === undefined ? valueOf<Learned>($, storeKey(cwd)) : Promise.resolve(entry),
  ])
  // The old single entry may still hold sessions and rows an unfinished migration left behind; the keys win.
  const old = shapeLearned(legacy)
  return {
    current: '',
    mem: old.mem,
    sessions: mergeById([...old.sessions, ...sessions.filter((s): s is SessionRecord => s !== undefined)], KEEP_SESSIONS),
    bench: mergeById([...old.bench, ...rows.filter((r): r is BenchRow => r !== undefined)], KEEP_BENCH),
  }
}

// Moves sessions and bench rows out of the old single entry into their own keys; the entry keeps the memory findings.
async function migrate($: EngineInterface, entry: Learned | undefined) {
  const old = shapeLearned(entry)
  if (old.sessions.length === 0 && old.bench.length === 0) return
  let isAllMoved = true
  // A key written since (by this session or a parallel one) is newer than the entry's copy: it stays.
  const keys = await keysNow($)
  const has = (kind: 'sess' | 'row', id: string) => sameId(keys, kind, cwd, id, '').length > 0
  for (const r of old.sessions) if (!has('sess', r.id) && !(await putSession($, r))) isAllMoved = false
  for (const row of old.bench) if (!has('row', row.id) && !(await putRow($, row, await keysNow($)))) isAllMoved = false
  // The old entry is cleared only once every session and row is in its own key; otherwise loadProject still reads it.
  if (isAllMoved) await putRoom($, storeKey(cwd), { mem: old.mem, sessions: [], bench: [] })
}

export async function startLearning($: EngineInterface, dir: string) {
  cwd = dir
  if (!cfg.learning) return
  const [id, now] = await Promise.all([$.session.id(), $.clock.now()])
  const entry = await valueOf<Learned>($, storeKey(cwd))
  await queue(() => migrate($, entry))
  const stored = await loadProject($, entry)
  rec = stored.sessions.find(s => s.id === id) ?? newRecord(id, now)
  await update($, learned, () => ({ ...stored, current: id }))
  void writeWork($, stored.bench).catch(() => undefined)
  queueMemoryCheck($)
}

// Every tool call, main loop and subagents; a known-flaky tool gets one toast the first time this session.
export async function noteCall($: EngineInterface, tool: string, isError: boolean, error: string, resultTokens: number, call?: string) {
  if (!rec || !cfg.learning) return
  tally(rec, tool, isError, error, resultTokens, call)
  if (isError && call) await findMet($, rec, error, call).catch(() => undefined)
  if (warned.has(tool)) return
  warned.add(tool)
  const t = totals(await read($, learned)).tools[tool]
  if (t && isFlaky(t)) $.ui.toast(lt().flakyToast(tool, Math.round(errorShare(t) * 100)))
}

// An error an earlier session hit too, while that session's transcript is still there to read.
async function findMet($: EngineInterface, r: SessionRecord, error: string, call: string) {
  const cause = causeOf(error)
  // `tally` kept this call only when its tool runs code.
  if (!cause || r.errAt?.[cause] !== call) return
  const before = metBefore(await read($, learned), r.id, cause)
  if (before.length === 0) return
  const { conf } = await configDir($)
  for (const s of before) {
    const path = `${conf}/projects/${slug(cwd)}/${s.id}.jsonl`
    if (!(await $.fs.exists(path))) continue
    await update($, learned, l => ({ ...l, met: { cause, call: s.call, path, at: s.at } }))
    return
  }
}

export async function newPrompt($: EngineInterface) {
  base = rec?.bench
  if ((await read($, learned)).met) await update($, learned, l => ({ ...l, met: undefined }))
}

export function notePrompt(p: PromptBench) {
  if (!rec) return
  base ??= rec.bench ?? emptyBench(true, true)
  rec.bench = { ...addPrompt(base, p), mod: true, live: true, outTokens: rec.bench?.outTokens ?? 0, fable: rec.bench?.fable ?? 0 }
}

// The done gate sent the turn back: what it found, read from its own words as a transcript would be.
export function noteGaps(feedback: string) {
  if (rec) addGaps(rec, gapKinds(feedback))
}

export function noteCompact(tokens: number | undefined) {
  if (rec && tokens) rec.compactAt.push(tokens)
}

// The end of each main turn: the session's record so far replaces its earlier one in the store.
export async function saveTurn($: EngineInterface, u: { tokens?: number; window?: number; mcpTools?: readonly ContextMcpTool[]; model: string; effort: string; outTokens: number; fable: number; usd?: number; totalUsd?: number; isContinued?: boolean }) {
  if (!rec || !cfg.learning) return
  const r = rec
  // Session totals; the larger one survives a reload or `/agentmon clear`, which start them again from 0.
  const b = r.bench ?? emptyBench(true, true)
  r.bench = { ...b, mod: true, live: true, outTokens: Math.max(b.outTokens, u.outTokens), fable: Math.max(b.fable, u.fable), usd: Math.max(b.usd ?? 0, u.usd ?? 0) || undefined, totalUsd: Math.max(b.totalUsd ?? 0, u.totalUsd ?? 0) || undefined }
  // A turn the done gate sent back is still the same prompt's turn.
  if (!u.isContinued) r.turns += 1
  r.peak = Math.max(r.peak, u.tokens ?? 0)
  r.window = u.window ?? r.window
  r.model = u.model || r.model
  r.effort = u.effort || r.effort
  // No breakdown this turn: the MCP figures from the last one that had it stay.
  if (u.mcpTools) {
    const mcp: Record<string, number> = {}
    for (const m of u.mcpTools) {
      const server = serverOf(m.name)
      if (server && m.isLoaded) mcp[server] = (mcp[server] ?? 0) + m.tokens
    }
    r.mcp = mcp
  }
  // `session.compact` may never arrive (a mod outermost skips it); the transcript holds every compaction.
  const logged = await compactsOf($, r.id)
  if (logged) r.compactAt = logged
  const copy = structuredClone(r)
  await queue(async () => {
    await putSession($, copy)
  })
  await update($, learned, l => ({ ...upsert(l, copy), current: copy.id }))
  void writeWork($, (await read($, learned)).bench).catch(() => undefined)
}

// shortcut: needs `grep` on the PATH, so on Windows only the live event counts; read the file in parts if that matters there.
async function compactsOf($: EngineInterface, id: string): Promise<number[] | undefined> {
  const { conf } = await configDir($)
  const r = await $.process.run(['grep', '-F', '"compact_boundary"', `${conf}/projects/${slug(cwd)}/${id}.jsonl`]).catch(() => undefined)
  // Exit 1 is no match: no compaction yet. Anything else (no file, no grep) leaves the live count.
  if (r?.exitCode === 1) return []
  return r?.exitCode === 0 ? parseTranscript(id, r.stdout).compactAt : undefined
}

// `/agentmon learn [dir]`: past transcripts of this project, or of `dir`, into the store.
export async function learnCommand($: EngineInterface, arg: string): Promise<string> {
  const t = lt()
  if (!cfg.learning || !rec) return t.learningOff
  const { conf } = await configDir($)
  const dir = arg || `${conf}/projects/${slug(cwd)}`
  // Only the newest KEEP_BENCH can be kept, so older files are not read at all.
  const entries = (await $.fs.list(dir).catch(() => []))
    .filter(e => e.kind === 'file' && e.name.endsWith('.jsonl'))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, KEEP_BENCH)
  if (entries.length === 0) return t.learnNone(dir)
  // A session recorded live knows more (MCP schemas, window, effort) than its transcript: keep it.
  // One from a version that did not count the done gate's catches gets only those from its transcript.
  const proj = await loadProject($)
  const have = new Map(proj.sessions.map(s => [s.id, s]))
  // A session with a row and no record any more: learned already, or recorded live, which outranks its transcript.
  const rows = new Set(proj.bench.map(r => r.id))
  const recs: SessionRecord[] = []
  const filled: SessionRecord[] = []
  let skipped = 0
  for (const e of entries) {
    const id = e.name.slice(0, -'.jsonl'.length)
    const old = have.get(id)
    if (id === rec.id || (old && old.gaps && old.errs && old.errAt) || (!old && rows.has(id))) continue
    const path = `${dir}/${e.name}`
    // shortcut: a transcript over the 4 MiB read cap is learned from its last 4 MiB only; read it in parts if early turns matter.
    const text = await $.fs.read(path).catch(async () => {
      const r = await $.process.run(['tail', '-c', '4000000', path]).catch(() => undefined)
      return r?.exitCode === 0 ? r.stdout : undefined
    })
    if (text === undefined) skipped++
    else if (old) {
      const p = parseTranscript(id, text)
      filled.push({ ...old, gaps: old.gaps ?? p.gaps, errs: old.errs ?? p.errs ?? {}, errAt: old.errAt ?? p.errAt ?? {} })
    }
    else {
      const r = parseTranscript(id, text)
      // A session that ran with the mod left an `active:` key, gate block or not.
      if (r.bench && (await $.store.get(`active:${id}`).catch(() => undefined))) r.bench.mod = true
      recs.push(r)
    }
  }
  // Only the newest KEEP_SESSIONS records get a session key, the rest their bench row only: nothing is written to be pruned at once.
  const all = [...filled, ...recs]
  const cutoff = [...new Map([...have.values(), ...all].map(s => [s.id, s.at])).values()].sort((a, b) => b - a)[KEEP_SESSIONS - 1] ?? 0
  await queue(async () => {
    for (const r of all) {
      if (r.at >= cutoff) await putSession($, r)
      else {
        const [row] = upsertRow([], r)
        if (row) await putRow($, row, await keysNow($))
      }
    }
  })
  await update($, learned, l => all.reduce(upsert, l))
  const calls = recs.reduce((n, r) => n + Object.values(r.tools).reduce((m, x) => m + x.calls, 0), 0)
  const compactions = recs.reduce((n, r) => n + r.compactAt.length, 0)
  return t.learned(recs.length, calls, compactions, skipped)
}

// `/agentmon bench`: this project's sessions with and without the mod, this one included as it stands.
export async function benchCommand($: EngineInterface): Promise<string> {
  if (!cfg.learning || !rec) return lt().learningOff
  const [stored, now] = await Promise.all([loadProject($), $.clock.now()])
  return benchReport(upsertRow(stored.bench, rec), now)
}

export function queueMemoryCheck($: EngineInterface) {
  if (memQueued || !cfg.learning) return
  memQueued = true
  $.clock.after(1000, async () => {
    memQueued = false
    await checkMemory($).catch(() => undefined)
  })
}

// A ref whose top folder is missing under `root` belongs elsewhere: another repository, or a URL route (`/api/config`).
async function lookup($: EngineInterface, root: string, ref: string): Promise<'found' | 'missing' | 'elsewhere'> {
  const cut = ref.indexOf('/', 1)
  if (cut > 0 && !(await $.fs.exists(root + ref.slice(0, cut)).catch(() => true))) return 'elsewhere'
  return (await $.fs.exists(root + ref).catch(() => true)) ? 'found' : 'missing'
}

// The git repositories right under `dir`, each with its top-level names, so a ref is looked up only where its top folder is.
async function childRepos($: EngineInterface, dir: string): Promise<{ root: string; tops: Set<string> }[]> {
  const dirs = (await $.fs.list(dir).catch(() => [])).filter(e => e.kind === 'dir')
  const repos = await Promise.all(dirs.map(async e => {
    const path = `${dir}/${e.name}`
    if (!(await $.fs.exists(`${path}/.git`).catch(() => false))) return undefined
    return { root: `${path}/`, tops: new Set((await $.fs.list(path).catch(() => [])).map(x => x.name)) }
  }))
  return repos.filter(r => r !== undefined)
}

// shortcut: read once per session folder, so a repository cloned during the session is not seen; read again on a change if that matters.
let repoCache: { dir: string; repos: { root: string; tops: Set<string> }[] } | undefined

// The memory and instruction files the session loads, plus the project's auto-memory folder.
let lastMem: string | undefined

async function checkMemory($: EngineInterface) {
  const { conf, home } = await configDir($)
  const memDir = `${conf}/projects/${slug(cwd)}/memory`
  const [u, entries] = await Promise.all([$.session.usage({ breakdown: 'summary' }).catch(() => undefined), $.fs.list(memDir).catch(() => [])])
  const dir = entries.filter(e => e.kind === 'file').map(e => e.name)
  const paths = [...new Set([...(u?.context.breakdown?.memoryFiles.map(m => m.path) ?? []), ...dir.filter(n => n.endsWith('.md')).map(n => `${memDir}/${n}`)])]
  const files: MemFile[] = []
  for (const path of paths) {
    const text = await $.fs.read(path).catch(() => undefined)
    if (text !== undefined) files.push({ path, text, inDir: path.startsWith(`${memDir}/`) })
  }
  const missing = new Map<string, string>()
  const refs = [...refsOf(files, home, [memDir, cwd])]
  // In a workspace root that holds several repositories, a relative ref may name a file in any of them.
  if (repoCache?.dir !== cwd) repoCache = { dir: cwd, repos: await childRepos($, cwd) }
  const { repos } = repoCache
  // All lookups at once: the cap is per file, so a big folder names thousands of paths.
  const gone = await Promise.all(refs.map(async ([ref]) => {
    if (ref.startsWith('/')) return (await lookup($, '', ref)) === 'missing'
    const rel = ref.replace(/^(\.\/)+/, '')
    const top = rel.slice(0, rel.indexOf('/'))
    const looks = await Promise.all([`${cwd}/`, ...repos.filter(r => r.tops.has(top)).map(r => r.root)].map(root => lookup($, root, rel)))
    return looks.includes('missing') && !looks.includes('found')
  }))
  // In the files' order, so the same findings compare equal from run to run.
  refs.forEach(([ref, file], i) => { if (gone[i]) missing.set(ref, file) })
  const mem = memRules(files, dir, missing)
  // The same findings as last time: nothing to write.
  const memJson = JSON.stringify(mem)
  if (memJson === lastMem) return
  lastMem = memJson
  await queue(async () => {
    const { current: _, ...kept } = { ...shapeLearned(await valueOf<Learned>($, storeKey(cwd))), mem }
    await putRoom($, storeKey(cwd), kept)
  })
  await update($, learned, l => ({ ...l, mem }))
}

// `/agentmon memory`: the findings as text, checked again first.
export async function memoryCommand($: EngineInterface): Promise<string> {
  const t = lt()
  if (!cfg.learning || !rec) return t.learningOff
  await checkMemory($)
  const { mem } = await read($, learned)
  if (mem.length === 0) return t.memoryNone
  return [t.memoryHead(mem.length), ...mem.map(f => `- ${t.mem[f.kind](f.detail)}`)].join('\n')
}
