import type { TestBody } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { areaOf, cacheCost, cacheLeftMs, cacheSeen, cacheState, cells, dur, focusList, isCorrection, isNewTask, liveBuckets, peakEnd, readRise, sparkline, spendAlert } from '../hooks/insights'
import { applyOptions } from '../hooks/options'
import { EMPTY_INSIGHTS, shapeInsights } from '../hooks/state'
import { entries, withOptions } from './options-helper'

type On = Parameters<TestBody>[1]

const PANE = {
  plugin: 'agentmon-live',
  component: 'Pane',
  requestId: 'agentmon-live',
  surface: 'terminal',
  props: {
    title: 'AgentMon Live',
    isFocused: false,
    bodyColumns: 120,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 80 },
    view: {},
  },
} as const

function engine(on: On, percent = 1, breakdown?: object) {
  on('command.register', () => ({ value: { command: 'agentmon' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000, tokens: percent * 10000, percent, breakdown }, rateLimits: [] } }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
}

const USAGE = (input: number, cached: number) => ({ input_tokens: input, output_tokens: 200, cache_read_input_tokens: cached, cache_creation_input_tokens: 0, model: 'claude-opus-5-5' })

// Drains a step's stream, as the engine does while the response arrives.
async function drain(stream: AsyncGenerator<unknown, unknown>) {
  for await (const _ of stream) void _
}

test('helpers: durations, areas, sparkline, cells', async () => {
  expect(dur(850)).toBe('0.8s')
  expect(dur(12_400)).toBe('12s')
  expect(dur(252_000)).toBe('4m12s')
  expect(dur(3_840_000)).toBe('1h04m')
  expect(areaOf('/repo/hooks/state.ts', '/repo')).toBe('hooks')
  expect(areaOf('/repo/src/api/x/y.ts', '/repo')).toBe('src/api')
  expect(areaOf('/repo/README.md', '/repo')).toBe('.')
  expect(areaOf('D:\\dev\\repo\\tests\\a.ts', 'D:\\dev\\repo')).toBe('tests')
  expect(areaOf('/etc/nginx/nginx.conf', '/repo')).toBe('etc/nginx')
  expect(sparkline([0, 50, 100], 10)).toBe('▁▄█')
  expect(cells([0.5, 0.3, 0.2], 7).reduce((a, b) => a + b, 0)).toBe(7)
  expect(liveBuckets({ startedAt: 0, wallMs: 0, buckets: { model: 100 }, steps: 1, mode: 'model', since: 100 }, 400)).toEqual({ model: 400 })
  expect(shapeInsights({ turns: 2 } as never).tokens.mainIn).toBe(0)
})

test('focus ranks a hanging call over a re-read file', async () => {
  const list = focusList({
    ins: { ...EMPTY_INSIGHTS, durations: { Bash: [2000, 3000, 2500] }, reads: { '/r/a.ts': 4 } },
    doing: [{ id: 'c1', who: 'main session', tool: 'Bash', what: 'npm run build', startedAt: 0 }],
    agents: [],
    window: 1000000,
    now: 120_000,
  })
  expect(list.map(x => x.tag)).toEqual(['slow', 're-read'])
  expect(list[0]?.text).toBe('Bash npm run build running 2m00s · usually 2.5s')
  expect(list[0]?.prompt).toMatch(/stuck/)
})

test('focus says when cache reads per turn climbed, by the median of the last three turns', () => {
  const M = 1_000_000
  expect(readRise([M, M, 3 * M, 3 * M, 3 * M])).toBeUndefined()
  expect(readRise([M, M, M, M, M, M])).toBeUndefined()
  // One long turn is no trend.
  expect(readRise([M, M, M, M, 9 * M, M])).toBeUndefined()
  // Doubled, but small.
  expect(readRise([1000, 1000, 1000, 4000, 4000, 4000])).toBeUndefined()
  expect(readRise([M, M, M, 3 * M, 2 * M, 4 * M])).toEqual({ recent: 3 * M, before: M })

  const at = { doing: [], agents: [], window: 1000000, now: 0 }
  const turnReads = [M, M, M, 3 * M, 2 * M, 4 * M]
  const [first] = focusList({ ...at, ins: { ...EMPTY_INSIGHTS, turnReads, readRate: 0.5 / M } })
  expect([first?.tag, first?.key]).toEqual(['cost', 'reads:3'])
  expect(first?.text).toMatch(/^the last turns each read ≈\S+ tokens from the cache \(≈\$1\.50\) · 3× this session's earlier turns/)
  expect(focusList({ ...at, ins: { ...EMPTY_INSIGHTS, turnReads } })[0]?.text).not.toMatch(/\$/)
  expect(focusList({ ...at, ins: EMPTY_INSIGHTS })).toEqual([])
})

test('with costAlert set, focus says when the session cost is past it, and again at each further multiple', async () => {
  const at = { ins: EMPTY_INSIGHTS, doing: [], agents: [], window: 1000000, now: 0 }
  applyOptions({ costAlert: '10' }, undefined)
  expect(spendAlert(NaN)).toBe(undefined)
  expect(spendAlert(12.5)).toEqual({ multiple: 1, text: 'session cost $12.50 is past your $10.00 alert' })
  expect(focusList({ ...at, usd: 9.99 })).toEqual([])
  const [first] = focusList({ ...at, usd: 12.5 })
  expect([first?.tag, first?.text, first?.key]).toEqual(['cost', 'session cost $12.50 is past your $10.00 alert', 'spend:1'])
  expect(focusList({ ...at, usd: 20 })[0]?.key).toBe('spend:2')
  expect(focusList({ ...at })).toEqual([])
  for (const off of [{}, { costAlert: 'x' }, { costAlert: -5 }]) {
    applyOptions(off, undefined)
    expect(focusList({ ...at, usd: 500 })).toEqual([])
  }
})

test('focus puts a session finding above a machine-wide one, whatever the scores', async () => {
  const list = focusList({ ins: { ...EMPTY_INSIGHTS, mcpTokens: 300_000, reads: { '/r/a.ts': 4 } }, doing: [], agents: [], window: 1_000_000, now: 0, learned: [{ key: 'mem:x', score: 99, tag: 'memory', color: 'yellow', text: 'm', isGlobal: true }] })
  expect(list.map(x => [x.tag, x.isGlobal ?? false])).toEqual([['re-read', false], ['memory', true], ['mcp', true]])
})

test('focus stays quiet for a call within its usual time', async () => {
  const list = focusList({
    ins: { ...EMPTY_INSIGHTS, durations: { Bash: [100_000] } },
    doing: [{ id: 'c1', who: 'main session', tool: 'Bash', what: 'make', startedAt: 0 }],
    agents: [],
    window: 1000000,
    now: 120_000,
  })
  expect(list).toEqual([])
})

test('a turn is split into model, tool and approval time', async ($, on) => {

  withOptions(on, { layout: 'classic' })
  const clock = mock.clock(on)
  engine(on)
  let asking = false
  let drafted = ''
  on('prompt.fill', (_, e) => {
    drafted = e.text
    return { isFilled: true }
  })
  on('tool.check', () => ({ decision: asking ? 'ask' : 'allow' }))
  const seen = entries()
  on('tool.call', async (_, e) => {
    seen.enter()
    await clock.sleep(e.tool === 'Bash' ? 40_000 : 6000)
    return { result: {}, text: 'x'.repeat(e.tool === 'Read' ? 60_000 : 10) }
  })
  on('turn.step', async function* () {
    await clock.sleep(10_000)
    return { turnId: 'm1', index: 0, answer: '', toolUses: [], stopReason: 'end_turn' as const, usage: USAGE(1000, 39_000) }
  })

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'build it', turnId: 'm1' })
  const step = drain($.turn.step({ turnId: 'm1', index: 0, model: 'claude-opus-5-5', messageCount: 1 }))
  await clock.advance(10_000)
  await step
  const read = $.tool.call({ tool: 'Read', file_path: '/repo/hooks/big.json', tool_use_id: 'r1' })
  await seen.reached(1)
  await clock.advance(6000)
  await read
  const bash = $.tool.call({ tool: 'Bash', command: 'npm run build', tool_use_id: 'b1' })
  await seen.reached(2)
  await clock.settle()
  asking = true
  await $.tool.check({ tool: 'Bash', input: { command: 'npm run build' }, tool_use_id: 'b1' })
  asking = false
  await clock.advance(40_000)
  await bash
  await $.turn.complete({ answer: 'Built.', durationMs: 56_000, isAborted: false, turnId: 'm1', reason: 'answer' })
  await clock.settle()

  const ui = await $.ui.mount(PANE)
  // Always on top: the approvals ate most of the turn, and the big read is called out.
  expect(await ui.find({ type: 'Text', text: /^ WAITING  approvals held up 40s of the last 56s turn · most asked: Bash npm run build/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^ BIG  Read .*big\.json put ≈15\.0k tokens into context/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^last turn 56s/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /you 71%/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /model 18%/ })).toBeTruthy()
  // The approval wait does not count as Bash being slow; the read does make the slowest list.
  expect(await ui.find({ type: 'Text', text: /^\s+6\.0s Read/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^\s+40s Bash/ })).toBe(undefined)
  expect(await ui.find({ type: 'Text', text: /now 40\.0k · cache 98% this turn/ })).toBeTruthy()

  // Investigate drafts a question about allow rules.
  await ui.press({ key: 'investigate:0' })
  expect(drafted).toMatch(/allow rules/)
  // A slow call has its own investigate: why it was slow, not whether it hangs.
  await ui.press({ key: 'investigate:slow:0' })
  expect(drafted).toMatch(/^The call Read .*big\.json took 6\.0s\. Why was it that slow/)
  await ui.unmount()
})

