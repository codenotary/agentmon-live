import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AGENT_ROWS, elapsedOf, endOf, groupLines, linesOf, medianOf, pipsOf, shownItems, sortLines, totalsOf } from '../../web/src/agents.ts'
import { alertOf, keepEvents, keptEvents, kindOf, nextEvents, splitEvents } from '../../web/src/events.ts'
import { agentNames, attentionTone, compactTone, pathIn, blockedOf, callTime, chipsWith, kilo, countWord, editsSinceGreen, lastGreenAt, MAIN_KEY, nextRow, traceResult, whoKey, SECTION_KEYS, parseIds, pushPoint, resultOf, sessionNames, stateOf, tailOf, titleFor, toolGroup, whoOf } from '../../web/src/format.ts'
import { destCallsOf, destMapOf, newEndsOf, remoteText } from '../../web/src/dest.ts'
import { fileGroups } from '../../web/src/files.ts'
import { chipCounts, foldAgents, logRows, matchesChip, sameRow, stripOf } from '../../web/src/logrows.ts'
import { currentOf, quietIds, sessionOfSlot, silentIds, staysAway, withLive, withoutSessions, withSnapshot } from '../../web/src/sessions.ts'
import { bandTone, fill, GUIDE, isAheadOfPace, paceOf, referenceOf, reversedLevel, typicalOf } from '../../web/src/kpi.ts'
import { cardOf } from '../../web/src/card.ts'
import { labelsOf, lastKnown, PAGE_EN, pageOf } from '../../web/src/labels.ts'
import { clampView, DEFAULT_VIEW, dragMode, edgeOf, flowOf, lanesIn, mergeDots, wholeOf, windowOf } from '../../web/src/flow.ts'
import { rowsOf, sortCalls, tableRows, ticksOf, xOf } from '../../web/src/waterfall.ts'
import { barRows, BUILT_IN, fold, formatValue, notesOf, orderSections, pctOf, pick, queryRows, shapeView, statValue, themeCss, TOKENS, toneOf, unresolved, viewOf } from '../../web/src/view.ts'
import { BUILT, builtHash, sourceHash } from '../../web/source-hash.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const page = readFileSync(join(ROOT, 'server/app.html'), 'utf8')
const fixture = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/snapshot.json'), 'utf8'))
const empty = { trace: [], agents: [], active: [] }
const MAIN = 'Hauptsitzung'
const call = (id, who, at, more = {}) => ({ id, at, who, tool: 'Bash', what: id, ...more })

test('a time with no calls draws no rows', () => {
  assert.deepEqual(rowsOf(empty, { from: 0, to: 10 }, MAIN, 10), [])
})

test('only the turn\'s calls show, in order, and the slowest is marked', () => {
  const trace = [call('before', MAIN, 5, { ms: 1 }), call('b', MAIN, 30, { ms: 50 }), call('a', MAIN, 20, { ms: 5 }), call('after', MAIN, 200, { ms: 1 })]
  const rows = rowsOf({ ...empty, trace: trace.toSorted((x, y) => y.at - x.at) }, { from: 10, to: 100 }, 100)
  assert.deepEqual(rows.map(r => [r.key, r.depth, r.isSlowest]), [['a', 0, false], ['b', 0, true]])
})

test('a call that began before the window shows while it runs or ended inside it', () => {
  const trace = [call('gone', MAIN, 1, { ms: 2 }), call('long', MAIN, 5, { ms: 40 }), call('live', MAIN, 6)]
  const rows = rowsOf({ ...empty, trace, active: [{ id: 'live', who: MAIN, tool: 'Bash', what: '', startedAt: 6 }] }, { from: 10, to: 100 }, 100)
  assert.deepEqual(rows.map(r => [r.key, r.state, r.to]), [['long', 'ok', 45], ['live', 'running', 100]])
})

test('a subagent\'s calls nest under it, in any language, and its starting call is not drawn twice', () => {
  const agents = [{ id: 'g', type: 'tester', task: 'run', status: 'done', startedAt: 20, endedAt: 60 }]
  const trace = [call('start', MAIN, 20, { tool: 'Agent', ms: 40 }), call('in', 'tester', 30, { ms: 5 }), call('late', MAIN, 70, { ms: 1 })]
  const rows = rowsOf({ ...empty, agents, trace }, { from: 0, to: 100 }, 100)
  assert.deepEqual(rows.map(r => [r.key, r.depth]), [['agent:g', 0], ['in', 1], ['late', 0]])
  assert.equal(rows[0].isAgent, true)
  assert.equal(rows[0].ms, 40)
})

test('two subagents of one type keep their own calls', () => {
  const agents = [{ id: 'g1', type: 't', task: 'a', status: 'done', startedAt: 0, endedAt: 10 }, { id: 'g2', type: 't', task: 'b', status: 'done', startedAt: 20, endedAt: 30 }]
  const rows = rowsOf({ ...empty, agents, trace: [call('x', 't', 5, { ms: 1 }), call('y', 't', 25, { ms: 1 })] }, { from: 0, to: 40 }, 40)
  assert.deepEqual(rows.map(r => r.key), ['agent:g1', 'x', 'agent:g2', 'y'])
})

test('parallel subagents of one type keep their own calls, by id', () => {
  const agents = [{ id: 'g1', type: 't', task: 'a', status: 'running', startedAt: 0 }, { id: 'g2', type: 't', task: 'b', status: 'running', startedAt: 1 }]
  const trace = [call('x', 't', 5, { ms: 1, agentId: 'g1' }), call('y', 't', 6, { ms: 1, agentId: 'g2' })]
  const rows = rowsOf({ ...empty, agents, trace }, { from: 0, to: 40 }, 40)
  assert.deepEqual(rows.map(r => r.key), ['agent:g1', 'x', 'agent:g2', 'y'])
  assert.deepEqual(rows.filter(r => r.isAgent).map(r => [r.name, r.what]), [['a', 't'], ['b', 't']])
})

test('a subagent goes by its description; a shared prefix drops, a long name keeps its end', () => {
  const names = agentNames([
    { id: 'a', type: 'general-purpose', task: 'Refactor review: policy.go' },
    { id: 'b', type: 'general-purpose', task: 'Refactor review: cmd/server/internal/handlers/main.go' },
    { id: 'c', type: 'general-purpose', task: 'Docs: only one here' },
    { id: 'd', type: 'Explore', task: '' },
  ])
  assert.equal(names.get('a').short, 'policy.go')
  assert.equal(names.get('a').full, 'Refactor review: policy.go')
  assert.equal(names.get('b').short, tailOf('cmd/server/internal/handlers/main.go'))
  assert.ok(names.get('b').short.startsWith('…') && names.get('b').short.endsWith('main.go'))
  assert.equal(names.get('b').short.length, 32)
  assert.equal(names.get('c').short, 'Docs: only one here')
  assert.equal(names.get('d').short, 'Explore')
  const same = agentNames([{ id: '1', type: 't', task: 'Audit: x' }, { id: '2', type: 't', task: 'Audit: x' }, { id: '3', type: 't', task: 'Audit: y' }])
  assert.deepEqual([...same.values()].map(n => n.short), ['x #1', 'x #2', 'y'])
  assert.equal(same.get('2').full, 'Audit: x')
  assert.equal(whoOf({ who: 'general-purpose', agentId: 'a' }, names), 'policy.go')
  assert.equal(whoOf({ who: 'general-purpose', agentId: 'gone' }, names), 'general-purpose')
  assert.equal(whoOf({ who: 'main session' }, names), 'main session')
})

test('kept section ids survive whatever the browser holds', () => {
  assert.deepEqual(parseIds('["log","files"]'), ['log', 'files'])
  assert.deepEqual(parseIds(null), [])
  assert.deepEqual(parseIds('not json'), [])
  assert.deepEqual(parseIds('{"a":1}'), [])
  assert.deepEqual(parseIds('["log",1,null]'), ['log'])
})

test('a call under a second keeps its milliseconds', () => {
  assert.equal(callTime(476), '476 ms')
  assert.equal(callTime(476.4), '476 ms')
  assert.equal(callTime(999.6), '1s')
  assert.deepEqual([99_949, 99_960, 999_499, 999_600].map(kilo), ['99.9K', '100K', '999K', '1.0M'])
  assert.equal(callTime(1500), '2s')
  assert.equal(callTime(61_000), '1m 1s')
  assert.equal(callTime(undefined), '')
})

test('time blocked on you counts the session and the turn under way', () => {
  const turns = [{ wallMs: 100, buckets: { you: 50 }, isLive: true }]
  assert.deepEqual(blockedOf({ insights: { session: { you: 150 }, sessionWall: 300 }, turns }), { ms: 200, pct: 50 })
  assert.deepEqual(blockedOf({ insights: { session: { you: 150 }, sessionWall: 300 }, turns: [{ wallMs: 100, buckets: { you: 50 } }] }), { ms: 150, pct: 50 })
  assert.deepEqual(blockedOf({ insights: {}, turns: [] }), { ms: 0, pct: 0 })
})

test('edits since the last passing test run', () => {
  const files = { editedTimes: { a: 10, b: 30, c: 40 } }
  assert.equal(editsSinceGreen(files, [{ kind: 'test', at: 20, result: 'ok' }]), 2)
  assert.equal(editsSinceGreen(files, [{ kind: 'lint', at: 50, result: 'ok' }, { kind: 'test', at: 50, result: 'ok' }]), 0)
  assert.equal(editsSinceGreen(files, [{ kind: 'test', at: 20, result: 'failed' }]), undefined)
  assert.equal(editsSinceGreen(files, []), undefined)
  assert.equal(editsSinceGreen({}, [{ kind: 'test', at: 20, result: 'ok' }]), 0)
})

test('j and k stay on the rows; g keys name sections', () => {
  assert.equal(nextRow(-1, 3, 1), 0)
  assert.equal(nextRow(0, 3, 1), 1)
  assert.equal(nextRow(2, 3, 1), 2)
  assert.equal(nextRow(0, 3, -1), 0)
  assert.equal(nextRow(-1, 0, 1), -1)
  assert.equal(SECTION_KEYS.a, 'agents')
})

test('one word for one call', () => {
  assert.equal(countWord(1, PAGE_EN), '1 Call')
  assert.equal(countWord(2, PAGE_EN), '2 Calls')
})

test('states: a running call reaches now, an approval shows, a failure shows, a lost call stays still', () => {
  const trace = [call('run', MAIN, 10), call('ask', MAIN, 20), call('bad', MAIN, 30, { ms: 1, isFailed: true }), call('lost', MAIN, 40)]
  const active = [{ id: 'run', who: MAIN, tool: 'Bash', what: '', startedAt: 10 }, { id: 'ask', who: MAIN, tool: 'Bash', what: '', startedAt: 20, isAsking: true }]
  const rows = rowsOf({ ...empty, trace, active }, { from: 0, to: 100 }, 100)
  assert.deepEqual(rows.map(r => [r.key, r.state, r.to]), [['run', 'running', 100], ['ask', 'asking', 100], ['bad', 'failed', 31], ['lost', 'unknown', 40]])
})

test('an event stays when it leaves Focus, cleared once, and comes back open', () => {
  const a = { key: 'a', tag: 't', text: 'x', isUrgent: true }
  const b = { key: 'b', tag: 't', text: 'y', isUrgent: false }
  const first = nextEvents([], [a], 100, 10)
  assert.deepEqual(first, [{ ...a, at: 100 }])
  const second = nextEvents(first, [b], 200, 10)
  assert.deepEqual(second.map(e => [e.key, e.clearedAt]), [['b', undefined], ['a', 200]])
  assert.equal(nextEvents(second, [b], 300, 10)[1].clearedAt, 200)
  const back = nextEvents(second, [a, b], 400, 10)
  assert.equal(back.find(e => e.key === 'a').clearedAt, undefined)
  assert.equal(back.find(e => e.key === 'a').at, 100)
})

test('the cap drops old cleared events before an open one', () => {
  const old = { key: 'old', tag: 't', text: 'x', isUrgent: true }
  const list = [{ ...old, at: 1 }, { key: 'c', tag: 't', text: 'y', isUrgent: false, at: 50, clearedAt: 60 }]
  assert.deepEqual(nextEvents(list, [old], 100, 1).map(e => e.key), ['old'])
})

test('the axis takes round steps, and at most five ticks', () => {
  assert.deepEqual(ticksOf(4500), { step: 1000, at: [0, 1000, 2000, 3000, 4000] })
  assert.deepEqual(ticksOf(31_000).step, 10_000)
  assert.deepEqual(ticksOf(900).at, [0, 200, 400, 600, 800])
  assert.deepEqual(ticksOf(0).at, [])
  for (const ms of [1, 999, 61_000, 5_000_000, 90_000_000]) assert.ok(ticksOf(ms).at.length <= 5, String(ms))
})

