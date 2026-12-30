import type { Active, Card, Check, Insights, Leak, TurnTime, TestReview } from '../types'
import { needsReview, reviewLines, reviewText } from './testreview'
import { fenced } from './lang/fenced'
import { clockTime, decimal, isHigh, kilo, limitName, modelName, pad, shortPath, callText } from './format'
import type { BaseDrift } from './git'
import { overlap } from './git'
import { isOversized, sizeCfg } from './sizeguard'
import { cfg } from './state'

// Thresholds: what counts as long, big, often. Kept here so the rules read in one place.
export const LONG_CALL_MS = 60_000
export const LONG_FACTOR = 3
export const SILENT_AGENT_MS = 180_000
export const LOOP_FAILS = 3
export const BIG_RESULT_TOKENS = 10_000
export const BIG_RECENT_MS = 10 * 60_000
export const REREADS = 3
export const CHURN_EDITS = 6
// How long another session's edit of a file counts as work side by side.
export const CLASH_MS = 2 * 3_600_000
export const WAIT_SHARE = 0.3
export const WAIT_MIN_MS = 30_000
export const LOW_CACHE = 0.4
export const CACHE_MIN_TOKENS = 30_000
export const SWITCHES = 8
export const SINK_SHARE = 0.6
export const SINK_MIN_MS = 60_000
export const CONTEXT_JUMP = 50_000
export const MCP_SHARE = 0.1
// Plan-window pace is judged over readings 5 to 15 minutes apart.
export const PACE_MIN_MS = 5 * 60_000
export const PACE_MAX_MS = 15 * 60_000
// How long the prompt cache keeps what a request wrote, by the lifetime the API reported; past it a large session pays to write it again.
export const TTL_MS = { '5m': 300_000, '1h': 3_600_000 } as const
// The last fifth of the lifetime counts as expiring: one minute of five, twelve of sixty.
export const EXPIRING_SHARE = 0.2
export const COLD_MIN_TOKENS = 150_000
// Cache reads per turn climbed when the last turns' median is this many times the earlier turns' and at least this large.
export const READ_RECENT = 3
export const READ_RISE = 2
export const READ_MIN_TOKENS = 1_000_000
// Share of the auto-compact threshold in use, in percent: compaction approaching, then likely soon.
export const COMPACT_NEAR = 75
export const COMPACT_SOON = 90
// Corrections in a row before Focus suggests starting over, and the reads a subagent needs before its model is questioned.
export const CORRECTIONS = 2
export const READ_ONLY_CALLS = 3
// Built-in agents whose model the person does not set.
const BUILT_IN = new Set(['Explore', 'Plan', 'general-purpose', 'fork', 'claude-code-guide', 'statusline-setup'])
// A prompt that says the last change did not work. shortcut: keywords miss rephrased complaints; a model check would catch more.
const CORRECTION =
  /\b(still (?:fails?|failing|broken|wrong|not|doesn'?t|does not)|(?:doesn'?t|does not|didn'?t|did not) work|not (?:fixed|working)|you (?:forgot|missed|broke)|same (?:error|issue|problem|bug)|wrong again)\b|funktioniert (?:immer )?noch nicht|geht (?:immer )?noch nicht|immer noch (?:falsch|kaputt|derselbe|der gleiche)|ne (?:marche|fonctionne) (?:toujours )?pas|toujours (?:pas|la même erreur)|sigue (?:sin funcionar|fallando|igual)|no funciona|还是不行|还是错|仍然不行|まだ(?:動かない|直って|同じエラー)|直っていない/i
// A person's short reply; long texts are pasted logs, teammate messages or summaries that quote such words.
export const CORRECTION_MAX = 400
export const isCorrection = (text: string) => text.length <= CORRECTION_MAX && CORRECTION.test(text)

// A turn only in parts of the project the session had not worked in, with the context already large: likely an unrelated task.
export function isNewTask(here: readonly string[], past: readonly string[], ctxStart = 0): boolean {
  return here.length > 0 && past.length > 0 && !here.some(a => past.includes(a)) && ctxStart >= COLD_MIN_TOKENS
}
const KEEP_KEYS = 200
const KEEP_DURATIONS = 20

// 850 -> 0.9s, 12_400 -> 12s, 252_000 -> 4m12s, 3_840_000 -> 1h04m
export function dur(ms: number): string {
  const s = Math.max(0, ms) / 1000
  if (s < 10) return `${decimal(s)}s`
  if (s < 60) return `${Math.round(s)}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m${pad(Math.floor(s % 60))}s`
  return `${Math.floor(m / 60)}h${pad(m % 60)}m`
}

// What a tool result costs the context, roughly: four characters a token.
export function estTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

// The `n` largest counts of at least `min`, largest first.
export function topCounts(r: Record<string, number>, n: number, min: number): [string, number][] {
  return Object.entries(r)
    .filter(([, v]) => v >= min)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
}

export function p90(list: readonly number[]): number | undefined {
  if (list.length === 0) return undefined
  const s = [...list].sort((a, b) => a - b)
  return s[Math.ceil(s.length * 0.9) - 1]
}

export function median(list: readonly number[]): number | undefined {
  if (list.length === 0) return undefined
  const s = [...list].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2
}

const SPARK = '▁▂▃▄▅▆▇█'

// One cell per value, scaled to the largest; the last `width` values.
export function sparkline(values: readonly number[], width: number): string {
  const v = values.slice(-width)
  const top = Math.max(1, ...v)
  return v.map(x => SPARK[Math.min(7, Math.floor((x / top) * 7.999))] ?? '▁').join('')
}

// Folders that hold the project's real areas one level deeper.
const CONTAINERS = new Set(['src', 'packages', 'apps', 'lib', 'internal', 'cmd', 'pkg', 'services', 'crates', 'modules'])

// The part of the project a path is in: `hooks`, `src/api`, `.` for the root; outside it, its own folder.
export function areaOf(path: string, cwd: string): string {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const p = norm(path)
  const root = norm(cwd)
  const inside = root && (p === root || p.startsWith(`${root}/`))
  const rel = inside ? p.slice(root.length + 1) : p
  const dirs = rel.split('/').slice(0, -1).filter(Boolean)
  if (!inside) return shortPath(dirs.join('/') || '/')
  if (dirs.length === 0) return '.'
  return dirs.slice(0, CONTAINERS.has(dirs[0] ?? '') ? 2 : 1).join('/')
}

// The file a call reads or edits, if it names one.
export function fileOf(call: object): string | undefined {
  const a = call as Record<string, unknown>
  const v = a.file_path ?? a.notebook_path
  return typeof v === 'string' && v ? v : undefined
}

// The path a call works on, if it names one: its file, or the folder a search looks in.
export function pathOf(call: object): string | undefined {
  const v = (call as Record<string, unknown>).path
  return fileOf(call) ?? (typeof v === 'string' && v ? v : undefined)
}

// Keep the `n` keys with the highest counts, so a long session's maps stay small; among equal counts the newest stays, so a new key can still grow.
export function trimCounts(r: Record<string, number>, n = KEEP_KEYS): Record<string, number> {
  const entries = Object.entries(r)
  return entries.length <= n ? r : Object.fromEntries(entries.reverse().sort((a, b) => b[1] - a[1]).slice(0, n))
}

export function bump(r: Record<string, number>, key: string, by = 1): Record<string, number> {
  const next = { ...r, [key]: (r[key] ?? 0) + by }
  if (Object.keys(next).length <= KEEP_KEYS) return next
  // The key just counted always stays: cut by its count of 1, a key that arrives late could never grow.
  const { [key]: mine, ...rest } = next
  return { ...trimCounts(rest, KEEP_KEYS - 1), [key]: mine! }
}

export function pushDuration(r: Record<string, number[]>, tool: string, ms: number): Record<string, number[]> {
  return { ...r, [tool]: [...(r[tool] ?? []), ms].slice(-KEEP_DURATIONS) }
}

// A turn's buckets with the time not yet booked added to the bucket the clock is in.
export function liveBuckets(turn: TurnTime, now: number): Record<string, number> {
  if (!turn.mode || turn.since === undefined) return turn.buckets
  return { ...turn.buckets, [turn.mode]: (turn.buckets[turn.mode] ?? 0) + Math.max(0, now - turn.since) }
}

// Buckets largest first, as `[name, ms, share]`, zero buckets left out.
export function shares(buckets: Record<string, number>): [string, number, number][] {
  const total = Object.values(buckets).reduce((a, b) => a + b, 0)
  if (total <= 0) return []
  return Object.entries(buckets)
    .filter(([, ms]) => ms > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, ms]) => [k, ms, ms / total])
}