test('the same failing call three times is a loop; a long call in flight is slow', async ($, on) => {
  const clock = mock.clock(on)
  engine(on)
  const seen = entries()
  on('tool.call', async (_, e) => {
    if (e.tool === 'Bash' && (e as { command?: string }).command === 'npm test') return { result: {}, text: 'FAIL', isError: true }
    seen.enter()
    await clock.sleep(100_000)
    return { result: {} }
  })

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'fix', turnId: 'm1' })
  for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Bash', command: 'npm test' })
  const hang = $.tool.call({ tool: 'Bash', command: 'npm run dev', tool_use_id: 'h1' })
  await seen.reached(1)
  await clock.advance(90_000)

  const ui = await $.ui.mount(PANE)
  const tags = (await ui.findAll({ type: 'Text', text: /^ [A-Z]+  / })).map(x => x.text.trim().split(/\s{2,}/)[0])
  expect(tags).toEqual(['ERROR', 'FAILED', 'SLOW', 'LOOP'])
  expect(await ui.find({ type: 'Text', text: /failed 3× in a row: Bash npm test/ })).toBeTruthy()
  // x puts the notes away first; what needs the person stays until a second x.
  await ui.press({ key: 'attention:dismiss' })
  const left = (await ui.findAll({ type: 'Text', text: /^ [A-Z]+  / })).map(x => x.text.trim().split(/\s{2,}/)[0])
  expect(left).toEqual(['ERROR', 'FAILED'])
  await ui.press({ key: 'attention:dismiss' })
  expect(await ui.find({ type: 'Text', text: /nothing needs you/ })).toBeTruthy()
  await clock.advance(11_000)
  await hang
  await ui.unmount()
})