const agent = (id, more = {}) => ({ id, type: 't', task: id, model: 'm', effort: '', status: 'done', files: 0, tools: 1, input: 100, output: 0, startedAt: 0, endedAt: 100, ...more })

test('the dots rate an agent against the session', () => {
  const median = { ms: 100, tokens: 100 }
  const pips = more => pipsOf(agent('a', more), median, 1000, false)
  assert.equal(pips({ endedAt: 100 }).duration, 0)
  assert.equal(pips({ endedAt: 150 }).duration, 0)
  assert.equal(pips({ endedAt: 151 }).duration, 1)
  assert.equal(pips({ endedAt: 301 }).duration, 2)
  assert.equal(pips({ input: 151 }).tokens, 1)
  assert.equal(pips({ input: 301 }).tokens, 2)
  assert.equal(pipsOf(agent('a', { input: 1_000_001 }), { ms: 0, tokens: 2_000_000 }, 1000, false).tokens, 2)
  assert.equal(pips({ errors: 0 }).errors, 0)
  assert.equal(pips({ errors: 1 }).errors, 1)
  assert.equal(pips({ errors: 2 }).errors, 2)
  assert.equal(pipsOf(agent('a'), median, 1000, true).errors, 2)
  assert.equal(pipsOf(agent('a', { status: 'running', endedAt: undefined }), { ms: 0, tokens: 0 }, 300_001, false).duration, 2)
  assert.equal(medianOf([]), 0)
  assert.equal(medianOf([1, 3, 2]), 2)
  assert.equal(medianOf([1, 2]), 1.5)
})

test('an agent the engine dropped stops counting, everywhere it is drawn', () => {
  const dropped = agent('gone', { status: 'cancelled', startedAt: 10, endedAt: undefined, lastAt: 40 })
  assert.equal(endOf(dropped, 1000), 40)
  assert.equal(elapsedOf(dropped, 1000), 30)
  assert.equal(elapsedOf({ ...dropped, lastAt: undefined }, 1000), 0)
  assert.equal(endOf(agent('live', { status: 'running', startedAt: 10, endedAt: undefined }), 1000), 1000)
  assert.equal(endOf(agent('done', { status: 'done', startedAt: 10, endedAt: 20 }), 1000), 20)
  assert.equal(flowOf(flowInput({ agents: [dropped] }), MAIN, 1000, OPEN).lanes[1].to, 40)
  const [head] = rowsOf({ ...empty, agents: [dropped] }, { from: 0, to: 1000 }, 1000)
  assert.deepEqual([head.to, head.ms, head.state], [40, 30, 'ok'])
})

test('a last call that failed counts against the agent', () => {
  const lines = linesOf([agent('a'), agent('b')], [call('1', 't', 1, { agentId: 'a', isFailed: true }), call('2', 't', 2, { agentId: 'b', isFailed: true }), call('3', 't', 3, { agentId: 'b' })], 200)
  assert.deepEqual(lines.map(l => l.pips.errors), [2, 0])
})

test('running agents lead, then the worst, until a column is picked', () => {
  const lines = linesOf([agent('fine', { startedAt: 1 }), agent('bad', { errors: 2, startedAt: 2 }), agent('live', { status: 'running', endedAt: undefined, startedAt: 3, tools: 9 })], [], 100)
  assert.deepEqual(sortLines(lines, null, 100).map(l => l.a.id), ['live', 'bad', 'fine'])
  assert.deepEqual(sortLines(lines, { key: 'calls', isDesc: false }, 100).map(l => l.a.id), ['fine', 'bad', 'live'])
  assert.deepEqual(sortLines(lines, { key: 'health', isDesc: true }, 100).map(l => l.a.id), ['bad', 'fine', 'live'])
})

test('more than eight with one prefix fold into a row, eight stay apart', () => {
  const many = n => Array.from({ length: n }, (_, i) => agent(`a${i}`, { task: `Review: f${i}`, tools: 2, errors: i === 0 ? 2 : 0 }))
  const other = agent('x', { task: 'Other' })
  assert.deepEqual(groupLines(linesOf([...many(8), other], [], 200), 200).map(i => i.kind), Array(9).fill('agent'))
  const items = groupLines(linesOf([other, ...many(9)], [], 200), 200)
  assert.deepEqual(items.map(i => i.kind), ['agent', 'group'])
  assert.equal(items[1].prefix, 'Review: ')
  assert.equal(items[1].lines.length, 9)
  assert.equal(items[1].calls, 18)
  assert.equal(items[1].errors, 2)
  assert.equal(items[1].pips.errors, 2)
})

test('the totals count what the table shows', () => {
  const totals = totalsOf([agent('a', { usd: 0.5, output: 10 }), agent('b', { status: 'running' }), agent('c', { status: 'error' }), agent('d', { tests: 'FAIL' })])
  assert.deepEqual(totals, { count: 4, running: 1, failed: 2, tokens: 410, usd: 0.5 })
})

const flowInput = (more = {}) => ({ trace: [], agents: [], active: [], turns: [], checks: [], ...more })
const OPEN = { hideFinished: false }

test('the flow draws a lane per agent, arcs each way, and calls on their own lane', () => {
  const agents = [agent('a', { startedAt: 20, endedAt: 60, callId: 'spawn' }), agent('b', { startedAt: 30, endedAt: undefined, status: 'running' })]
  const trace = [call('spawn', MAIN, 10, { tool: 'Agent', ms: 40 }), call('x', 't', 25, { agentId: 'a', tool: 'Bash', ms: 1 }), call('y', 't', 50, { agentId: 'a', tool: 'Read', ms: 1 }), call('z', 't', 35, { agentId: 'b' })]
  const { lanes, dots, arcs } = flowOf(flowInput({ agents, trace, active: [{ id: 'z', isAsking: true }] }), MAIN, 100, OPEN)
  assert.deepEqual(lanes.map(l => l.id), ['main', 'a', 'b'])
  assert.deepEqual(dots.map(d => [d.key, d.lane, d.state, d.isBig]), [['spawn', 'main', 'ok', false], ['x', 'a', 'ok', true], ['y', 'a', 'ok', false], ['z', 'b', 'asking', true]])
  const of = key => arcs.find(a => a.key === key)
  assert.deepEqual([of('spawn:a').fromAt, of('spawn:a').toAt, of('spawn:a').toLane], [10, 25, 'a'])
  assert.deepEqual([of('back:a').fromAt, of('back:a').toAt, of('back:a').toLane], [50, 60, 'main'])
  assert.equal(of('back:b'), undefined)
  assert.deepEqual([of('ask:z').fromLane, of('ask:z').toLane], ['b', 'main'])
})

test('every agent has its own lane, however many share a task; finished lanes can hide', () => {
  const agents = Array.from({ length: 10 }, (_, i) => agent(`a${i}`, { task: 'Review the code', startedAt: i, endedAt: i === 9 ? undefined : 50 + i, status: i === 9 ? 'running' : 'done' }))
  const trace = [call('x', 't', 5, { agentId: 'a1' })]
  const { lanes, dots, arcs } = flowOf(flowInput({ agents, trace }), MAIN, 100, OPEN)
  assert.deepEqual(lanes.map(l => l.id), ['main', ...agents.map(a => a.id)])
  assert.equal(new Set(lanes.map(l => l.name)).size, 11)
  assert.equal(lanes[1].name, 'Review the code #1')
  assert.equal(dots[0].lane, 'a1')
  assert.equal(arcs.filter(a => a.kind === 'spawn').length, 10)
  assert.equal(arcs.filter(a => a.kind === 'handback').length, 9)
  const live = flowOf(flowInput({ agents, trace }), MAIN, 100, { hideFinished: true })
  assert.deepEqual(live.lanes.map(l => l.id), ['main', 'a9'])
  assert.deepEqual(live.dots, [])
})

test('a drag on the strip moves, resizes or draws by where it starts; a tiny window only moves', () => {
  assert.equal(dragMode(100, 100, 300, 6), 'left')
  assert.equal(dragMode(299, 100, 300, 6), 'right')
  assert.equal(dragMode(200, 100, 300, 6), 'move')
  assert.equal(dragMode(50, 100, 300, 6), 'new')
  assert.equal(dragMode(101, 100, 104, 6), 'move')
  assert.equal(dragMode(96, 100, 104, 6), 'move')
  assert.equal(dragMode(80, 100, 104, 6), 'new')
})

test('dots closer than four pixels merge into one mark, and the worst state shows', () => {
  const dot = (key, at, state = 'ok') => ({ key, lane: 'a', at, state, isBig: false, call: {} })
  const marks = mergeDots([dot('1', 0), dot('2', 3, 'failed'), dot('3', 100), dot('out', 2000)], { from: 0, to: 1000 }, 1000)
  assert.deepEqual(marks.map(m => [m.key, m.count, m.state]), [['1', 2, 'failed'], ['3', 1, 'ok']])
})

test('the window opens on the last activity, follows when live, and stays inside the session', () => {
  const d = flowInput({ trace: [call('x', MAIN, 1000, { ms: 500 })] })
  assert.equal(edgeOf(d, 900_000, false), 1500)
  assert.equal(edgeOf(d, 900_000, true), 900_000)
  assert.equal(edgeOf(flowInput(), 900_000, false), 900_000)
  assert.deepEqual(windowOf(DEFAULT_VIEW, d, 900_000, true), { from: 780_000, to: 900_000 })
  assert.deepEqual(windowOf({ ms: 100, at: 500 }, d, 900_000, true), { from: 400, to: 500 })
  const whole = wholeOf(d, 900_000)
  assert.equal(whole.from, 1000)
  assert.deepEqual(clampView({ ms: 1, at: null }, whole), { ms: 5000, at: null })
  assert.deepEqual(clampView({ ms: 10_000, at: 0 }, whole), { ms: 10_000, at: 11_000 })
  assert.deepEqual(clampView({ ms: 10_000, at: 2_000_000 }, whole), { ms: 10_000, at: 900_000 })
  assert.equal(clampView({ ms: 120_000, at: null }, { from: 0, to: 30_000 }).ms, 120_000)
  assert.deepEqual(clampView({ ms: 5_000_000, at: 500_000 }, whole), { ms: 899_000, at: 900_000 })
})

test('what needs you comes first, the rest in time order; a wait is amber, a failure red', () => {
  const ev = (key, at, more = {}) => ({ key, tag: 't', text: key, isUrgent: false, at, ...more })
  const list = [ev('ask:1', 10, { isUrgent: true }), ev('warn', 20), ev('old', 30, { isUrgent: true, clearedAt: 40 })]
  const { attention, rest } = splitEvents(list)
  assert.deepEqual(attention.map(e => e.key), ['ask:1'])
  assert.deepEqual(rest.map(e => e.key), ['old', 'warn'])
  assert.equal(alertOf([ev('ask:1', 1, { isUrgent: true })]), 'warn')
  assert.equal(alertOf([ev('ask:1', 1, { isUrgent: true }), ev('check:x', 1, { isUrgent: true })]), 'bad')
  assert.equal(alertOf([ev('note', 1)]), undefined)
  assert.ok(titleFor([{ key: 'ask:1', tag: 'approval', text: 'x', isUrgent: true }]).startsWith('⏸'))
  assert.ok(titleFor([{ key: 'check:x', tag: 'failed', text: 'x', isUrgent: true }]).startsWith('✖'))
})

test('the calls table lists every tool, so an agent that only read still has rows', () => {
  const trace = [
    call('r', 't', 1, { tool: 'Read', ms: 5, agentId: 'a' }),
    call('e', 't', 2, { tool: 'Edit', ms: 5, isFailed: true, error: 'short', agentId: 'a' }),
    call('live', MAIN, 3),
    call('lost', MAIN, 4),
  ]
  const rows = tableRows({ trace, calls: [{ id: 'e', at: 2, who: 't', view: 'shell', what: 'x', result: 'failed', error: 'the longer text' }], active: [{ id: 'live' }] })
  assert.deepEqual(rows.map(r => [r.id, r.view, r.result]), [['r', 'Read', 'ok'], ['e', 'Edit', 'failed'], ['live', 'Bash', 'running'], ['lost', 'Bash', 'unknown']])
  assert.equal(rows[0].agentId, 'a')
  assert.equal(rows[0].ms, 5)
  assert.equal(rows[1].error, 'the longer text')
  const old = [{ id: 'g', at: 1, who: MAIN, view: 'git', what: 'git status', result: 'ok' }]
  assert.deepEqual(tableRows({ calls: old, active: [] }), old)
  // A call's short name travels with it; one without has no such field.
  const named = tableRows({ trace: [{ id: 'l', at: 1, who: 'm', tool: 'Bash', what: 'ls -la', label: 'List files', ms: 1 }, { id: 'p', at: 2, who: 'm', tool: 'Bash', what: 'ls', ms: 1 }], calls: [], active: [] })
  assert.deepEqual(named.map(r => r.label), ['List files', undefined])
  assert.equal('label' in named[1], false)
})