// Splits `width` cells over shares by largest remainder, so the parts always add up to the width.
export function cells(fractions: readonly number[], width: number): number[] {
  const raw = fractions.map(f => f * width)
  const out = raw.map(Math.floor)
  let left = width - out.reduce((a, b) => a + b, 0)
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0])
  for (const [, i] of order) {
    if (left <= 0) break
    out[i] = (out[i] ?? 0) + 1
    left -= 1
  }
  return out
}

export const BUCKET_COLOR: Record<string, string> = {
  model: 'magenta',
  you: 'yellow',
  idle: 'gray',
  shell: 'green',
  git: 'yellow',
  agents: 'cyan',
  web: 'blue',
  edit: 'red',
  read: 'white',
  search: 'white',
  mcp: 'blue',
  browser: 'blue',
  computer: 'blue',
  skills: 'yellow',
  other: 'gray',
}

export function bucketName(k: string): string {
  const t = cfg.t
  return t.ins.bucket[k] ?? (t.cat as Record<string, string>)[k] ?? k
}

// One thing worth looking at: `score` orders the list, `tag` is its chip, `prompt` drafts a question about it.
// `isGlobal`: about the machine, account or config, so the same in every session.
export type Insight = { key: string; score: number; tag: string; color: string; text: string; prompt?: string; isGlobal?: boolean }