test('focus moves between project areas are counted per turn', async ($, on) => {

  withOptions(on, { layout: 'classic' })
  const clock = mock.clock(on)
  engine(on)
  on('tool.call', () => ({ result: {}, text: 'ok' }))

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'refactor', turnId: 'm1' })
  for (const p of ['hooks/a.ts', 'tests/a.ts', 'hooks/b.ts', 'types/x.d.ts', 'hooks/a.ts']) await $.tool.call({ tool: 'Read', file_path: `/repo/${p}` })
  await clock.settle()

  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /^4 switches this turn · hooks 3 · (tests|types) 1/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /re-read hooks\/a\.ts 2×/ })).toBeTruthy()
  await ui.unmount()
})

test('docs read and code changed in one turn bring the docs hint; a refactor or a docs-only turn does not', async ($, on) => {
  const clock = mock.clock(on)
  engine(on)
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  const docsHint = async (prompt: string, edit?: string, doc = '/repo/README.md') => {
    await $.turn.start({ text: prompt, turnId: prompt })
    await $.tool.call({ tool: 'Read', file_path: doc })
    if (edit) await $.tool.call({ tool: 'Edit', file_path: edit, old_string: 'a', new_string: 'b' } as never)
    await clock.settle()
    await $.turn.complete({ answer: 'ok', durationMs: 1000, isAborted: false, turnId: prompt, reason: 'answer' })
    await clock.settle()
    const ui = await $.ui.mount(PANE)
    const found = await ui.find({ type: 'Text', text: /read docs \(.*\) and changed code/ })
    await ui.unmount()
    return Boolean(found)
  }
  expect(await docsHint('add a flag', '/repo/src/x.ts')).toBe(true)
  expect(await docsHint('refactor the parser', '/repo/src/x.ts')).toBe(false)
  expect(await docsHint('explain it')).toBe(false)
  for (const doc of ['/repo/requirements.txt', '/repo/CLAUDE.md', '/home/me/.claude/projects/x/memory/MEMORY.md', '/elsewhere/README.md']) {
    expect(await docsHint(`edit after ${doc}`, '/repo/src/x.ts', doc)).toBe(false)
  }
})

test('the docs hint drafts the docs-vs-code rule', async () => {
  const last = { startedAt: 1, wallMs: 1000, buckets: {}, steps: 1, docs: ['/r/README.md'] }
  const [hint] = focusList({ ins: { ...EMPTY_INSIGHTS, last }, doing: [], agents: [], window: 1000000, now: 2000 }).filter(x => x.tag === 'docs')
  expect(hint?.prompt).toBe('Where the documentation (/r/README.md) and the existing code disagree, follow the conventions in the existing code. In your reply, list each inconsistency you found between the documentation and the code.')
  expect(focusList({ ins: EMPTY_INSIGHTS, doing: [], agents: [], window: 1000000, now: 2000 }).some(x => x.tag === 'docs')).toBe(false)
})