test('the calls table sorts numbers as numbers and words as words, and either way round', () => {
  const rows = [{ at: 9, who: 'b', what: 'z', result: 'ok' }, { at: 10, who: 'a', what: 'y', result: 'failed' }]
  const who = c => c.who
  assert.deepEqual(sortCalls(rows, { id: 'at', isDesc: true }, who).map(c => c.at), [10, 9])
  assert.deepEqual(sortCalls(rows, { id: 'at', isDesc: false }, who).map(c => c.at), [9, 10])
  assert.deepEqual(sortCalls(rows, { id: 'what', isDesc: false }, who).map(c => c.what), ['y', 'z'])
  assert.deepEqual(sortCalls(rows, { id: 'who', isDesc: true }, c => c.who.toUpperCase()).map(c => c.who), ['b', 'a'])
  assert.equal(rows[0].at, 9)
})

test('positions stay on the track', () => {
  assert.equal(xOf(-5, 0, 100), 0)
  assert.equal(xOf(500, 0, 100), 100)
  assert.equal(xOf(1, 1, 1), 0)
})

test('the context gauge warns at the auto-compact levels the pane uses', () => {
  assert.deepEqual([74, 75, 89, 90].map(compactTone), ['good', 'warn', 'warn', 'bad'])
})

test('history skips repeats and keeps to its cap', () => {
  assert.deepEqual(pushPoint([1, 2], 2, 3), [1, 2])
  assert.deepEqual(pushPoint([1, 2, 3], 4, 3), [2, 3, 4])
})

test('a session of an older version gets English for the labels it lacks', () => {
  const p = pageOf({ labels: { page: { events: 'Ereignisse' } } })
  assert.equal(p.events, 'Ereignisse')
  assert.equal(p.waterfall, PAGE_EN.waterfall)
  assert.equal(pageOf(undefined).noSessions, PAGE_EN.noSessions)
})

test('the page\'s English fallback is the English the mod sends', () => {
  assert.deepEqual(PAGE_EN, fixture.labels.page)
})

test('result words map in either language, unknown words pass through', () => {
  const l = { result: { ok: 'ok', failed: 'fehlgeschlagen' } }
  assert.deepEqual(resultOf('failed', l), { text: 'fehlgeschlagen', tone: 'bad' })
  assert.deepEqual(resultOf('fehlgeschlagen', l), { text: 'fehlgeschlagen', tone: 'bad' })
  assert.deepEqual(resultOf('weird', l), { text: 'weird', tone: '' })
})

test('only urgent items set the tab title, shortened', () => {
  assert.equal(titleFor([{ tag: 'context', text: 'x', isUrgent: false }]), 'AgentMon Live')
  assert.equal(titleFor([{ tag: 'failed', text: 'tests', isUrgent: true }]), '✖ failed tests · AgentMon')
  assert.ok(titleFor([{ tag: 'failed', text: 'y'.repeat(99), isUrgent: true }]).length < 60)
})

test('the built page is current with its source', () => {
  const stamp = /<meta name="agentmon-source" content="([0-9a-f]{64})">/.exec(page)?.[1]
  assert.equal(stamp, sourceHash(), 'run: cd web && npm run build')
})

test('the built files are the set one build made', () => {
  const stamp = /<meta name="agentmon-built" content="([0-9a-f]{64})">/.exec(page)?.[1]
  assert.equal(stamp, builtHash(), 'run: cd web && npm run build')
})