export type FocusInput = {
  testReview?: TestReview
  ins: Insights
  doing: readonly Active[]
  agents: readonly Card[]
  percent?: number
  window: number
  // The main context's size now, when known.
  tokens?: number
  // The session's cost so far, where the harness reports one.
  usd?: number
  now: number
  // What past sessions say (learn.ts); a context plan from it replaces the plain context warning.
  learned?: readonly Insight[]
  // The branch against its base, and the files this session edited (absolute paths).
  base?: BaseDrift
  edited?: readonly string[]
  leaks?: readonly Leak[]
}

type CacheSeen = Pick<Insights, 'cacheAt' | 'cacheTtl'>

// What a main-loop request sent at `at` says about the prompt cache: a write names the lifetime (the shorter when it wrote both), a read renews the one before.
export function cacheSeen(v: CacheSeen, u: { cache_read_input_tokens: number; cache_creation_input_tokens: number; ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number }, at: number): CacheSeen {
  if (u.cache_read_input_tokens + u.cache_creation_input_tokens === 0) return { cacheAt: v.cacheAt, cacheTtl: v.cacheTtl }
  return { cacheAt: at, cacheTtl: u.ephemeral_5m_input_tokens ? '5m' : u.ephemeral_1h_input_tokens ? '1h' : v.cacheTtl }
}

// Milliseconds until the prompt cache lapses, 0 once it has; undefined while no request has reported a lifetime.
export function cacheLeftMs(v: CacheSeen, now: number): number | undefined {
  return v.cacheAt === undefined || v.cacheTtl === undefined ? undefined : Math.max(0, v.cacheAt + TTL_MS[v.cacheTtl] - now)
}

export function cacheState(v: CacheSeen, now: number): 'warm' | 'expiring' | 'cold' | undefined {
  const left = cacheLeftMs(v, now)
  if (left === undefined || v.cacheTtl === undefined) return undefined
  return left === 0 ? 'cold' : left <= TTL_MS[v.cacheTtl] * EXPIRING_SHARE ? 'expiring' : 'warm'
}

// What the next prompt pays for a context of `size` tokens: read from a warm cache, or written again once it lapsed; undefined without a known price.
export function cacheCost(v: Pick<Insights, 'rewriteRate' | 'readRate'>, size: number): { read: number; write: number } | undefined {
  return v.rewriteRate === undefined || v.readRate === undefined || size * v.rewriteRate < 0.01 ? undefined : { read: size * v.readRate, write: size * v.rewriteRate }
}

// The typical cache read of the last turns and of the turns before, when it climbed; a median, so one long turn says nothing.
export function readRise(reads: readonly number[]): { recent: number; before: number } | undefined {
  if (reads.length < READ_RECENT * 2) return undefined
  const recent = median(reads.slice(-READ_RECENT)) ?? 0
  const before = median(reads.slice(0, -READ_RECENT)) ?? 0
  return before > 0 && recent >= READ_MIN_TOKENS && recent >= READ_RISE * before ? { recent, before } : undefined
}