test('a plan window filling faster than it resets is worth a look', async () => {
  const at = 3 * 3_600_000
  const reading = (min: number, pct: number) => ({ at: at - min * 60_000, pct, resetsAt: at + 2 * 3_600_000 })
  const pace = (limits: typeof EMPTY_INSIGHTS.limits) => focusList({ ins: { ...EMPTY_INSIGHTS, limits }, doing: [], agents: [], window: 1000000, now: at }).filter(x => x.tag === 'pace')
  const fast = pace({ five_hour: [reading(10, 44), reading(0, 62)] })
  expect(fast.map(x => x.text)).toEqual(['5h window 62% · +18 in 10 min · full in ~21m06s, resets in 2h00m'])
  expect(fast[0]?.prompt).toMatch(/no new subagents/)
  expect(pace({ five_hour: [reading(10, 44), reading(0, 46)] })).toEqual([])
  // Readings closer than five minutes say nothing yet.
  expect(pace({ five_hour: [reading(2, 44), reading(0, 62)] })).toEqual([])
})

test('plan readings build the pace; a new window starts a fresh list', async ($, on) => {
  const clock = mock.clock(on)
  engine(on)
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.settle()
  const measure = async (pct: number, resetsAt: string) => {
    await $.session.measure({ context: { window: 1000000 }, rateLimits: [{ kind: 'five_hour', percentUsed: pct, resetsAt }], changed: ['rateLimits'] })
    await clock.settle()
  }
  const paced = async () => {
    const ui = await $.ui.mount(PANE)
    const found = await ui.find({ type: 'Text', text: /5h window/ })
    await ui.unmount()
    return Boolean(found)
  }
  await measure(10, '2099-01-01T00:00:00Z')
  await clock.advance(10 * 60_000)
  // 10% to 62% in ten minutes would be a pace, but the reset moved: a new window, nothing to compare.
  await measure(62, '2099-01-02T00:00:00Z')
  expect(await paced()).toBe(false)
  await clock.advance(10 * 60_000)
  await measure(80, '2099-01-02T00:00:00Z')
  expect(await paced()).toBe(true)
})

test('a large session idle past the cache life warns before the next prompt', async () => {
  const now = 10 * 3_600_000
  const cold = (idleMin: number, tokens: number, more: Partial<typeof EMPTY_INSIGHTS> = { cacheTtl: '1h' }) =>
    focusList({ ins: { ...EMPTY_INSIGHTS, lastActive: now - idleMin * 60_000, cacheAt: now - idleMin * 60_000, ...more }, doing: [], agents: [], window: 1000000, tokens, now }).filter(x => x.tag === 'cold')
  expect(cold(70, 180_000).map(x => x.text)).toEqual(['prompt cache expired · idle 1h10m · the next prompt re-writes ≈180.0k tokens · /compact first'])
  expect(cold(40, 180_000)).toEqual([])
  expect(cold(70, 120_000)).toEqual([])
  // A five-minute cache is gone long before the hour, and a known price says what the re-write costs.
  expect(cold(6, 180_000, { cacheTtl: '5m', rewriteRate: 5 / 1e6 }).map(x => x.text)).toEqual(['prompt cache expired · idle 6m00s · the next prompt re-writes ≈180.0k tokens (≈$0.90) · /compact first'])
  expect(cold(4, 180_000, { cacheTtl: '5m' })).toEqual([])
  // No request reported a lifetime: unknown, not expired.
  expect(cold(70, 180_000, {})).toEqual([])
})