test('the page loads nothing from another origin and stays small', () => {
  for (const file of ['app.html', 'app.js', 'vendor.js']) assert.doesNotMatch(readFileSync(join(ROOT, 'server', file), 'utf8'), /<(script|link|img)\b[^>]*\b(src|href)="(https?:)?\/\/|@import\s+url\(/, file)
  assert.doesNotMatch(readFileSync(join(ROOT, 'server/app.css'), 'utf8'), /@import\s+url\(|url\((https?:)?\/\//)
  // Relative, so the page also loads under Kiro Crew's /apps/agentmon-live/api/.
  for (const file of BUILT) assert.ok(page.includes(`"./${file}"`), file)
  assert.doesNotMatch(readFileSync(join(ROOT, 'server/app.js'), 'utf8'), /["`]\/(enter|events|kiro\/|pane\/)/)
  assert.doesNotMatch(readFileSync(join(ROOT, 'server/app.css'), 'utf8'), /url\(\//)
  const total = ['app.html', 'app.js', 'vendor.js', 'app.css'].reduce((n, f) => n + statSync(join(ROOT, 'server', f)).size, 0)
  assert.ok(total < 800 * 1024, `${total} bytes`)
})

test('a session of an older version sends no trace: the waterfall is empty, not a crash', () => {
  const { trace: _, ...old } = empty
  assert.deepEqual(rowsOf(old, { from: 0, to: 10 }, MAIN, 10), [])
})

test('the session switch names sessions by folder and branch, and tells two in one place apart by id', () => {
  const at = (cwd, branch) => ({ session: { cwd, branch } })
  const names = sessionNames(new Map([['aaaaaaaa1', at('/w/a', 'main')], ['bbbbbbbb2', at('/w/a', 'main')], ['c', at('/w/c')]]))
  assert.equal(names.get('aaaaaaaa1'), '/w/a · main · aaaaaa')
  assert.equal(names.get('bbbbbbbb2'), '/w/a · main · bbbbbb')
  assert.equal(names.get('c'), '/w/c')
})

test('a session is idle, active, or waiting for you, and waiting wins', () => {
  const at = (main, active, agents) => stateOf({ main, active, agents })
  assert.equal(at({}, [], []), 'idle')
  assert.equal(at({ turnLive: {} }, [], []), 'active')
  assert.equal(at({}, [{}], []), 'active')
  assert.equal(at({ turnLive: {} }, [{ isAsking: true }], []), 'waiting')
  assert.equal(at({}, [], [{ status: 'waiting' }]), 'waiting')
  assert.equal(at({}, [], [{ status: 'done' }]), 'idle')
  assert.equal(at({}, [], [{ status: 'running' }]), 'active')
})

test('typical needs three earlier live sessions and leaves out this one', () => {
  const row = (id, totalUsd, live = true) => ({ id, totalUsd, live })
  const pick = r => r.totalUsd
  assert.equal(typicalOf([row('a', 1), row('b', 2)], 'now', pick), undefined)
  assert.equal(typicalOf([row('a', 1), row('b', 2), row('now', 3)], 'now', pick), undefined)
  assert.equal(typicalOf([row('a', 1), row('b', 2), row('c', 9), row('now', 500)], 'now', pick), 2)
  assert.equal(typicalOf([row('a', 1), row('b', 2), row('c', 9, false)], 'now', pick), undefined)
  assert.equal(typicalOf([row('a', 1), row('b', 2), row('c', undefined)], 'now', pick), undefined)
})

test('pace runs evenly over the window and is unknown without a reset ahead', () => {
  const week = 7 * 86_400_000
  assert.equal(paceOf('seven_day', 1000 + week / 2, 1000), 50)
  assert.equal(paceOf('seven_day', undefined, 1000), undefined)
  assert.equal(paceOf('seven_day', 1000, 1000), undefined)
  assert.equal(paceOf('other', 5000, 1000), undefined)
  assert.equal(paceOf('five_hour', 1000 + 365 * week, 1000), 0)
  assert.equal(isAheadOfPace(55, 50), false)
  assert.equal(isAheadOfPace(56, 50), true)
  assert.equal(isAheadOfPace(99, undefined), false)
})

test('tones follow what is good for the figure', () => {
  assert.deepEqual([100, 101, 150, 151].map(v => bandTone(v, 100, 150)), ['good', 'warn', 'warn', 'bad'])
  assert.deepEqual([80, 79, 50, 49, undefined].map(reversedLevel), ['good', 'warn', 'warn', 'bad', ''])
})

test('relation text fills its values and leaves an unknown one showing', () => {
  assert.equal(fill(PAGE_EN.relOf, { a: '1K', b: '2K' }), '1K of 2K')
  assert.equal(fill(PAGE_EN.ofTypical, { pct: 57, v: '$4.10' }), '57% of typical $4.10')
  assert.equal(fill('{a} {x}', { a: 0 }), '0 {x}')
})

const filesOf = (test, more = {}) => ({
  files: { read: ['a', 'r1', 'r2'], edited: ['a', 'b', 'c'], editedTimes: { a: 100, b: 300, c: 200 } },
  checks: test ? [{ kind: 'lint', at: 999, result: 'ok' }, { kind: 'test', ...test }] : [],
  insights: {},
  ...more,
})
const paths = rows => rows.map(r => r.path)

test('edited files split at the last passing test, latest change first', () => {
  const g = fileGroups(filesOf({ at: 250, result: 'ok' }))
  assert.equal(g.state, 'green')
  assert.equal(g.tone, 'bad')
  assert.deepEqual(paths(g.toCheck), ['b'])
  assert.deepEqual(paths(g.beforeGreen), ['c', 'a'])
  assert.equal(g.toCheck.length, editsSinceGreen({ editedTimes: { a: 100, b: 300, c: 200 } }, [{ kind: 'test', at: 250, result: 'ok' }]))
})

test('without a passing test every edited file still needs one', () => {
  const failed = fileGroups(filesOf({ at: 999, result: 'failed' }))
  assert.deepEqual([failed.state, failed.tone, failed.beforeGreen.length, failed.toCheck.length], ['failed', 'bad', 0, 3])
  for (const test of [undefined, { at: 999, result: 'running' }, { at: 999, result: 'unknown' }]) {
    const g = fileGroups(filesOf(test))
    assert.deepEqual([g.state, g.tone, g.beforeGreen.length, g.toCheck.length], ['none', 'warn', 0, 3])
  }
})

test('an edit with no time cannot count as tested', () => {
  const g = fileGroups(filesOf({ at: 999, result: 'ok' }, { files: { read: [], edited: ['old', 'a'], editedTimes: { a: 1 } } }))
  assert.deepEqual(paths(g.toCheck), ['old'])
  assert.deepEqual(paths(g.beforeGreen), ['a'])
})

test('only read leaves out edited files, most read first, and marks new files and re-reads', () => {
  const g = fileGroups(filesOf(undefined, { insights: { reads: { a: 9, r1: 1, r2: 3 }, edits: { b: 4 }, sizes: { b: { now: 5 }, c: { first: 1, now: 5 } } } }))
  assert.deepEqual(g.readOnly, [{ path: 'r2', reads: 3, isOften: true }, { path: 'r1', reads: 1, isOften: false }])
  const byPath = Object.fromEntries(g.toCheck.map(r => [r.path, r]))
  assert.deepEqual([byPath.b.isNew, byPath.b.edits, byPath.c.isNew, byPath.a.isNew], [true, 4, false, false])
})

const traced = (id, at, more = {}) => ({ id, at, who: 'main', tool: 'Read', what: 'a.ts', ms: 10, ...more })
const rowsOf2 = (input, names = new Map()) => logRows({ log: [], trace: [], turns: [], agents: [], active: [], ...input }, 'You', names)

test('the log stream holds prompts, calls and log lines in time order, without launch calls', () => {
  const rows = rowsOf2({
    turns: [{ startedAt: 1, prompt: 'do it\nmore' }, { startedAt: 2 }],
    trace: [traced('t', 3), traced('launch', 4, { tool: 'Agent', what: 'x' })],
    log: [{ at: 2, who: 'main', what: 'compacted', result: '' }],
  })
  assert.deepEqual(rows.map(r => r.what), ['do it', 'compacted', 'a.ts'])
  assert.equal(rows[0].isYou, true)
})

test('equal calls in a row merge; a failure, a running call or another call between does not', () => {
  const rows = rowsOf2({ trace: [traced('1', 1), traced('2', 2), traced('f', 3, { isFailed: true, error: 'x' }), traced('3', 4), traced('run', 5, { ms: undefined }), traced('o', 6, { what: 'b.ts' }), traced('4', 7)], active: [{ id: 'run' }] })
  assert.deepEqual(rows.map(r => [r.key, r.count, r.result]), [['call:1', 2, 'ok'], ['call:f', 1, 'failed'], ['call:3', 1, 'ok'], ['call:run', 1, 'running'], ['call:o', 1, 'ok'], ['call:4', 1, 'ok']])
  assert.equal(rows[0].ms, 20)
  assert.equal(rows[3].isRunning, true)
})

test('a subagent is one row, and its test report stays apart', () => {
  const log = [{ at: 10, who: 'tester', what: 'Run tests', result: 'started', agentId: 'g' }, { at: 20, who: 'tester', what: 'Tests passed', result: 'PASS (reported)', agentId: 'g' }, { at: 21, who: 'tester', what: 'done after 11s', result: '2 files, 5 tools', agentId: 'g' }]
  const rows = rowsOf2({ log, agents: [{ id: 'g', task: 'Run tests', status: 'done', startedAt: 10, endedAt: 21 }] }, new Map([['g', { short: 'Run tests', full: 'Run tests' }]]))
  assert.deepEqual(rows.map(r => [r.what, r.result, r.ms, r.who]), [['Run tests', '2 files, 5 tools', 11, 'Run tests'], ['Tests passed', 'PASS (reported)', undefined, 'Run tests']])
})

test('a running subagent shows as running; one whose first line the cap dropped keeps its last; an errored one is failed', () => {
  const start = { at: 10, who: 't', what: 'task', result: 'started', agentId: 'g' }
  const running = rowsOf2({ log: [start], agents: [{ id: 'g', task: 'task', status: 'running', startedAt: 10 }] })
  assert.deepEqual([running[0].isRunning, running[0].ms], [true, undefined])
  const capped = rowsOf2({ log: [{ ...start, what: 'done after 1s', result: '1 file' }], agents: [{ id: 'g', task: 'task', status: 'done', startedAt: 1, endedAt: 10 }] })
  assert.deepEqual(capped.map(r => [r.what, r.result]), [['done after 1s', '1 file']])
  const errored = rowsOf2({ log: [start, { ...start, at: 11, what: 'done', result: '0 files' }], agents: [{ id: 'g', task: 'task', status: 'error', startedAt: 10, endedAt: 11 }] })
  assert.deepEqual([errored.length, errored[0].isFailed], [1, true])
})

test('an older session without a trace still has its log', () => {
  assert.equal(logRows({ log: [{ at: 1, who: 'm', what: 'x', result: '' }], turns: [], agents: [], active: [] }, 'You', new Map()).length, 1)
})

test('chips count and match the rows', () => {
  const rows = rowsOf2({ turns: [{ startedAt: 1, prompt: 'p' }], trace: [traced('a', 2, { agentId: 'g' }), traced('f', 3, { isFailed: true })] })
  assert.deepEqual(chipCounts(rows), { all: 3, failures: 1, you: 1, agents: 1 })
  assert.deepEqual(rows.filter(r => matchesChip(r, 'failures')).map(r => r.key), ['call:f'])
  assert.deepEqual(chipCounts([]), { all: 0, failures: 0, you: 0, agents: 0 })
})

test('the strip spans the rows, counts merged calls, and goes to a bar\'s first failure', () => {
  assert.deepEqual(stripOf([]), [])
  const rows = rowsOf2({ trace: [traced('1', 0), traced('2', 1, { what: 'b' }), traced('f', 2, { isFailed: true }), traced('g', 3, { isFailed: true }), traced('z', 100, { what: 'z' })] })
  const strip = stripOf(rows, 10)
  assert.equal(strip.length, 10)
  assert.deepEqual([strip[0].count, strip[0].isFailed, strip[0].target, strip[0].at], [4, true, 2, 2])
  assert.equal(strip[5], null)
  assert.deepEqual([strip[9].count, strip[9].target], [1, 4])
  assert.equal(stripOf(rowsOf2({ trace: [traced('1', 5)] }), 3).filter(Boolean).length, 1)
})

test('a project with no history compares with the guide, and says so', () => {
  assert.deepEqual(referenceOf(undefined, GUIDE.usd), { value: 10, isGuide: true })
  assert.deepEqual(referenceOf(4, GUIDE.usd), { value: 4, isGuide: false })
  assert.equal(fill(PAGE_EN.ofGuide, { pct: 24, v: '$10.00' }), '24% of $10.00 guide')
})

test('a failed report stays red when the log cap dropped the started line', () => {
  const log = [{ at: 20, who: 't', what: 'Tests failed', result: 'FAIL (reported)', agentId: 'g' }, { at: 21, who: 't', what: 'done after 11s', result: '1 file · 3 tools', agentId: 'g' }]
  const rows = rowsOf2({ log, agents: [{ id: 'g', task: 'Run tests', status: 'done', startedAt: 10, endedAt: 21 }] })
  assert.deepEqual(rows.map(r => [r.what, r.result, r.isFailed]), [['Tests failed', 'FAIL (reported)', true], ['done after 11s', '1 file · 3 tools', false]])
})

test('a call with no end that the session no longer runs is lost, not running', () => {
  assert.equal(traceResult({}, true), 'running')
  assert.equal(traceResult({}, false), 'unknown')
  assert.equal(traceResult({ ms: 1 }, false), 'ok')
  assert.equal(traceResult({ isFailed: true }, true), 'failed')
  const [row] = rowsOf2({ trace: [traced('lost', 1, { ms: undefined })] })
  assert.deepEqual([row.result, row.isRunning], ['unknown', false])
})

test('a filter goes by agent id, and the main session under any language is one', () => {
  const types = new Set(['tester'])
  assert.equal(whoKey({ who: 'Review: a', agentId: 'g1' }, types), 'g1')
  assert.equal(whoKey({ who: 'main session' }, types), MAIN_KEY)
  assert.equal(whoKey({ who: 'Hauptsitzung' }, types), MAIN_KEY)
  assert.equal(whoKey({ who: 'tester' }, types), 'tester')
})

test('main calls stay on the main lane after a language switch, an older agent call stays off it', () => {
  const trace = [call('old', 'main session', 1, { ms: 1 }), call('new', MAIN, 2, { ms: 1 }), call('typed', 't', 3, { ms: 1 })]
  const agents = [{ id: 'g', type: 't', task: 'x', startedAt: 0, endedAt: 9, status: 'done' }]
  assert.deepEqual(flowOf(flowInput({ agents, trace }), MAIN, 10, OPEN).dots.filter(d => d.lane === 'main').map(d => d.key).sort(), ['new', 'old'])
  const rows = rowsOf({ ...empty, agents, trace }, { from: 0, to: 10 }, 10)
  assert.deepEqual(rows.filter(r => r.depth === 0 && !r.isAgent).map(r => r.key).sort(), ['new', 'old'])
})

test('a filter whose rows have gone stays on offer to clear', () => {
  assert.deepEqual(chipsWith(['Bash'], 'Read'), ['Bash', 'Read'])
  assert.deepEqual(chipsWith(['Bash', 'Read'], 'Read'), ['Bash', 'Read'])
  assert.deepEqual(chipsWith(['Bash'], null), ['Bash'])
})

test('the last pass stays known through a rerun, and goes with a failed one', () => {
  assert.equal(lastGreenAt([{ kind: 'test', at: 5, result: 'ok' }]), 5)
  assert.equal(lastGreenAt([{ kind: 'test', at: 9, result: 'running', greenAt: 5 }]), 5)
  assert.equal(lastGreenAt([{ kind: 'test', at: 9, result: 'unknown', greenAt: 5 }]), 5)
  assert.equal(lastGreenAt([{ kind: 'test', at: 9, result: 'failed', greenAt: 5 }]), undefined)
  assert.equal(lastGreenAt([]), undefined)
  const g = fileGroups(filesOf({ at: 250, result: 'running', greenAt: 150 }))
  assert.deepEqual([g.state, paths(g.toCheck), paths(g.beforeGreen)], ['green', ['b', 'c'], ['a']])
  assert.equal(editsSinceGreen({ editedTimes: { a: 100, b: 300, c: 200 } }, [{ kind: 'test', at: 250, result: 'running', greenAt: 150 }]), 2)
})

test('a problem that grows is one event; one that goes is cleared; different asks stay apart', () => {
  const item = (key, text = key) => ({ key, tag: 't', text, isUrgent: false })
  let list = nextEvents([], [item('context:16'), item('ask:A')], 10, 100)
  list = nextEvents(list, [item('context:17'), item('ask:B')], 20, 100)
  const byKey = Object.fromEntries(list.map(e => [e.key, e]))
  assert.equal(byKey['context:16'], undefined)
  assert.deepEqual([byKey['context:17'].at, byKey['context:17'].clearedAt], [10, undefined])
  assert.equal(byKey['ask:A'].clearedAt, 20)
  assert.equal(byKey['ask:B'].at, 20)
  list = nextEvents(list, [], 30, 100)
  assert.equal(list.find(e => e.key === 'context:17').clearedAt, 30)
  assert.equal(nextEvents(nextEvents([], [item('reread:/a:3')], 1, 9), [item('reread:/b:3')], 2, 9).find(e => e.key === 'reread:/a:3').clearedAt, 2)
})

const sessionState = (more = {}) => ({ sessions: new Map(), trends: new Map(), events: new Map(), receivedAt: new Map(), picked: null, shown: null, whoFilter: null, flowView: { at: null, ms: 1 }, openAgents: new Set(), ...more })
const snap = (id, more = {}) => ({ ...fixture, session: { id, cwd: '/w' }, ...more })

test('a session already silent stays through a reconnect, a fresh one the server does not name goes', () => {
  let st = withSnapshot(sessionState(), 'dead', snap('dead'), 1000)
  st = withSnapshot(st, 'fresh', snap('fresh'), 100_000)
  st = withLive(st, [], 100_000)
  assert.deepEqual([...st.sessions.keys()], ['dead'])
  assert.equal(currentOf(st).session.id, 'dead')
})

test('with no signal, the words for busy say it was so', () => {
  const l = lastKnown(labelsOf(fixture))
  assert.equal(l.status.running, PAGE_EN.wasRunning)
  assert.equal(l.status.waiting, PAGE_EN.wasWaiting)
  assert.equal(l.page.running, PAGE_EN.runningThen)
  assert.equal(l.status.done, labelsOf(fixture).status.done)
})

test('subagent rows: ten, plus running ones and one opened from elsewhere; Show all lists every one', () => {
  const item = (id, status = 'done') => ({ kind: 'agent', line: { a: { id, status }, pips: {}, worst: 0 } })
  const items = Array.from({ length: 15 }, (_, i) => item(`a${i}`, i === 13 ? 'running' : 'done'))
  assert.deepEqual(shownItems(items, new Set(), false).map(x => x.line.a.id), [...items.slice(0, AGENT_ROWS), items[13]].map(x => x.line.a.id))
  assert.ok(shownItems(items, new Set(['a14']), false).some(x => x.line.a.id === 'a14'))
  assert.equal(shownItems(items, new Set(), true).length, 15)
})

test('an event kind comes from its key, and an unknown key is other', () => {
  assert.deepEqual(['check:test:1', 'ask:agent:a1', 'context:16', 'mcp', 'mem:staleRef:x', 'size:a.ts', 'brandnew:x', 'ctx'].map(kindOf), ['failures', 'waiting', 'context', 'context', 'memory', 'other', 'other', 'other'])
})

test('every event key prefix the hooks make has its filter kind; Other only for the ones meant there', () => {
  const OTHER = ['base', 'churn', 'clash', 'docs', 'habit', 'model', 'pace', 'peak', 'reread', 'secret', 'sink', 'size', 'spend', 'switches']
  const hooks = readdirSync(join(ROOT, 'hooks')).filter(f => f.endsWith('.ts')).map(f => readFileSync(join(ROOT, 'hooks', f), 'utf8')).join('\n')
  const prefixes = new Set([...hooks.matchAll(/key: (?:`(\w+):|'(\w+)', score)/g)].map(m => m[1] ?? m[2]))
  assert.ok(prefixes.has('check') && prefixes.has('mcp'), 'the key search found nothing; did the hooks change shape?')
  for (const prefix of prefixes) assert.equal(kindOf(`${prefix}:x`) === 'other', OTHER.includes(prefix), `${prefix}: map it in KIND_OF (web/src/events.ts) or add it to OTHER here`)
})

test('a subagent run is one row, its calls under it when unfolded', () => {
  const row = (key, at, more) => ({ key, at, who: 'w', what: key, result: 'ok', count: 1, isYou: false, isFailed: false, isRunning: false, ...more })
  const rows = [
    row('you', 1, { isYou: true }),
    row('start-a', 2, { agentId: 'a' }),
    row('a1', 3, { agentId: 'a', tool: 'Bash' }),
    row('b1', 4, { agentId: 'b', tool: 'Read', count: 2 }),
    row('a2', 5, { agentId: 'a', tool: 'Bash', isFailed: true }),
    row('main', 6, { tool: 'Edit' }),
  ]
  const folded = foldAgents(rows, new Set())
  assert.deepEqual(folded.map(r => r.key), ['you', 'start-a', 'run:b', 'main'])
  assert.deepEqual(folded[1].run, { calls: 2, failed: 1 })
  assert.equal(folded[1].isFailed, true)
  // The log's cap dropped b's start: its first call stands in, and counts every call.
  assert.equal(folded[1].what, '')
  assert.deepEqual([folded[2].tool, folded[2].run], [undefined, { calls: 2, failed: 0 }])
  const open = foldAgents(rows, new Set(['a']))
  assert.deepEqual(open.map(r => r.key), ['you', 'start-a', 'a1', 'a2', 'run:b', 'main'])
  assert.equal(open[2].isMember, true)
})

test('the flow keeps lanes with something in the window, main and running ones', () => {
  const lane = (id, from, to, more = {}) => ({ id, name: id, full: id, dot: 'done', from, to, isMain: false, isRunning: false, ...more })
  const lanes = [lane('main', 0, 100, { isMain: true }), lane('old', 0, 10), lane('edge', 10, 50), lane('live', 0, 5, { isRunning: true }), lane('later', 95, 99)]
  assert.deepEqual(lanesIn(lanes, { from: 50, to: 90 }).map(x => x.id), ['main', 'edge', 'live'])
})

test('a path reads as inside the project, a worktree as the project itself', () => {
  assert.equal(pathIn('/p/app/src/a.ts', '/p/app'), 'src/a.ts')
  assert.equal(pathIn('/p/app/.claude/worktrees/agent-1f2e/deploy/x.plist', '/p/app'), 'deploy/x.plist')
  assert.equal(pathIn('/tmp/claude-1000/s/scratchpad/compile.sh', '/p/app'), 's/scratchpad/compile.sh')
  assert.equal(pathIn('/p/app/src/a.ts', undefined), 'app/src/a.ts')
})

test('a session is silent only past the idle heartbeat and its margin', () => {
  const at = new Map([['fresh', 100_000], ['heartbeat', 70_000], ['edge', 55_000], ['gone', 54_999]])
  assert.deepEqual([...silentIds(at, 100_000)], ['gone'])
})

test('idle and silent sessions can be cleared, never the one on screen, and stay away until they work again', () => {
  const snap = (turnLive) => ({ v: 1, main: { turnLive }, active: [], agents: [] })
  const sessions = new Map([['shown', snap(false)], ['idle', snap(false)], ['busy', snap(true)], ['gone', snap(true)]])
  assert.deepEqual(quietIds(sessions, new Set(['gone']), 'shown'), ['idle', 'gone'])
  assert.equal(staysAway(snap(false), 0, true), true)
  assert.equal(staysAway(snap(true), 0, true), false)
  // Put away while silent, a session is back with its first report, idle or not.
  assert.equal(staysAway(snap(false), 0, false), false)
  assert.equal(staysAway(snap(true), 45_001, false), true)
})

test('the session on screen stays when another starts; leaving it resets what belonged to it', () => {
  let st = withSnapshot(sessionState(), 'a', snap('a'), 1)
  assert.equal(st.shown, 'a')
  st = { ...st, whoFilter: 'g1', openAgents: new Set(['g1']) }
  st = withSnapshot(st, 'b', snap('b'), 2)
  assert.equal(currentOf(st).session.id, 'a')
  assert.equal(st.whoFilter, 'g1')
  st = withoutSessions(st, id => id === 'a')
  assert.equal(currentOf(st).session.id, 'b')
  assert.deepEqual([st.shown, st.whoFilter, st.openAgents.size], ['b', null, 0])
  assert.equal(st.trends.has('a'), false)
  assert.equal(st.events.has('a'), false)
  assert.equal(st.receivedAt.has('a'), false)
})

test('a /clear gap keeps the filter out of the next session, and a picked session wins', () => {
  let st = withSnapshot(sessionState(), 'a', snap('a'), 1)
  st = { ...st, whoFilter: 'g1' }
  st = withoutSessions(st, () => true)
  assert.equal(currentOf(st), undefined)
  st = withSnapshot(st, 'n', snap('n'), 2)
  assert.deepEqual([st.shown, st.whoFilter], ['n', null])
  st = withSnapshot({ ...st, picked: 'p' }, 'p', snap('p'), 3)
  assert.equal(currentOf(st).session.id, 'p')
})

test('a reconnect that keeps the session keeps what belongs to it', () => {
  let st = withSnapshot(sessionState(), 'a', snap('a'), 1)
  st = withSnapshot({ ...st, whoFilter: 'g1' }, 'b', snap('b'), 1)
  const live = new Set(['a'])
  st = withoutSessions(st, id => !live.has(id))
  assert.deepEqual([st.shown, st.whoFilter, [...st.sessions.keys()]], ['a', 'g1', ['a']])
})

test('an unchanged log row skips its redraw; any change draws it', () => {
  const [row] = rowsOf2({ trace: [traced('a', 1)] })
  assert.equal(sameRow(row, { ...row, call: { ...row.call } }), true)
  for (const more of [{ result: 'failed' }, { count: 2 }, { ms: 99 }, { isRunning: true }, { what: 'x' }]) assert.equal(sameRow(row, { ...row, ...more }), false)
})

test('a page just opened shows the newest session, not whichever replays first', () => {
  let st = withLive(sessionState(), ['old', 'new'])
  assert.equal(st.shown, 'new')
  st = withSnapshot(st, 'old', snap('old'), 1)
  assert.equal(currentOf(st), undefined)
  st = withSnapshot(st, 'new', snap('new'), 2)
  assert.equal(currentOf(st).session.id, 'new')
  assert.equal(withLive(sessionState(), []).shown, null)
})

test('a finished turn\'s answer closes it in the log, after its calls; a live turn has none yet', () => {
  const turns = [{ startedAt: 10, wallMs: 50, prompt: 'fix it', answer: 'Fixed.\nDetails here' }, { startedAt: 100, wallMs: 5, prompt: 'next', answer: 'old', isLive: true }]
  const rows = rowsOf2({ turns, trace: [call('c1', MAIN, 20, { ms: 1 })] })
  assert.deepEqual(rows.map(r => [r.key, r.what]), [['you:10', 'fix it'], ['call:c1', 'c1'], ['answer:10', 'Fixed.'], ['you:100', 'next']])
  assert.equal(rows[2].answer, 'Fixed.\nDetails here')
  assert.equal(rows[2].who, 'Claude')
})

test('a message draws from the sender\'s lane to the agent it names, by name or id; an unknown name draws nothing', () => {
  const agents = [agent('a1', { name: 'scout', startedAt: 5 }), agent('a2', { startedAt: 6 })]
  const trace = [call('m1', MAIN, 20, { tool: 'SendMessage', to: 'scout' }), call('m2', 'x', 30, { tool: 'SendMessage', to: 'a1', agentId: 'a2' }), call('m3', MAIN, 40, { tool: 'SendMessage', to: 'nobody' })]
  const { arcs } = flowOf(flowInput({ agents, trace }), MAIN, 100, OPEN)
  assert.deepEqual(arcs.filter(a => a.kind === 'message').map(a => [a.fromLane, a.toLane, a.fromAt]), [['main', 'a1', 20], ['a2', 'a1', 30]])
})

test('an MCP server\'s tools share one filter value; other tools keep their name', () => {
  assert.equal(toolGroup('mcp__github__get_issue'), 'mcp github')
  assert.equal(toolGroup('mcp__plugin_context-mode_context-mode__ctx_search'), 'mcp plugin_context-mode_context-mode')
  assert.equal(toolGroup('Bash'), 'Bash')
})

test('events kept in the browser come back per session, malformed ones left out, ten sessions at most', () => {
  const ev = { key: 'ask:1', tag: 'Approval', text: 'Bash ls', isUrgent: true, at: 5 }
  let raw = keepEvents(null, 's1', [ev, { ...ev, key: 'check:x', clearedAt: 9 }], 10)
  assert.deepEqual(keptEvents(raw, 's1'), [ev, { ...ev, key: 'check:x', clearedAt: 9 }])
  assert.deepEqual(keptEvents(raw, 's2'), [])
  // A cleared machine-wide event lives only here, so its word must survive a reload.
  const wide = { ...ev, key: 'mcp', clearedAt: 9, scope: 'Environment' }
  assert.deepEqual(keptEvents(keepEvents(null, 's3', [wide], 10), 's3'), [wide])
  assert.deepEqual(keptEvents('{"s3":[{"key":"k","tag":"t","text":"x","at":1,"scope":7}]}', 's3'), [])
  assert.deepEqual(keptEvents('{"s1":[{"key":1},null]}', 's1'), [])
  assert.deepEqual(keptEvents('not json', 's1'), [])
  for (let i = 2; i <= 12; i += 1) raw = keepEvents(raw, `s${i}`, [ev], 10)
  assert.deepEqual(Object.keys(JSON.parse(raw)), ['s3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11', 's12'])
  // A session already kept moves to the newest place.
  assert.equal(Object.keys(JSON.parse(keepEvents(raw, 's3', [], 10))).at(-1), 's3')
  // An event still open after a reload keeps the time it first showed.
  assert.equal(nextEvents(keptEvents(keepEvents(null, 's', [ev], 10), 's'), [ev], 500, 100)[0].at, 5)
})

test('a plan-context or long-turn item whose number grows is the same item, not a cleared one and a new one', () => {
  const at50 = { key: 'ctxplan:10', tag: 't', text: '50%', isUrgent: false }
  const at55 = { key: 'ctxplan:11', tag: 't', text: '55%', isUrgent: false }
  const feed = nextEvents(nextEvents([], [at50], 100, 10), [at55], 200, 10)
  assert.deepEqual(feed.map(e => [e.key, e.at, e.clearedAt]), [['ctxplan:11', 100, undefined]])
  const long = nextEvents(nextEvents([], [{ ...at50, key: 'long:3' }], 100, 10), [{ ...at50, key: 'long:4' }], 200, 10)
  assert.deepEqual(long.map(e => e.key), ['long:4'])
})


test('a Kiro Crew chat finds its session by slot, the one with the latest turn when it was resumed', () => {
  const at = (id, slot, startedAt) => [id, { session: { id, cwd: '/w', slot }, turns: startedAt ? [{ startedAt }] : [] }]
  const sessions = new Map([at('old', 'chat-1', 100), at('new', 'chat-1', 200), at('other', 'chat-2', 300), at('claude', undefined, 400)])
  assert.equal(sessionOfSlot(sessions, 'chat-1'), 'new')
  assert.equal(sessionOfSlot(sessions, 'chat-2'), 'other')
  assert.equal(sessionOfSlot(sessions, 'chat-9'), undefined)
  assert.equal(sessionOfSlot(sessions, ''), undefined)
  // Resumed: the new session has no turn yet and is still the chat now.
  assert.equal(sessionOfSlot(new Map([...sessions, at('resumed', 'chat-1')]), 'chat-1'), 'resumed')
})

test('the label-or-raw text of a call comes from callText, not from a copy of the fallback', () => {
  // A search string joins the label and the raw text (`label ?? ''`): that is no fallback.
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(join(dir, e.name))) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []))
  const copies = [join(ROOT, 'hooks'), join(ROOT, 'web', 'src')].flatMap(walk).flatMap(f => readFileSync(f, 'utf8').split('\n').flatMap((line, i) => (/label \?\? (?!'')[^\n]{0,24}what/.test(line) && !line.includes('export const callText') ? [`${f.slice(ROOT.length + 1)}:${i + 1}`] : [])))
  assert.deepEqual(copies, [])
})

test('a view pointer reads the snapshot, escapes and all, and finds nothing outside it', () => {
  const s = { usage: { usd: 1.5 }, active: [{ what: 'ls' }], 'a/b': { '~x': 3 } }
  assert.equal(pick(s, '/usage/usd'), 1.5)
  assert.equal(pick(s, '/active/0/what'), 'ls')
  assert.equal(pick(s, '/a~1b/~0x'), 3)
  assert.equal(pick(s, '/usage/missing'), undefined)
  assert.equal(pick(s, '/active/0/what/length'), undefined)
  assert.equal(pick(s, '/constructor'), undefined)
  assert.equal(pick(s, 'usage'), undefined)
  assert.equal(pick(s, ''), s)
})

test('a view value takes its format, and what is no value shows a dash', () => {
  assert.equal(formatValue(1.234, 'usd'), '$1.23')
  assert.equal(formatValue(12_500, 'count'), '12.5K')
  assert.equal(formatValue([1, 2, 3], 'count'), '3')
  assert.equal(formatValue(65_000, 'dur'), '1m 5s')
  assert.equal(formatValue(240, 'dur'), '240 ms')
  assert.equal(formatValue(41.6, 'pct'), '42%')
  assert.equal(formatValue('main', undefined), 'main')
  assert.equal(formatValue(undefined, 'usd'), '—')
  assert.equal(formatValue({ a: 1 }, undefined), '—')
})

test('a view keeps what is in the catalog and drops the rest', () => {
  const view = shapeView({
    title: 'Cost',
    theme: { dark: { '--signal': '#f97316', '--accent': '#fff', '--bad': 'red;}body{display:none', '--good': 'url(x)' }, light: { '--signal': 'rgb(194 65 12 / .9)' } },
    sections: [
      { id: 'overview' },
      { id: 'cost', label: 'Cost', blocks: [{ type: 'Row', children: [{ type: 'Stat', label: 'Spend', value: '/usage/usd', format: 'usd' }, { type: 'Stat', label: 'x', value: 'usage' }, { type: 'Html', html: '<b>' }] }, { panel: 'Calls' }, { panel: 'Shell' }] },
      { id: 'cost', label: 'again' },
      { id: 'Bad Id' },
      { id: 'log', hidden: true },
    ],
  })
  assert.deepEqual(view.theme, { dark: { '--signal': '#f97316' }, light: { '--signal': 'rgb(194 65 12 / .9)' } })
  assert.deepEqual(view.sections.map(s => s.id), ['overview', 'cost', 'log'])
  assert.deepEqual(view.sections[1].blocks, [{ type: 'Row', children: [{ type: 'Stat', label: 'Spend', value: '/usage/usd', format: 'usd' }] }, { panel: 'Calls' }])
  let deep = { type: 'Text', text: 'end' }
  for (let i = 0; i < 10; i += 1) deep = { type: 'Column', children: [deep] }
  const depth = b => (b.children ? 1 + Math.max(0, ...b.children.map(depth)) : 1)
  assert.ok(depth(shapeView({ sections: [{ id: 'x', blocks: [deep] }] }).sections[0].blocks[0]) <= 6)
  assert.deepEqual(shapeView('nope'), { sections: [] })
})

test('a view orders the sections, hides what it says, and keeps what it leaves out', () => {
  const builtIn = ['overview', 'calls', 'verification', 'agents', 'files', 'log'].map(id => ({ id, label: id }))
  const view = shapeView({ sections: [{ id: 'cost', label: 'Cost', blocks: [{ panel: 'Calls' }] }, { id: 'files', label: 'Changed' }, { id: 'log', hidden: true }, { id: 'empty' }] })
  const sections = orderSections(builtIn, view, (id, label) => ({ id, label, custom: true }))
  assert.deepEqual(sections.map(s => [s.id, s.label]), [['cost', 'Cost'], ['files', 'Changed'], ['overview', 'overview'], ['calls', 'calls'], ['verification', 'verification'], ['agents', 'agents']])
  assert.deepEqual(sections[0].blocks, [{ panel: 'Calls' }])
  assert.equal(sections[0].custom, true)
  assert.deepEqual(orderSections(builtIn, undefined, () => ({})), builtIn)
})

test('a view\'s colours use the page\'s selectors, so the system theme still applies', () => {
  assert.equal(themeCss(undefined), '')
  assert.equal(themeCss({ light: { '--signal': '#c2410c' }, dark: { '--signal': '#f97316' } }), ':root{--signal:#c2410c}\n@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){--signal:#f97316}}\n:root[data-theme="dark"]{--signal:#f97316}')
  const css = readFileSync(join(ROOT, 'web/src/theme.css'), 'utf8')
  for (const sel of [':root:not([data-theme="light"])', ':root[data-theme="dark"]']) assert.ok(css.includes(sel), sel)
  const colours = [...new Set([...css.slice(0, css.indexOf('@theme')).matchAll(/^\s*(--[a-z0-9-]+):\s*([^;]+);/gm)].filter(m => !/shadow/.test(m[1])).map(m => m[1]))]
  assert.deepEqual([...TOKENS].sort(), colours.sort())
})

test('the chosen view is the named file, checked; none for the default or a broken file', () => {
  const list = { views: [{ name: 'cost', view: { sections: [{ id: 'log', hidden: true }] } }, { name: 'bad', error: 'bad JSON' }], active: '' }
  assert.deepEqual(viewOf(list, 'cost').sections, [{ id: 'log', hidden: true }])
  assert.equal(viewOf(list, ''), undefined)
  assert.equal(viewOf(list, 'bad'), undefined)
  assert.equal(viewOf(list, 'gone'), undefined)
})

const AGENTS = { agents: [{ model: 'haiku', usd: 0.1, tools: 9, status: 'done' }, { model: 'opus', usd: 0.4, tools: 2, status: 'done' }, { model: 'haiku', usd: 0.3, tools: 1, status: 'running' }, { model: 'opus', tools: 5, status: 'done' }], edits: { 'a.ts': 4, 'b.ts': 1 } }

test('a view table filters, groups, folds, sorts and cuts its rows', () => {
  const cols = [{ label: 'Model', field: '/model' }, { label: 'Cost', field: '/usd' }]
  assert.deepEqual(queryRows(AGENTS, { rows: '/agents' }, cols), [['haiku', 0.1], ['opus', 0.4], ['haiku', 0.3], ['opus', undefined]])
  // What has no value goes last either way.
  assert.deepEqual(queryRows(AGENTS, { rows: '/agents', sort: 'Cost', desc: true, max: 3 }, cols).map(r => r[1]), [0.4, 0.3, 0.1])
  assert.deepEqual(queryRows(AGENTS, { rows: '/agents', sort: '/usd' }, cols).map(r => r[1]), [0.1, 0.3, 0.4, undefined])
  assert.deepEqual(queryRows(AGENTS, { rows: '/agents', where: [{ field: '/status', is: 'done' }, { field: '/tools', above: 2 }] }, cols).map(r => r[0]), ['haiku', 'opus'])
  assert.deepEqual(queryRows(AGENTS, { rows: '/agents', where: [{ field: '/status', not: 'done' }] }, cols).length, 1)
  assert.deepEqual(queryRows(AGENTS, { rows: '/agents', where: [{ field: '/usd', below: 0.2 }] }, cols).length, 1)
  const grouped = queryRows(AGENTS, { rows: '/agents', group: '/model', sort: 'Cost', desc: true }, [{ label: 'Model' }, { label: 'n', field: '/count' }, { label: 'Cost', field: '/usd', agg: 'sum' }, { label: 'Most', field: '/tools', agg: 'max' }])
  assert.deepEqual(grouped, [['haiku', 2, 0.4, 9], ['opus', 2, 0.4, 5]])
  // Numbers that only round alike are groups of their own.
  assert.equal(queryRows({ list: [{ n: 0.004 }, { n: 0.001 }] }, { rows: '/list', group: '/n' }, [{ label: 'n' }]).length, 2)
  // Rows with no value keep their order among themselves.
  assert.deepEqual(queryRows({ list: [{ id: 'a' }, { id: 'b', n: 1 }, { id: 'c' }] }, { rows: '/list', sort: '/n', desc: true }, [{ label: 'id', field: '/id' }]), [['b'], ['a'], ['c']])
  // A record reads as key and value rows.
  assert.deepEqual(queryRows(AGENTS, { rows: '/edits', sort: '/value', desc: true }, [{ label: 'File', field: '/key' }, { label: 'Edits', field: '/value' }]), [['a.ts', 4], ['b.ts', 1]])
  assert.deepEqual(queryRows(AGENTS, { rows: '/missing' }, cols), [])
})

test('a view number folds a list, and takes its colour from the thresholds', () => {
  assert.equal(fold(AGENTS.agents, '/usd', 'sum'), 0.8)
  assert.equal(fold(AGENTS.agents, '/usd', 'avg').toFixed(3), '0.267')
  assert.equal(fold(AGENTS.agents, '/usd', 'min'), 0.1)
  assert.equal(fold(AGENTS.agents, '/usd', 'max'), 0.4)
  assert.equal(fold(AGENTS.agents, undefined, 'count'), 4)
  assert.equal(fold([], '/usd', 'sum'), 0)
  assert.equal(fold([], '/usd', 'max'), undefined)
  assert.equal(statValue(AGENTS, { value: '/agents', field: '/usd', agg: 'sum' }), 0.8)
  assert.equal(statValue(AGENTS, { value: '/agents', agg: 'count', where: [{ field: '/status', is: 'running' }] }), 1)
  assert.equal(statValue(AGENTS, { value: '/agents/0/usd' }), 0.1)
  assert.equal(statValue(AGENTS, { value: '/edits', agg: 'count' }), 2)
  assert.equal(toneOf(3, { warnAt: 1, badAt: 5 }), 'warn')
  assert.equal(toneOf(5, { warnAt: 1, badAt: 5 }), 'bad')
  assert.equal(toneOf(0, { warnAt: 1 }), 'good')
  assert.equal(toneOf(85, { format: 'pct' }), 'bad')
  assert.equal(toneOf(85, {}), '')
  assert.equal(toneOf(undefined, { badAt: 1 }), '')
  assert.equal(formatValue(0.26666, undefined), '0.27')
  assert.match(formatValue(Date.now(), 'time'), /^\d\d:\d\d$/)
  // Another day's time says which day.
  assert.match(formatValue(1793802950000, 'time'), /^\d\d \w{3} \d\d:\d\d$/)
  assert.equal(formatValue(0.004, undefined), '0.004')
  assert.equal(formatValue(1234.5678, undefined), '1234.57')
  // Past its top a dial stands at the end, and below nothing at the start.
  assert.equal(pctOf(30, 20), 100)
  assert.equal(pctOf(-5, 20), 0)
  assert.equal(pctOf(5, 20), 25)
  assert.equal(pctOf(undefined, 20), undefined)
})

test('view bars are name and value rows, largest first', () => {
  assert.deepEqual(barRows(AGENTS, { type: 'Bars', label: '', rows: '/edits' }), [['a.ts', 4], ['b.ts', 1]])
  assert.deepEqual(barRows(AGENTS, { type: 'Bars', label: '', rows: '/agents', group: '/model', value: '/tools', agg: 'sum' }), [['haiku', 10], ['opus', 7]])
  assert.deepEqual(barRows(AGENTS, { type: 'Bars', label: '', rows: '/agents', group: '/status' }), [['done', 3], ['running', 1]])
  // A grouped bar goes by its group: a `name` meant for the rows finds nothing in a group.
  assert.deepEqual(barRows(AGENTS, { type: 'Bars', label: '', rows: '/agents', group: '/status', name: '/model' }), [['done', 3], ['running', 1]])
  assert.deepEqual(barRows(AGENTS, { type: 'Bars', label: '', rows: '/agents', name: '/model', value: '/usd', max: 1 }), [['opus', 0.4]])
})

test('a view keeps the new blocks as the file wrote them, and notes each thing it leaves out', () => {
  const view = shapeView({
    theme: { dark: { '--signal': '#f97316', '--accent': '#fff' } },
    sections: [
      { id: 'x', label: 'X', blocks: [
        { type: 'Table', label: 'T', rows: '/agents', group: '/model', sort: 'Cost', desc: true, max: 500, where: [{ field: '/status', is: 'done' }, { field: 'status' }], columns: [{ label: 'Model' }, { label: 'Cost', field: '/usd', agg: 'sum', format: 'usd' }, { label: 'Bad', agg: 'median', format: 'money' }] },
        { type: 'Bars', label: 'B', rows: '/edits', format: 'count' },
        { type: 'Gauge', label: 'G', value: '/usage/ctxPct', warnAt: 50, badAt: 'x' },
        { type: 'Meter', label: 'M', value: '/usage/usd', max: 20 },
        { type: 'Stat', label: 'S', value: '/agents', field: '/usd', agg: 'sum', foot: 'all agents', badAt: 5 },
        { type: 'Table', label: 'no columns', rows: '/agents' },
        { type: 'Table', label: 'no rows', columns: [{ label: 'a' }] },
        { type: 'Chart' },
        { panel: 'Shell' },
        { type: 'Stat', label: 'no pointer' },
      ] },
      { id: 'nothing' },
      { id: 'Bad Id' },
    ],
  })
  assert.deepEqual(view.sections[0].blocks, [
    { type: 'Table', label: 'T', columns: [{ label: 'Model' }, { label: 'Cost', field: '/usd', agg: 'sum', format: 'usd' }, { label: 'Bad' }], rows: '/agents', where: [{ field: '/status', is: 'done' }], group: '/model', sort: 'Cost', desc: true, max: 50 },
    { type: 'Bars', label: 'B', format: 'count', rows: '/edits' },
    { type: 'Gauge', label: 'G', value: '/usage/ctxPct', warnAt: 50 },
    { type: 'Meter', label: 'M', value: '/usage/usd', max: 20 },
    { type: 'Stat', label: 'S', value: '/agents', field: '/usd', agg: 'sum', foot: 'all agents', badAt: 5 },
  ])
  assert.deepEqual(view.notes, [
    { at: 'x/blocks/5', kind: 'pointer', detail: 'columns' },
    { at: 'x/blocks/6', kind: 'pointer', detail: 'rows' },
    { at: 'x/blocks/7', kind: 'block', detail: 'Chart' },
    { at: 'x/blocks/8', kind: 'panel', detail: 'Shell' },
    { at: 'x/blocks/9', kind: 'pointer', detail: 'value' },
    { at: 'sections/1', kind: 'section', detail: 'nothing' },
    { at: 'sections/2', kind: 'section', detail: 'Bad Id' },
    { at: 'theme/dark', kind: 'colour', detail: '--accent' },
  ])
  // A view with nothing wrong carries no notes at all.
  assert.equal(shapeView({ sections: [{ id: 'log', hidden: true }] }).notes, undefined)
  assert.equal(shapeView({ sections: [{ id: 'x', blocks: Array.from({ length: 30 }, () => ({ type: 'Text', text: 'a' })) }] }).notes[0].kind, 'limit')
})

test('a view pointer that finds nothing in the session is named, a field only when there are rows to check', () => {
  const view = shapeView({ sections: [{ id: 'x', blocks: [
    { type: 'Stat', label: 'a', value: '/usage/cost' },
    { type: 'Row', children: [{ type: 'Table', label: 'b', rows: '/agents', columns: [{ label: 'Cost', field: '/cost' }, { label: 'Model', field: '/model' }] }] },
    { type: 'Table', label: 'c', rows: '/agents', group: '/model', columns: [{ label: 'Model', field: '/key' }, { label: 'Sum', field: '/price', agg: 'sum' }] },
    { type: 'Bars', label: 'd', rows: '/none' },
    { type: 'Sparkline', label: 'e', points: '/empty', field: '/ms' },
    { type: 'Stat', label: 'f', value: '/agents', field: '/usd', agg: 'sum' },
  ] }] })
  assert.deepEqual(unresolved(view, { ...AGENTS, empty: [] }), [
    { at: 'x/Stat a', kind: 'empty', detail: '/usage/cost' },
    { at: 'x/Table b', kind: 'empty', detail: '/cost' },
    { at: 'x/Table c', kind: 'empty', detail: '/price' },
    { at: 'x/Bars d', kind: 'empty', detail: '/none' },
  ])
})

test('the notes are what the file got wrong and what finds nothing; a view that comes with the mod is not held to a session without the data', () => {
  const view = shapeView({ sections: [{ id: 'x', blocks: [{ type: 'Chart' }, { type: 'Gauge', label: 'Context', value: '/usage/ctxPct' }] }] })
  assert.deepEqual(notesOf(view, { usage: {} }, false).map(n => n.kind), ['block', 'empty'])
  assert.deepEqual(notesOf(view, { usage: {} }, true).map(n => n.kind), ['block'])
  assert.deepEqual(notesOf(undefined, {}, false), [])
  assert.deepEqual(notesOf(view, undefined, false), [])
})

test('the views that come with the mod leave nothing out and find all they point at in the sample session', () => {
  const dir = join(ROOT, 'server/views')
  const names = readdirSync(dir).filter(f => f.endsWith('.json'))
  assert.deepEqual(names.sort(), ['cost.json', 'quality.json', 'speed.json'])
  for (const name of names) {
    const view = shapeView(JSON.parse(readFileSync(join(dir, name), 'utf8')))
    assert.equal(view.notes, undefined, name)
    assert.deepEqual(unresolved(view, fixture), [], name)
    assert.ok(view.title, name)
    // Each panel once: a view that draws a panel hides the section it came from.
    const panels = JSON.stringify(view).match(/"panel":"\w+"/g) ?? []
    assert.equal(new Set(panels).size, panels.length, name)
  }
})

test('the page\'s own sections are the ones a view may name without blocks', () => {
  const nav = readFileSync(join(ROOT, 'web/src/Nav.tsx'), 'utf8')
  assert.deepEqual([...nav.slice(nav.indexOf('orderSections<Section>(['), nav.indexOf('], view,')).matchAll(/id: '([a-z]+)'/g)].map(m => m[1]), [...BUILT_IN])
})

test('the attention score is calm below 30, worth a look below 60, then needs the person', () => {
  assert.deepEqual([undefined, 0, 29, 30, 59, 60, 100].map(attentionTone), ['', 'good', 'good', 'warn', 'warn', 'bad', 'bad'])
})

test('the session card holds the gate verdict and numbers, and leaves out what is empty', () => {
  const card = cardOf(fixture, PAGE_EN)
  assert.equal(card.headline, PAGE_EN.gateSent)
  assert.equal(card.isGood, false)
  assert.deepEqual(card.rows.map(r => r.value), ['7', '13', '4', '1/2', '$8.42', '50%'])
  const bare = cardOf({ ...fixture, agents: [], checks: [], gate: null, usage: { rate: [], usd: 0 } }, PAGE_EN)
  assert.equal(bare.headline, undefined)
  assert.deepEqual(bare.rows.map(r => r.label), [PAGE_EN.turns, PAGE_EN.files])
})

test('the page of all sessions puts who waits first, then who works, and names the first wait on top', async () => {
  const { fleetOf } = await import('../../web/src/fleet.ts')
  const at = fixture.now
  const with_ = (id, cwd, more) => [id, { ...fixture, session: { id, cwd }, ...more }]
  const idle = { active: [], agents: [], focus: [], main: { ...fixture.main, turnLive: false }, usage: { ...fixture.usage, usd: 1 } }
  const asking = { ...idle, active: [{ id: 'c1', who: 'main session', tool: 'Bash', what: 'npm publish', startedAt: at - 90_000, isAsking: true }], usage: { ...fixture.usage, usd: 3 } }
  const sessions = new Map([
    with_('a', '/home/dev/working', {}),
    with_('b', '/home/dev/resting', idle),
    with_('c', '/home/dev/asking', asking),
    with_('d', '/home/dev/gone', idle),
    ['e', { v: 0, session: { id: 'e', cwd: '/home/dev/old' } }],
  ])
  const f = fleetOf(sessions, new Set(['d']))
  assert.deepEqual(f.rows.map(r => [r.id, r.state]), [['c', 'waiting'], ['a', 'active'], ['b', 'idle'], ['e', 'idle'], ['d', 'silent']])
  assert.deepEqual(f.counts, { waiting: 1, active: 1, idle: 2, silent: 1 })
  assert.equal(f.rows[0].doing, 'Bash npm publish')
  assert.equal(f.longestWaitMs, 90_000)
  assert.equal(f.usd, 8.42 + 1 + 3 + 1)
  assert.equal(f.quotaPct, 12)
  assert.equal(f.head.kind, 'waits')
  assert.equal(f.head.row.id, 'c')
  assert.equal(f.rows.find(r => r.id === 'e').isOld, true)
  // The fixture's first focus item is urgent: it shows on the session's row.
  assert.equal(f.rows.find(r => r.id === 'a').urgent, 1)

  // With nobody waiting, an urgent item is the headline; with none either, the working count.
  assert.equal(fleetOf(new Map([with_('a', '/x', {})]), new Set()).head.kind, 'look')
  assert.equal(fleetOf(new Map([with_('a', '/x', { focus: [] })]), new Set()).head.kind, 'working')
  assert.equal(fleetOf(new Map([with_('b', '/y', idle)]), new Set()).head.kind, 'idle')

})

test('the map of all sessions draws nearer who needs you, keeps each bearing, and points to who waits first', async () => {
  const { fleetOf, contactsOf, needOf, projectOf, rateOf, tickerOf } = await import('../../web/src/fleet.ts')
  // A worktree is its project's; a Windows path too.
  assert.equal(projectOf('/home/dev/app/.claude/worktrees/feat-x'), 'app')
  assert.equal(projectOf('D:\\work\\api\\'), 'api')
  assert.equal(projectOf(undefined), '?')

  // Waiting comes closest, and closer the longer it waits; then an urgent item, work, idle; silent stays on the rim.
  const row = (id, state, more = {}) => ({ id, state, urgent: 0, ...more })
  const needs = [row('w', 'waiting', { waitMs: 300_000 }), row('v', 'waiting', { waitMs: 0 }), row('u', 'active', { urgent: 1 }), row('a', 'active'), row('i', 'idle'), row('s', 'silent')].map(needOf)
  assert.deepEqual([...needs].sort((x, y) => y - x), needs)
  const placed = contactsOf([row('w', 'waiting', { waitMs: 300_000 }), row('a', 'active'), row('i', 'idle'), row('s', 'silent')])
  const r = id => placed.find(c => c.id === id).r
  assert.ok(r('w') < r('a') && r('a') < r('i') && r('i') < r('s') && r('s') <= 0.97)
  // A bearing follows the id: another session that joins on another ring moves no one.
  const before = contactsOf([row('x1', 'active'), row('x2', 'idle')])
  const after = contactsOf([row('x1', 'active'), row('x2', 'idle'), row('x3', 'waiting')])
  for (const c of before) assert.equal(after.find(x => x.id === c.id).angle, c.angle)
  // Two on one ring keep apart.
  const crowd = contactsOf(Array.from({ length: 6 }, (_, i) => row(`c${i}`, 'active')))
  for (const c of crowd) for (const d of crowd) if (c !== d) assert.ok(Math.abs(Math.atan2(Math.sin(c.angle - d.angle), Math.cos(c.angle - d.angle))) > 0.2, `${c.id} ${d.id}`)

  // The spend rate counts each session's own growth: one that joins brings no spend.
  const s = (at, usd, waiting = 0) => ({ at, usd, waiting })
  assert.equal(rateOf([s(0, { a: 1 }), s(10_000, { a: 1.5 })]), undefined)
  assert.equal(rateOf([s(0, { a: 1 }), s(30_000, { a: 1.5, b: 40 })]), 1)

  // The tour: who waits, then who needs a look; the silent are left out.
  const at = fixture.now
  const idle = { active: [], agents: [], focus: [], main: { ...fixture.main, turnLive: false } }
  const asking = { ...idle, active: [{ id: 'c1', who: 'main session', tool: 'Bash', what: 'npm publish', startedAt: at - 1000, isAsking: true }] }
  const sessions = new Map([
    ['a', { ...fixture, session: { id: 'a', cwd: '/x/look' } }],
    ['b', { ...fixture, ...asking, session: { id: 'b', cwd: '/x/asks' } }],
    ['c', { ...fixture, session: { id: 'c', cwd: '/x/gone' } }],
  ])
  const f = fleetOf(sessions, new Set(['c']))
  assert.deepEqual(f.stops.map(x => [x.row.id, x.kind]), [['b', 'waits'], ['a', 'look']])
  assert.equal(f.rows.find(r => r.id === 'b').project, 'asks')

  // The ticker: the newest open items, with the session's name; cleared and old ones stay out.
  const events = new Map([['a', [
    { key: 'check:1', tag: 'Tests', text: 'npm test failed', isUrgent: true, at: at - 1000 },
    { key: 'ask:2', tag: 'Ask', text: 'approve', isUrgent: true, at: at - 500 },
    { key: 'slow:3', tag: 'Slow', text: 'old', at: at - 3_600_000 },
    { key: 'big:4', tag: 'Big', text: 'gone', at: at - 100, clearedAt: at },
  ]]])
  const ticker = tickerOf(f.rows, events, at)
  assert.deepEqual(ticker.map(t => t.tone), ['warn', 'bad'])
  assert.equal(ticker[1].text, 'npm test failed')
  assert.equal(ticker[1].who, 'look · a')
  assert.equal(new Set(ticker.map(t => t.key)).size, 2)
})

test('the right column of all sessions says where the work goes, calls a minute, and whether it is busy', async () => {
  const { kindOfTool, mixOf, activityOf, paceWord } = await import('../../web/src/fleet.ts')
  assert.deepEqual(['Bash', 'Edit', 'Grep', 'Agent', 'WebSearch', 'mcp__gh__x', 'TodoWrite'].map(kindOfTool), ['shell', 'edit', 'read', 'agent', 'web', 'mcp', 'other'])
  const now = fixture.now
  const call = (id, at, tool, more = {}) => ({ id, at, who: 'main session', tool, what: '', ...more })
  const with_ = (id, trace) => [id, { ...fixture, session: { id, cwd: `/x/${id}` }, trace }]
  const sessions = new Map([
    with_('a', [call('1', now - 30_000, 'Bash', { isFailed: true }), call('2', now - 90_000, 'Edit'), call('3', now - 11 * 60_000, 'Read')]),
    with_('b', [call('4', now - 20_000, 'Bash', { agentId: 'x' }), call('5', now - 5000, 'Read')]),
    with_('c', [call('6', now - 1000, 'Bash')]),
  ])
  // A silent session counts for nothing; the 11-minute-old call is out of the window.
  const mix = mixOf(sessions, new Set(['c']), now)
  assert.equal(mix.calls, 4)
  assert.deepEqual(mix.parts.map(x => [x.kind, x.n]), [['shell', 2], ['edit', 1], ['read', 1]])
  assert.equal(mix.failed, 1)
  assert.equal(mix.sessions, 2)
  assert.equal(mix.agentPct, 25)

  const act = activityOf(sessions, new Set(), now, 3)
  assert.deepEqual(act.calls, [0, 1, 4])
  assert.deepEqual(act.failed, [0, 0, 1])
  // The minute under way is left out; the last full one against the ones before it.
  assert.equal(paceWord([2, 2, 2, 9, 0]), 'busy')
  assert.equal(paceWord([4, 4, 4, 1, 50]), 'quiet')
  assert.equal(paceWord([4, 4, 4, 4, 0]), 'normal')
  assert.equal(paceWord([0, 0, 3, 0]), undefined)
})

test('the flow map draws a route from each session to each kind of tool it used lately', async () => {
  const { routesOf } = await import('../../web/src/fleet.ts')
  const now = fixture.now
  const call = (id, at, tool, more = {}) => ({ id, at, who: 'main session', tool, what: '', ...more })
  const sessions = new Map([
    ['b', { ...fixture, session: { id: 'b', cwd: '/x/b' }, trace: [call('1', now - 5000, 'Bash'), call('2', now - 2000, 'Bash', { isFailed: true }), call('3', now - 20 * 60_000, 'Edit')] }],
    ['a', { ...fixture, session: { id: 'a', cwd: '/x/a' }, trace: [call('4', now - 1000, 'Grep'), call('5', now - 3000, 'Edit')] }],
    ['c', { ...fixture, session: { id: 'c', cwd: '/x/c' }, trace: [call('6', now - 1000, 'Bash')] }],
  ])
  const routes = routesOf(sessions, new Set(['c']), now)
  assert.deepEqual(routes.map(r => [r.session, r.kind, r.n, r.failed]), [['a', 'edit', 1, 0], ['a', 'read', 1, 0], ['b', 'shell', 2, 1]])
  assert.equal(routes[2].lastAt, now - 2000)
})

test('the sound of all sessions: a note per new call by kind, cues when a session waits, needs a look or finishes, a quiet start', async () => {
  const { cuesOf, newHeard, humOf, NOTE, MAX_NOTES } = await import('../../web/src/sound.ts')
  const now = fixture.now
  const call = (id, at, tool, more = {}) => ({ id, at, who: 'main session', tool, what: '', ...more })
  const snap = (id, trace) => [id, { ...fixture, session: { id, cwd: `/x/${id}` }, trace }]
  const heard = newHeard()
  // The first snapshot of a session plays nothing, so opening the page is quiet.
  assert.deepEqual(cuesOf(heard, new Map([snap('a', [call('1', now - 3000, 'Bash')])]), new Set(), new Map([['a', 'work']])), [])
  const next = new Map([snap('a', [call('1', now - 3000, 'Bash'), call('3', now - 1000, 'Grep'), call('2', now - 2000, 'Edit', { isFailed: true, agentId: 'x' })])])
  const cues = cuesOf(heard, next, new Set(), new Map([['a', 'wait']]))
  assert.deepEqual(cues.map(c => c.type === 'call' ? [c.kind, c.isFailed, c.isAgent] : c.type), [['edit', true, true], ['read', false, false], 'wait'])
  // Nothing new, nothing played; finishing work plays its chord; an urgent item its tone.
  assert.deepEqual(cuesOf(heard, next, new Set(), new Map([['a', 'wait']])), [])
  assert.deepEqual(cuesOf(heard, next, new Set(), new Map([['a', 'work']])), [])
  assert.deepEqual(cuesOf(heard, next, new Set(), new Map([['a', 'idle']])).map(c => c.type), ['done'])
  assert.deepEqual(cuesOf(heard, next, new Set(), new Map([['a', 'look']])).map(c => c.type), ['look'])
  // A burst keeps only the newest notes.
  const many = Array.from({ length: 40 }, (_, i) => call(`m${i}`, now - 40_000 + i * 1000, 'Read'))
  assert.equal(cuesOf(heard, new Map([snap('a', [...next.get('a').trace, ...many])]), new Set(), new Map([['a', 'look']])).length, MAX_NOTES)
  // Each kind its own note; the hum is silent with no calls and grows with them.
  assert.equal(new Set(Object.values(NOTE)).size, Object.keys(NOTE).length)
  assert.equal(humOf(0).gain, 0)
  assert.ok(humOf(60).gain > humOf(10).gain && humOf(60).cutoff > humOf(10).cutoff)
})

const to = (kind, name) => ({ dest: [{ kind, ...(name ? { name } : {}), source: 'command' }] })

test('calls group by the system they reached, the latest first', () => {
  const trace = [
    call('a', MAIN, 1, { ms: 5, ...to('ssh', 'web2') }),
    call('b', 'Explore', 2, { ms: 5, agentId: 'x1', isFailed: true, ...to('ssh', 'web2') }),
    call('c', MAIN, 3, to('db')),
    call('d', MAIN, 4, { ms: 5 }),
  ]
  const m = destMapOf({ trace, active: [{ id: 'c' }] })
  assert.deepEqual(m.rows.map(r => [r.kind, r.name, r.n, r.failed, r.isLastFailed, r.isRunning]), [
    ['db', undefined, 1, 0, false, true],
    ['ssh', 'web2', 2, 1, true, false],
  ])
  assert.deepEqual(m.rows[1].calls.map(c => c.id), ['b', 'a'])
})

test('a denied call reached nothing, and an older session has no destinations', () => {
  const none = { rows: [], more: [] }
  assert.deepEqual(destMapOf({ trace: [call('a', MAIN, 1, { isDenied: true, ...to('ssh', 'web2') })], active: [] }), none)
  assert.deepEqual(destMapOf({ trace: [call('a', MAIN, 1)], active: [] }), none)
  assert.deepEqual(destMapOf({ active: [] }), none)
})

test('past six destinations the oldest fold', () => {
  const m = destMapOf({ trace: Array.from({ length: 8 }, (_, i) => call(`c${i}`, MAIN, i, { ms: 1, ...to('ssh', `h${i}`) })), active: [] })
  assert.deepEqual([m.rows.length, m.more.map(r => r.name)], [6, ['h1', 'h0']])
})

test('a call that waits for approval has reached nothing yet', () => {
  const trace = [call('a', MAIN, 1, { ms: 1, ...to('ssh', 'web2') }), call('b', MAIN, 2, to('ssh', 'prod'))]
  assert.deepEqual(destMapOf({ trace, active: [{ id: 'b', isAsking: true }] }).rows.map(r => r.name), ['web2'])
  assert.deepEqual(destMapOf({ trace, active: [{ id: 'b', isAsking: false }] }).rows.map(r => [r.name, r.isRunning]), [['prod', true], ['web2', false]])
})

test('destinations keep their places, and a new one takes the place of the one used longest ago', () => {
  const seen = Array.from({ length: 6 }, (_, i) => call(`c${i}`, MAIN, i, { ms: 1, ...to('ssh', `h${i}`) }))
  const keysOf = m => [...m.rows, ...m.more].map(r => r.key)
  const held = keysOf(destMapOf({ trace: seen, active: [] }))
  const again = [...seen, call('m', MAIN, 10, { ms: 1, ...to('ssh', 'h0') })]
  assert.deepEqual(destMapOf({ trace: again, active: [] }, held).rows.map(r => [r.name, r.n]), [['h5', 1], ['h4', 1], ['h3', 1], ['h2', 1], ['h1', 1], ['h0', 2]])
  const trace = [...again, call('n', MAIN, 11, { ms: 1, ...to('ssh', 'new') })]
  const next = destMapOf({ trace, active: [] }, held)
  assert.deepEqual([next.rows.map(r => r.name), next.more.map(r => r.name)], [['h5', 'h4', 'h3', 'h2', 'new', 'h0'], ['h1']])
  assert.deepEqual(destMapOf({ trace, active: [] }, keysOf(next)).rows.map(r => r.name), ['h5', 'h4', 'h3', 'h2', 'new', 'h0'])
  // Frozen, under the pointer, the new one waits.
  assert.deepEqual(destMapOf({ trace, active: [] }, held, true).more.map(r => r.name), ['new'])
  // One whose calls have left the trace goes.
  assert.deepEqual(destMapOf({ trace: seen.slice(1), active: [] }, held).rows.map(r => r.name), ['h5', 'h4', 'h3', 'h2', 'h1'])
})

test('a destination in use keeps its place however many newer ones come', () => {
  const long = call('long', MAIN, 0, to('ssh', 'old'))
  const active = [{ id: 'long' }]
  let trace = [long]
  let held = []
  for (let i = 1; i <= 8; i += 1) {
    trace = [...trace, call(`n${i}`, MAIN, i, { ms: 1, ...to('ssh', `h${i}`) })]
    const m = destMapOf({ trace, active }, held)
    held = [...m.rows, ...m.more].map(r => r.key)
    assert.equal(m.rows[0].name, 'old')
  }
  // A page opened now shows it too, and so does one that had it folded away.
  assert.ok(destMapOf({ trace, active }).rows.some(r => r.name === 'old'))
  const ended = destMapOf({ trace, active: [] })
  assert.ok(ended.more.some(r => r.name === 'old'))
  assert.ok(destMapOf({ trace, active }, [...ended.rows, ...ended.more].map(r => r.key)).rows.some(r => r.name === 'old'))
})

test('only a call that ends while the page looks plays, once, and flies when nobody saw it run', () => {
  const seen = { ran: new Set() }
  const newer = Array.from({ length: 6 }, (_, i) => call(`n${i}`, MAIN, i + 1, { ms: 1, ...to('ssh', 'web2') }))
  const long = call('long', MAIN, 0, to('ssh', 'prod'))
  const running = { trace: [long, ...newer], active: [{ id: 'long' }] }
  assert.deepEqual([...newEndsOf(running, seen, 1000)], [])
  // It ends behind six newer ones: it plays, and none of them does.
  const quick = call('quick', MAIN, 9, { ms: 1, ...to('ssh', 'web2') })
  const after = { trace: [{ ...long, ms: 9, isFailed: true }, ...newer, quick], active: [] }
  assert.deepEqual([...newEndsOf(after, seen, 2000)], [['long', false], ['quick', true]])
  assert.deepEqual([...newEndsOf(after, seen, 60_000)], [])
})

test('a call that never said how it ended does not play', () => {
  const seen = { ran: new Set() }
  const lost = call('lost', MAIN, 1, to('ssh', 'web2'))
  newEndsOf({ trace: [lost], active: [{ id: 'lost' }] }, seen, 1000)
  assert.deepEqual([...newEndsOf({ trace: [lost], active: [] }, seen, 2000)], [])
})

test('the newest commands roll past, and one that still runs stays', () => {
  const trace = Array.from({ length: 9 }, (_, i) => call(`c${i}`, MAIN, i, { ...(i === 1 ? {} : { ms: 1 }), ...to('ssh', `h${i % 2}`) }))
  const s = { trace: [...trace, call('x', MAIN, 20, { ms: 1 })], active: [{ id: 'c1' }] }
  assert.deepEqual(destCallsOf(s).map(c => c.call.id), ['c8', 'c7', 'c6', 'c5', 'c4', 'c1'])
  assert.deepEqual(destCallsOf(s).at(-1).isRunning, true)
  assert.deepEqual(destCallsOf(s)[0].keys, [destMapOf(s).rows.find(r => r.name === 'h0').key])
  // Held, under the pointer, no new one pushes in.
  assert.deepEqual(destCallsOf(s, ['c7', 'c6', 'gone']).map(c => c.call.id), ['c7', 'c6'])
})

test('a remote command shows without its ssh part, as the destination says that', () => {
  const ssh = what => remoteText(call('a', MAIN, 1, { what, ...to('ssh', 'admin@web2') }))
  assert.equal(ssh("ssh -o BatchMode=yes admin@web2 'df -h; df -i /'"), 'df -h; df -i /')
  assert.equal(ssh('ssh admin@web2 uptime'), 'uptime')
  assert.equal(ssh(`ssh admin@web2 'psql -c "select 1"' 2>&1`), 'psql -c "select 1"')
  // The trace cuts a long command, and its closing quote with it.
  assert.equal(ssh("ssh admin@web2 'set -e; cat /var/lo"), 'set -e; cat /var/lo')
  assert.equal(ssh('ssh admin@web2'), 'ssh admin@web2')
  assert.equal(ssh('scp a.txt admin@web2:/tmp'), 'scp a.txt admin@web2:/tmp')
  assert.equal(ssh("cd x && ssh admin@web2 'df -h' | tail -1"), "cd x && ssh admin@web2 'df -h' | tail -1")
  assert.equal(remoteText(call('a', MAIN, 1, { what: 'psql -h db1 -c x', ...to('db', 'db1') })), 'psql -h db1 -c x')
})