// The context as a percentage of the auto-compact threshold; undefined when auto-compaction is off or the threshold is not known.
export function compactPct(tokens: number | undefined, compactAt: number | undefined): number | undefined {
  return tokens === undefined || !compactAt ? undefined : Math.round((tokens / compactAt) * 100)
}

// Raised again at each further multiple, so one dismissed at $10 is back at $20.
export function spendAlert(usd: number | undefined): { multiple: number; text: string } | undefined {
  if (cfg.costAlert <= 0 || usd === undefined || !Number.isFinite(usd) || usd < cfg.costAlert) return undefined
  return { multiple: Math.floor(usd / cfg.costAlert), text: cfg.t.ins.spend(`$${usd.toFixed(2)}`, `$${cfg.costAlert.toFixed(2)}`) }
}

// Everything worth a look, most important first. Pure: the pane draws it, the tests read it.
export function focusList({ ins, doing, agents, percent, window, tokens, usd, now, learned = [], base, edited = [], testReview, leaks = [] }: FocusInput): Insight[] {
  const t = cfg.t.ins
  const out: Insight[] = [...learned]

  // A secret in a settings file git would commit is urgent; in an ignored file it still sits on disk in plain text.
  for (const l of leaks) {
    out.push({ key: `secret:${l.file}:${l.count}`, score: l.isIgnored ? 60 : 90, tag: t.tag.secret, color: l.isIgnored ? 'yellow' : 'red', text: t.secretText(l.count, l.file, l.isIgnored), prompt: t.promptSecret(l.file, fenced(l.sample), l.isIgnored) })
  }

  // A green run after the tests themselves changed: some updates are right, so a person looks; it sends nothing back.
  if (testReview && needsReview(testReview)) {
    const what = reviewText(cfg.t, testReview)
    out.push({ key: `testReview:${what}`, score: 72, tag: t.tag.tests, color: 'yellow', text: t.testReview(what), prompt: t.promptTestReview(fenced([what, reviewLines(testReview)].filter(Boolean).join('\n'))) })
  }

  // A call running far past what it usually takes.
  for (const a of doing) {
    // A background shell is meant to run long.
    if (a.isAsking || a.taskId !== undefined) continue
    const ran = now - a.startedAt
    const usual = median(ins.durations[a.tool] ?? [])
    if (ran >= LONG_CALL_MS && (usual === undefined || ran >= LONG_FACTOR * usual)) {
      out.push({
        key: `slow:${a.id}`,
        score: 90,
        tag: t.tag.slow,
        color: 'yellow',
        text: t.slow(a.tool, callText(a), dur(ran), usual === undefined ? undefined : dur(usual)),
        prompt: t.promptSlow(a.tool, a.what, dur(ran)),
      })
    }
  }

  // A subagent with no tool call or request for a while.
  for (const a of agents) {
    if (a.status !== 'running') continue
    const quiet = now - (a.lastAt ?? a.startedAt)
    if (quiet >= SILENT_AGENT_MS) {
      out.push({ key: `silent:${a.id}:${a.lastAt ?? 0}`, score: 75, tag: t.tag.silent, color: 'yellow', text: t.silent(a.type, dur(quiet), a.tools) })
    }
  }

  // The same call failing again and again.
  const loop = topCounts(ins.fails, 1, 1)[0]
  if (loop && loop[1] >= LOOP_FAILS) {
    out.push({ key: `loop:${loop[0]}:${loop[1]}`, score: 80, tag: t.tag.loop, color: 'red', text: t.loop(loop[1], loop[0]), prompt: t.promptLoop(loop[1], loop[0]) })
  }
  // One error behind different calls: a cause to fix once. The loop above already names it when it is one call.
  const same = topCounts(ins.errs, 1, 1)[0]
  if (same && same[1] >= LOOP_FAILS && !(loop && loop[1] >= LOOP_FAILS)) {
    out.push({ key: `sameErr:${same[0]}:${same[1]}`, score: 78, tag: t.tag.loop, color: 'red', text: t.sameErr(same[1], same[0]), prompt: t.promptSameErr(same[1], same[0]) })
  }

  const biggest = [...ins.big].sort((a, b) => b.tokens - a.tokens)[0]
  // Against the auto-compact threshold where it is known; else against the window, which says less about when compaction comes.
  const toCompact = compactPct(tokens ?? ins.ctx.at(-1), ins.compactAt)
  const warnPct = toCompact !== undefined ? (toCompact >= COMPACT_NEAR ? toCompact : undefined) : percent !== undefined && isHigh(percent) ? percent : undefined
  if (warnPct !== undefined && !learned.some(x => x.key.startsWith('ctxplan:'))) {
    const isSoon = toCompact === undefined || toCompact >= COMPACT_SOON
    const top = biggest ? `${biggest.tool} ${callText(biggest)} ≈${kilo(biggest.tokens)}` : undefined
    out.push({
      key: `context:${Math.floor(warnPct / 5)}`,
      score: isSoon ? 85 : 60,
      tag: t.tag.context,
      color: isSoon ? 'red' : 'yellow',
      text: toCompact === undefined ? t.contextHigh(warnPct, top) : t.compactNear(toCompact, isSoon, top),
      prompt: t.promptContext(percent ?? warnPct),
    })
  }

  const last = ins.last
  if (last && last.ctxStart !== undefined && last.ctxEnd !== undefined && last.ctxEnd - last.ctxStart >= CONTEXT_JUMP) {
    out.push({ key: `jump:${last.startedAt}`, score: 50, tag: t.tag.context, color: 'yellow', text: t.contextJump(kilo(last.ctxEnd - last.ctxStart)) })
  }

  for (const b of ins.big) {
    if (b.tokens >= BIG_RESULT_TOKENS && now - b.at < BIG_RECENT_MS) {
      out.push({ key: `big:${b.at}`, score: 55, tag: t.tag.big, color: 'yellow', text: t.big(b.tool, callText(b), kilo(b.tokens)) })
    }
  }

  const reread = topCounts(ins.reads, 1, 1)[0]
  if (reread && reread[1] >= REREADS) {
    out.push({ key: `reread:${reread[0]}:${reread[1]}`, score: 45, tag: t.tag.reread, color: 'yellow', text: t.rereadText(shortPath(reread[0]), reread[1]), prompt: t.promptReread(reread[0], reread[1]) })
  }

  const churn = topCounts(ins.edits, 1, 1)[0]
  if (churn && churn[1] >= CHURN_EDITS) {
    out.push({ key: `churn:${churn[0]}:${churn[1]}`, score: 40, tag: t.tag.churn, color: 'yellow', text: t.churn(shortPath(churn[0]), churn[1]), prompt: t.promptChurn(churn[0], churn[1]) })
  }

  // A maintained source file past the size guide that grew this session, or a new one.
  const kb = (n: number) => decimal(n / 1000)
  const tokensK = Math.round(sizeCfg.limit / 4000)
  for (const [path, s] of Object.entries(ins.sizes)) {
    if (!isOversized(s)) continue
    out.push({
      key: `size:${path}:${s.now}`,
      score: 42,
      tag: t.tag.size,
      color: 'yellow',
      text: t.size(shortPath(path), kb(s.now), kb(sizeCfg.limit), tokensK),
      prompt: t.promptSize(path, kb(s.now), sizeCfg.limit, tokensK),
    })
  }

  if (last?.isNewTask) {
    out.push({ key: `fresh:${last.startedAt}`, score: 34, tag: t.tag.fresh, color: 'blue', text: t.fresh(kilo(last.ctxStart ?? 0)) })
  }

  for (const [path, c] of Object.entries(ins.clashes ?? {})) {
    if (now - c.at >= CLASH_MS) continue
    const time = clockTime(c.at)
    out.push({ key: `clash:${path}:${c.id}`, score: 72, tag: t.tag.clash, color: 'red', text: t.clash(shortPath(path), time), prompt: t.promptClash(path, c.id, time) })
  }

  // The base branch moved; where it changed files edited here, a rebase will meet them.
  if (base && base.behind > 0) {
    const both = overlap(base.files, edited)
    out.push(
      both.length > 0
        ? { key: `base:${base.behind}:${both.length}`, score: 70, tag: t.tag.base, color: 'red', text: t.baseOverlap(base.base, base.behind, both.map(shortPath).join(', ')), prompt: t.promptBase(base.base, base.behind, both.join(', ')) }
        : { key: `base:${base.behind}`, score: 30, tag: t.tag.base, color: 'blue', text: t.baseBehind(base.base, base.behind) },
    )
  }

  const redo = ins.corrections ?? 0
  if (redo >= CORRECTIONS) {
    out.push({ key: `redo:${ins.turns}:${redo}`, score: 60, tag: t.tag.redo, color: 'yellow', text: t.redo(redo), prompt: t.promptRedo(redo) })
  }

  // A custom subagent on a large model that only read: a small model does that for less. One item per agent type.
  const readers = agents.filter(a => a.status === 'done' && !BUILT_IN.has(a.type) && /opus|fable/i.test(a.model) && a.tools >= READ_ONLY_CALLS && a.others === 0)
  for (const a of new Map(readers.map(a => [a.type, a])).values()) {
    out.push({ key: `model:${a.type}`, score: 20, tag: t.tag.model, color: 'blue', text: t.model(a.type, modelName(a.model)) })
  }

  if (last?.docs?.length) {
    out.push({ key: `docs:${last.startedAt}`, score: 32, tag: t.tag.docs, color: 'blue', text: t.docs(last.docs.map(shortPath).join(', ')), prompt: t.promptDocs(last.docs.join(', ')) })
  }

  if (last) {
    const you = last.buckets.you ?? 0
    if (you >= WAIT_MIN_MS && last.wallMs > 0 && you / last.wallMs >= WAIT_SHARE) {
      const asked = Object.entries(ins.asked).sort((a, b) => b[1] - a[1]).slice(0, 3)
      const list = asked.map(([k, n]) => `${k} (${n}×)`).join(', ')
      out.push({ key: `wait:${last.startedAt}`, score: 58, tag: t.tag.wait, color: 'yellow', text: t.wait(dur(you), dur(last.wallMs), asked[0]?.[0]), prompt: list ? t.promptWait(list) : undefined })
    }
    // A tool category that ate most of the turn.
    const sink = shares(last.buckets).find(([k]) => k !== 'model' && k !== 'you' && k !== 'idle')
    if (sink && sink[2] >= SINK_SHARE && sink[1] >= SINK_MIN_MS) {
      out.push({ key: `sink:${last.startedAt}`, score: 30, tag: t.tag.sink, color: 'blue', text: t.sink(bucketName(sink[0]), Math.round(sink[2] * 100), dur(sink[1])) })
    }
  }

  // Over this turn's requests, from the second on: the first request after a resume or compaction rewrites the cache by design.
  const steps = (ins.turn ?? ins.last)?.steps ?? 0
  if (ins.cacheTotal >= CACHE_MIN_TOKENS && steps >= 2 && ins.cacheRead / ins.cacheTotal < LOW_CACHE) {
    out.push({ key: `cache:${ins.turns}`, score: 40, tag: t.tag.cache, color: 'yellow', text: t.cache(Math.round((ins.cacheRead / ins.cacheTotal) * 100)) })
  }

  if (ins.turnSwitches >= SWITCHES) {
    out.push({ key: `switches:${ins.turns}`, score: 35, tag: t.tag.switches, color: 'blue', text: t.switches(ins.turnSwitches, Object.keys(ins.turnAreas).length) })
  }

  if (ins.mcpTokens && window > 0 && ins.mcpTokens / window >= MCP_SHARE) {
    out.push({ key: 'mcp', score: 25, isGlobal: true, tag: t.tag.mcp, color: 'blue', text: t.mcp(kilo(ins.mcpTokens), Math.round((ins.mcpTokens / window) * 100)) })
  }

  // Raised again at each further multiple, so one dismissed at $10 is back at $20.
  const spend = spendAlert(usd)
  if (spend) out.push({ key: `spend:${spend.multiple}`, score: 60, tag: t.tag.cost, color: 'yellow', text: spend.text })

  // A plan window filling faster than it resets.
  for (const [kind, list] of Object.entries(ins.limits)) {
    const last = list.at(-1)
    const base = last && list.find(r => last.at - r.at <= PACE_MAX_MS)
    if (!last?.resetsAt || !base || last.pct >= 100 || last.at - base.at < PACE_MIN_MS || now - last.at > PACE_MAX_MS) continue
    const perMs = (last.pct - base.pct) / (last.at - base.at)
    const fullMs = perMs > 0 ? (100 - last.pct) / perMs : Infinity
    if (fullMs >= last.resetsAt - now) continue
    const win = limitName(kind)
    out.push({
      key: `pace:${kind}:${last.resetsAt}`,
      isGlobal: true,
      score: 55,
      tag: t.tag.pace,
      color: 'yellow',
      text: t.pace(win, Math.round(last.pct), Math.round(last.pct - base.pct), Math.round((last.at - base.at) / 60_000), dur(fullMs), dur(last.resetsAt - now)),
      prompt: t.promptPace(win, dur(fullMs)),
    })
  }

  // A large session idle past the prompt cache's life: the next prompt writes it all again.
  const size = tokens ?? ins.ctx.at(-1) ?? ins.lastTokens ?? 0
  if (!ins.turn && cacheLeftMs(ins, now) === 0 && size >= COLD_MIN_TOKENS) {
    const usd = ins.rewriteRate === undefined ? undefined : (size * ins.rewriteRate).toFixed(2)
    out.push({ key: `cold:${ins.cacheAt}`, score: 50, tag: t.tag.cold, color: 'yellow', text: t.cold(dur(now - (ins.lastActive ?? ins.cacheAt ?? now)), kilo(size), usd) })
  }

  // Each turn reads a nearly full window again, whatever the hit rate says. Raised again at each further million.
  const rise = readRise(ins.turnReads ?? [])
  if (rise) {
    const usd = ins.readRate === undefined ? undefined : (rise.recent * ins.readRate).toFixed(2)
    out.push({ key: `reads:${Math.floor(rise.recent / READ_MIN_TOKENS)}`, score: 45, tag: t.tag.cost, color: 'yellow', text: t.reads(kilo(rise.recent), Math.round(rise.recent / rise.before), usd) })
  }

  // Limits may be used up faster in peak hours; only plans report a `seven_day` window.
  const peak = ins.limits.seven_day ? peakEnd(now) : undefined
  if (peak) out.push({ key: `peak:${new Date(now).toDateString()}`, score: 20, isGlobal: true, tag: t.tag.peak, color: 'blue', text: t.peak(clockTime(peak)) })

  // What is about this session comes first, so it keeps the visible rows.
  return out.sort((a, b) => Number(!!a.isGlobal) - Number(!!b.isGlobal) || b.score - a.score)
}