test('a request tells the cache lifetime: a write names it, a read renews it, neither leaves it', () => {
  const u = (read: number, m5?: number, h1?: number) => ({ cache_read_input_tokens: read, cache_creation_input_tokens: (m5 ?? 0) + (h1 ?? 0), ephemeral_5m_input_tokens: m5, ephemeral_1h_input_tokens: h1 })
  expect(cacheSeen({}, u(0), 10)).toEqual({ cacheAt: undefined, cacheTtl: undefined })
  expect(cacheSeen({}, u(500), 10)).toEqual({ cacheAt: 10, cacheTtl: undefined })
  const hour = cacheSeen({}, u(0, 0, 900), 10)
  expect(hour).toEqual({ cacheAt: 10, cacheTtl: '1h' })
  expect(cacheSeen(hour, u(900), 50)).toEqual({ cacheAt: 50, cacheTtl: '1h' })
  // It wrote both: the shorter one decides.
  expect(cacheSeen(hour, u(0, 100, 900), 60)).toEqual({ cacheAt: 60, cacheTtl: '5m' })
  expect(cacheSeen(hour, u(0), 70)).toEqual(hour)

  expect(cacheLeftMs({}, 0)).toBeUndefined()
  // The next prompt's price for the context, read or written again; none without both rates or under a cent.
  expect(cacheCost({ rewriteRate: 0.5, readRate: 0.25 }, 4)).toEqual({ read: 1, write: 2 })
  expect(cacheCost({ rewriteRate: 0.5 }, 4)).toBeUndefined()
  expect(cacheCost({ rewriteRate: 0.5, readRate: 0.25 }, 0)).toBeUndefined()
  expect(cacheLeftMs({ cacheAt: 0, cacheTtl: '5m' }, 240_000)).toBe(60_000)
  expect(cacheLeftMs({ cacheAt: 0, cacheTtl: '1h' }, 4_000_000)).toBe(0)
  expect(cacheState({ cacheAt: 0 }, 0)).toBeUndefined()
  expect(cacheState({ cacheAt: 0, cacheTtl: '1h' }, 60_000)).toBe('warm')
  expect(cacheState({ cacheAt: 0, cacheTtl: '1h' }, 50 * 60_000)).toBe('expiring')
  expect(cacheState({ cacheAt: 0, cacheTtl: '5m' }, 300_000)).toBe('cold')
})

test('the context warning counts against the auto-compact threshold where one is known', () => {
  const warn = (tokens: number, compactAt?: number, percent?: number) =>
    focusList({ ins: { ...EMPTY_INSIGHTS, compactAt }, doing: [], agents: [], window: 1_000_000, tokens, percent, now: 0 }).filter(x => x.tag === 'context').map(x => [x.color, x.text])
  expect(warn(140_000, 200_000, 14)).toEqual([])
  expect(warn(150_000, 200_000, 15)).toEqual([['yellow', 'context 75% of the auto-compact threshold · approaching compaction']])
  expect(warn(180_000, 200_000, 18)).toEqual([['red', 'context 90% of the auto-compact threshold · compaction is likely soon']])
  // Auto-compaction off or its threshold unknown: the window is all there is to measure against.
  expect(warn(850_000, undefined, 85)).toEqual([['red', 'context 85% of the window']])
  expect(warn(700_000, undefined, 70)).toEqual([])
})

test('the pane names the cache lifetime a request reported, and what a compaction freed', async ($, on) => {
  withOptions(on, { layout: 'classic' })
  const clock = mock.clock(on)
  engine(on, 30, { categories: [], mcpTools: [], memoryFiles: [], isAutoCompactEnabled: true, autoCompactThreshold: 500_000 })
  let last: { cachePct?: number; isCold?: boolean } | undefined
  on('state.set', (_, e, next) => {
    const set = e as { key?: string; value?: { last?: typeof last } }
    if (set.key === 'insights') last = set.value?.last
    return next(e)
  })
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'summary', toolUses: [] }] }))
  on('turn.step', async function* () {
    return { turnId: 'm1', index: 0, answer: '', toolUses: [], stopReason: 'end_turn' as const, usage: { ...USAGE(1000, 39_000), cache_creation_input_tokens: 10_000, ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 10_000 } }
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'long', toolUses: [] }] })
  await $.turn.start({ text: 'go', turnId: 'm1' })
  await drain($.turn.step({ turnId: 'm1', index: 0, model: 'claude-opus-5-5', messageCount: 1 }))
  // The request's numbers are booked off the stream's path, before the turn ends.
  await clock.settle()
  await $.turn.complete({ answer: 'ok', durationMs: 1000, isAborted: false, turnId: 'm1', reason: 'answer' })
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /1h · until \d\d:\d\d/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /hit 78% this session/ })).toBeTruthy()
  // 300k tokens on Opus 5.5: read at $0.20 per million, written again for an hour at $8.
  expect(await ui.find({ type: 'Text', text: /next prompt ≈\$0\.06 · ≈\$2\.40 once expired/ })).toBeTruthy()
  // The threshold at half the window is marked at half the bar.
  expect(await ui.find({ type: 'Text', text: /^▕█{7}▎ {4}╎ {11}▏$/ })).toBeTruthy()
  // 300k before the compaction, 50k at the first request after it.
  expect(await ui.find({ type: 'Text', text: /1× compacted −250\.0k/ })).toBeTruthy()
  await ui.unmount()
  // The finished turn keeps its cache share.
  expect([last?.cachePct, last?.isCold]).toEqual([78, undefined])
})

test('a turn begun after the cache expired is marked as a cold start', async ($, on) => {
  withOptions(on, { web: 'off' })
  const clock = mock.clock(on)
  engine(on, 30)
  let last: { cachePct?: number; isCold?: boolean } | undefined
  on('state.set', (_, e, next) => {
    const set = e as { key?: string; value?: { last?: typeof last } }
    if (set.key === 'insights') last = set.value?.last
    return next(e)
  })
  on('turn.step', async function* () {
    return { turnId: 'm1', index: 0, answer: '', toolUses: [], stopReason: 'end_turn' as const, usage: { ...USAGE(1000, 39_000), cache_creation_input_tokens: 10_000, ephemeral_5m_input_tokens: 10_000 } }
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  for (const [turnId, wait] of [['m1', 0], ['m2', 60_000], ['m3', 301_000]] as const) {
    await clock.advance(wait)
    await $.turn.start({ text: 'go', turnId })
    if (turnId === 'm1') await drain($.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', messageCount: 1 }))
    await clock.settle()
    await $.turn.complete({ answer: 'ok', durationMs: 1000, isAborted: false, turnId, reason: 'answer' })
    await clock.settle()
    // Only the turn begun past the five minutes is cold.
    expect(last?.isCold).toBe(turnId === 'm3' ? true : undefined)
  }
})

test('with cacheAlert on, a large idle session warns once before its cache expires, by toast and webhook', async ($, on) => {
  withOptions(on, { cacheAlert: true, notifyUrl: 'https://ntfy.sh/mine', web: 'off' })
  const clock = mock.clock(on)
  engine(on, 20)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  const sent: string[] = []
  on('http.fetch', (_, e) => {
    if (e.url === 'https://ntfy.sh/mine') sent.push(String(e.init?.body))
    return { value: { status: 200, ok: true, headers: {}, text: '' } }
  })
  on('turn.step', async function* () {
    return { turnId: 'm1', index: 0, answer: '', toolUses: [], stopReason: 'end_turn' as const, usage: { ...USAGE(1000, 189_000), cache_creation_input_tokens: 10_000, ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 10_000 } }
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 'm1' })
  await drain($.turn.step({ turnId: 'm1', index: 0, model: 'claude-opus-5-5', messageCount: 1 }))
  await clock.settle()
  await $.turn.complete({ answer: 'ok', durationMs: 1000, isAborted: false, turnId: 'm1', reason: 'answer' })
  await clock.settle()
  sent.length = 0
  await clock.advance(47 * 60_000)
  expect(toasts).toEqual([])
  // The last fifth of the hour: twelve minutes left, 200k tokens at $8 per million to write again.
  await clock.advance(60_000)
  expect(toasts).toEqual(['prompt cache expires in 12m00s · after that the next prompt re-writes ≈200.0k tokens (≈$1.60) · send a prompt or /compact now'])
  expect(sent.length).toBe(1)
  await clock.advance(20 * 60_000)
  expect(toasts.length).toBe(1)
})

test('peak hours are weekdays 05:00 to 11:00 Pacific, and show only with plan windows', async () => {
  expect(peakEnd(Date.parse('2026-10-27T15:00:00Z'))).toBe(Date.parse('2026-10-27T18:00:00Z'))
  expect(peakEnd(Date.parse('2026-11-03T13:30:00Z'))).toBe(Date.parse('2026-11-03T19:00:00Z'))
  expect(peakEnd(Date.parse('2026-10-27T19:00:00Z'))).toBeUndefined()
  expect(peakEnd(Date.parse('2026-10-31T15:00:00Z'))).toBeUndefined()
  const now = Date.parse('2026-10-27T15:00:00Z')
  const peak = (limits: typeof EMPTY_INSIGHTS.limits) => focusList({ ins: { ...EMPTY_INSIGHTS, limits }, doing: [], agents: [], window: 1000000, now }).filter(x => x.tag === 'peak')
  expect(peak({})).toEqual([])
  expect(peak({ seven_day: [{ at: now, pct: 30 }] }).map(x => x.text)).toEqual([expect.stringMatching(/^peak hours until .+ · limits may be used up faster during this time$/)])
})

test('the german pane names the insights', async ($, on) => {

  withOptions(on, { language: 'de' })
  const clock = mock.clock(on)
  engine(on, 85)
  on('tool.call', () => ({ result: {} }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /^ KONTEXT  Kontext 85% des Fensters/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /FOKUS/ })).toBeTruthy()
  await ui.unmount()
})

test('the pane sets machine-wide findings apart under their own label', async ($, on) => {
  const clock = mock.clock(on)
  engine(on, 85, { categories: [], mcpTools: [{ name: 'x', tokens: 300_000, isLoaded: true }], memoryFiles: [] })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  // The breakdown is read when a turn ends.
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' })
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  const texts = (await ui.findAll({ type: 'Text' })).map(x => x.text ?? '')
  const at = (re: RegExp) => texts.findIndex(x => re.test(x))
  expect(at(/^ CONTEXT /)).toBeGreaterThan(-1)
  expect(at(/^Environment$/)).toBeGreaterThan(at(/^ CONTEXT /))
  expect(at(/^ MCP /)).toBeGreaterThan(at(/^Environment$/))
  await ui.unmount()
})

test('focus and insights draw on desktop too', async ($, on) => {

  withOptions(on, { layout: 'classic' })
  const clock = mock.clock(on)
  engine(on, 90)
  const seen = entries()
  on('tool.call', async () => {
    seen.enter()
    await clock.sleep(7000)
    return { result: {}, text: 'ok' }
  })
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 'm1' })
  // Grep is not in this build's typed tool list; the engine still raises it.
  const call = $.tool.call({ tool: 'Grep', pattern: 'x', path: '/repo/src/api' } as never)
  await seen.reached(1)
  await clock.advance(7000)
  await call
  await $.turn.complete({ answer: 'ok', durationMs: 7000, isAborted: false, turnId: 'm1', reason: 'answer' })
  await clock.settle()
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /context 90% of the window/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /^\s+7\.0s Grep/ })).toBeTruthy()
    await ui.unmount()
  }
})