// Weekdays 05:00 to 11:00 Pacific time; the end of that stretch when `now` is inside it.
const PACIFIC = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
export function peakEnd(now: number): number | undefined {
  const part = (type: string) => PACIFIC.formatToParts(now).find(p => p.type === type)?.value ?? ''
  const minute = Number(part('hour')) * 60 + Number(part('minute'))
  if (part('weekday') === 'Sat' || part('weekday') === 'Sun' || minute < 5 * 60 || minute >= 11 * 60) return undefined
  return now - (now % 60_000) + (11 * 60 - minute) * 60_000
}

// What needs the person, in order, for the pane and the page alike, each with the key a dismissal holds by.
export type Urgent =
  | { kind: 'ask'; key: string; call: Active }
  | { kind: 'streak'; key: string; n: number }
  | { kind: 'check'; key: string; check: Check }
  | { kind: 'agent'; key: string; agent: Card }
  | { kind: 'waiting'; key: string; agent: Card }

export function needsYou(p: { doing: readonly Active[]; streak: number; checks: readonly Check[]; agents: readonly Card[]; turnAt?: number }): Urgent[] {
  const since = p.turnAt ?? 0
  return [
    ...p.doing.filter(a => a.isAsking).map(call => ({ kind: 'ask' as const, key: `ask:${call.id}`, call })),
    // Keyed by turn alone, so a dismissed streak stays away as it grows.
    ...(p.streak >= 3 ? [{ kind: 'streak' as const, key: `streak:${since}`, n: p.streak }] : []),
    ...p.checks.filter(c => c.result === 'failed').map(check => ({ kind: 'check' as const, key: `check:${check.kind}:${check.at}`, check })),
    // A subagent's failure needs the person until the main session's next turn, which has read its answer.
    ...p.agents.filter(a => (a.tests === 'FAIL' || a.status === 'error') && (a.endedAt ?? 0) >= since).map(agent => ({ kind: 'agent' as const, key: `agent:${agent.id}:${agent.endedAt ?? 0}`, agent })),
    ...p.agents.filter(a => a.status === 'waiting').map(agent => ({ kind: 'waiting' as const, key: `ask:agent:${agent.id}`, agent })),
  ]
}