test('an unrelated task in a large session, corrections in a row and a read-only subagent on a large model each bring a hint', async () => {
  expect(isNewTask(['web'], ['hooks', 'tests'], 200_000)).toBe(true)
  expect(isNewTask(['web', 'hooks'], ['hooks'], 200_000)).toBe(false)
  expect(isNewTask(['web'], ['hooks'], 50_000)).toBe(false)
  expect(isNewTask(['web'], [], 200_000)).toBe(false)

  expect(isCorrection('still failing with the same error')).toBe(true)
  expect(isCorrection("that didn't work")).toBe(true)
  expect(isCorrection('funktioniert immer noch nicht')).toBe(true)
  expect(isCorrection('add a calendar widget')).toBe(false)

  const card = { id: 'a1', type: 'scanner', model: 'claude-opus-5-5', effort: 'medium', task: 'find imports', status: 'done' as const, files: 4, tools: 5, others: 0, input: 0, output: 0, startedAt: 0 }
  const list = focusList({
    ins: { ...EMPTY_INSIGHTS, turns: 4, corrections: 2, last: { startedAt: 1, wallMs: 1000, buckets: {}, steps: 1, ctxStart: 210_000, isNewTask: true } },
    doing: [],
    agents: [card, { ...card, id: 'a2' }, { ...card, id: 'a3', type: 'Explore' }, { ...card, id: 'a4', type: 'editor', others: 2 }, { ...card, id: 'a5', type: 'cheap', model: 'claude-haiku-5-5' }],
    window: 1000000,
    now: 2000,
  })
  const tags = (tag: string) => list.filter(x => x.tag === tag)
  expect(tags('new task').map(x => x.text)).toEqual(['the last turn worked where this 210.0k session had not been · /clear before the next unrelated task (/clear <name> to come back)'])
  expect(tags('redo')[0]?.text).toBe('2 corrections in a row · a third rarely lands: /clear and one new prompt with what you learned')
  expect(tags('redo')[0]?.prompt).toContain('start fresh with /clear')
  expect(tags('model').map(x => x.text)).toEqual(['scanner ran on Opus 5.5 and only read or searched · model: haiku in its definition costs less'])
})

test('a prompt that corrects an edit turn counts; two in a row bring the redo hint, a new request resets it', async ($, on) => {
  const clock = mock.clock(on)
  engine(on)
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  const turn = async (text: string, id: string) => {
    await $.turn.start({ text, turnId: id })
    await $.tool.call({ tool: 'Edit', file_path: '/repo/src/a.ts', old_string: 'a', new_string: 'b' })
    await clock.settle()
    await $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId: id, reason: 'answer' })
    await clock.settle()
  }
  await turn('fix the parser', 'm1')
  await turn('still failing', 'm2')
  await turn("that didn't work either", 'm3')
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /2 corrections in a row/ })).toBeTruthy()
  await ui.unmount()
  await turn('now add a calendar widget', 'm4')
  const again = await $.ui.mount(PANE)
  expect(await again.find({ type: 'Text', text: /corrections in a row/ })).toBeFalsy()
  await again.unmount()
})

test('after a session switch the first correction-like prompt is no correction of the old session', async ($, on) => {
  const clock = mock.clock(on)
  let id = 's1'
  engine(on)
  on('session.id', () => ({ value: id }))
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  const turn = async (text: string, turnId: string) => {
    await $.turn.start({ text, turnId })
    await $.tool.call({ tool: 'Edit', file_path: '/repo/src/a.ts', old_string: 'a', new_string: 'b' })
    await clock.settle()
    await $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId, reason: 'answer' })
    await clock.settle()
  }
  await turn('fix the parser', 'm1')
  await turn('still failing', 'm2')
  // A /clear whose SessionStart another mod passed on: only the id shows it.
  id = 's2'
  await turn("that didn't work either", 'm3')
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /corrections in a row/ })).toBeFalsy()
  await ui.unmount()
})

test('the same error behind different calls is a loop too', async ($, on) => {
  const clock = mock.clock(on)
  engine(on)
  on('tool.call', async () => ({ result: {}, text: "ModuleNotFoundError: No module named 'foo' (/src/x.py:1)", isError: true }))

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'fix', turnId: 'm1' })
  for (const command of ['python a', 'python b', 'pytest']) await $.tool.call({ tool: 'Bash', command })
  // The bookkeeping after a call waits for the clock.
  await clock.advance(1)

  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /the same error 3× this turn, from different calls: ModuleNotFoundError/ })).toBeTruthy()
  // Three different calls: not the same call failing.
  expect(await ui.find({ type: 'Text', text: /failed 3× in a row/ })).toBe(undefined)
  await ui.unmount()
})

test('one error behind different calls shows once, and not beside the loop item', () => {
  const base = { doing: [], agents: [], window: 1_000_000, now: 0 }
  const same = focusList({ ...base, ins: { ...EMPTY_INSIGHTS, errs: { 'ENOENT <path>': 3 } } }).filter(x => x.key.startsWith('sameErr:'))
  expect(same.length).toBe(1)
  expect(same[0]?.text).toContain('ENOENT <path>')
  expect(focusList({ ...base, ins: { ...EMPTY_INSIGHTS, errs: { 'ENOENT <path>': 2 } } }).some(x => x.key.startsWith('sameErr:'))).toBe(false)
  expect(focusList({ ...base, ins: { ...EMPTY_INSIGHTS, errs: { 'ENOENT <path>': 3 }, fails: { 'Bash cat x': 3 } } }).some(x => x.key.startsWith('sameErr:'))).toBe(false)
})

test('each turn-shaped Focus rule fires at its threshold and not below', () => {
  const base = { doing: [], agents: [], window: 1_000_000, now: 0 }
  const last = { startedAt: 1, wallMs: 100_000, buckets: { shell: 70_000, model: 30_000 }, steps: 2 }
  const keys = (ins: Partial<typeof EMPTY_INSIGHTS>) => focusList({ ...base, ins: { ...EMPTY_INSIGHTS, ...ins } }).map(x => x.key.split(':')[0])
  expect(keys({ last: { ...last, ctxStart: 10_000, ctxEnd: 70_000 } })).toContain('jump')
  expect(keys({ last: { ...last, ctxStart: 10_000, ctxEnd: 59_000 } })).not.toContain('jump')
  expect(keys({ edits: { '/r/a.ts': 6 } })).toContain('churn')
  expect(keys({ edits: { '/r/a.ts': 5 } })).not.toContain('churn')
  expect(keys({ last })).toContain('sink')
  expect(keys({ last: { ...last, buckets: { shell: 50_000, model: 50_000 } } })).not.toContain('sink')
  expect(keys({ last, cacheTotal: 100_000, cacheRead: 10_000 })).toContain('cache')
  // The first request of a turn rewrites the cache by design: one request says nothing.
  expect(keys({ last: { ...last, steps: 1 }, cacheTotal: 100_000, cacheRead: 10_000 })).not.toContain('cache')
  expect(keys({ last, cacheTotal: 100_000, cacheRead: 50_000 })).not.toContain('cache')
  expect(keys({ turnSwitches: 8, turnAreas: { a: 4, b: 4 } })).toContain('switches')
  expect(keys({ turnSwitches: 7, turnAreas: { a: 4, b: 3 } })).not.toContain('switches')
  expect(keys({ mcpTokens: 100_000 })).toContain('mcp')
  expect(keys({ mcpTokens: 99_000 })).not.toContain('mcp')
})

test('a secret in a project settings file is red when git would commit it, yellow when ignored', () => {
  const leak = { file: '.claude/settings.local.json', count: 2, sample: 'Authorization: Bearer ***' }
  const secret = (leaks: { file: string; count: number; sample: string; isIgnored: boolean }[]) =>
    focusList({ ins: EMPTY_INSIGHTS, doing: [], agents: [], window: 1000000, now: 0, leaks }).filter(x => x.tag === 'secret')
  expect(secret([{ ...leak, isIgnored: false }]).map(x => [x.color, x.score, x.text])).toEqual([['red', 90, 'plain-text secrets: 2 · .claude/settings.local.json · git will commit it · rotate the key, remove the entry']])
  expect(secret([{ ...leak, isIgnored: true }]).map(x => [x.color, x.text])).toEqual([['yellow', 'plain-text secrets: 2 · .claude/settings.local.json · git-ignored · remove the entry']])
  expect(secret([])).toEqual([])
})
