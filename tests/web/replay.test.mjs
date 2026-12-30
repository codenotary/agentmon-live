import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { deskAt } from '../../web/src/desk.ts'
import { canReplay, clockMap, frameAt, isRetry, replayOf, stopsOf, turnNumber } from '../../web/src/replay.ts'

const fixture = () => JSON.parse(readFileSync(new URL('../fixtures/snapshot.json', import.meta.url)))

test('latest turn preserves parallel ownership, failure, sent gate and open retry', () => {
  const s = fixture()
  const data = replayOf(s)
  const { from, to, bars, events } = data
  assert.equal(to - from, 100000)
  assert.equal(bars.length, 11)
  assert.deepEqual(bars.filter(b => b.call.agentId === 'ag2').map(b => b.call.id), ['t7', 't8', 't9'])
  assert.equal(frameAt(data, from + 44200 - 1).event.result, 'running')
  assert.equal(frameAt(data, from + 44200).event.result, 'failed')
  const gate = frameAt(data, from + 70000).event.gate
  assert.equal(gate.isSent, true)
  assert.equal(gate.score, 50)
  assert.equal(events.filter(e => e.kind === 'check').length, 1)
  assert.equal(frameAt(data, to).event.call.id, 'a1')
  assert.equal(frameAt(data, to).event.result, 'running')
  assert.equal(bars.at(-1).end, to)
  assert.equal(events.some(e => e.kind === 'finish' && e.call.id === 'a1'), false)
  assert.equal(JSON.stringify(data).includes(s.turns.at(-1).prompt), false)
  assert.equal('usage' in data, false)
})

test('deduplicates trace IDs and never invents a successful finish or timestamp', () => {
  const s = fixture()
  const call = s.trace.at(-1)
  s.active = []
  s.trace = [call, call, { ...call, id: 'deny', isDenied: true }, { ...call, id: 'future', ms: 11000 }]
  const { bars, events } = replayOf(s)
  assert.deepEqual(bars.map(b => b.result), ['unknown', 'denied', 'unknown'])
  assert.deepEqual(events.filter(e => e.kind === 'finish').map(e => e.at), [s.now])
  assert.equal(events.at(-1).result, 'denied')
})

test('later edit marks a passing test stale only at the edit, zero tests give no pass', () => {
  const s = fixture()
  s.trace = []
  s.gate = null
  s.checks = [{ ...s.checks[0], result: 'ok', ran: 10 }]
  const data = replayOf(s)
  assert.equal(frameAt(data, s.files.editedAt - 1).event.result, 'ok')
  assert.equal(frameAt(data, s.files.editedAt).event.result, 'stale')
  s.checks[0].ran = 0
  assert.deepEqual(replayOf(s).events.map(e => e.result), ['empty'])
  s.checks = []
  assert.equal(canReplay(s), false)
  assert.equal(replayOf(s), undefined)
})

test('100 out-of-order seeks agree with chronological playback and both clocks round trip', () => {
  const s = fixture()
  const data = replayOf(s)
  const { source, clock, from, to, events } = data
  assert.ok(source.includes(from + 44200) && source.includes(s.gate.at))
  for (let i = 0; i < 100; i++) {
    const at = from + (i * 7919) % (to - from)
    assert.equal(frameAt(data, at).event, events.filter(e => e.at <= at).at(-1))
    assert.equal(Math.round(clockMap(clockMap(at, source, clock), clock, source)), at)
  }
  s.now = from - 1
  assert.equal(canReplay(s), false)
  assert.equal(replayOf(s), undefined)
})

test('an 80-second finished turn excludes an hour of idle time and later results', () => {
  const s = fixture()
  const turn = s.turns.at(-1)
  turn.isLive = false
  turn.wallMs = 80000
  s.now += 3600000
  s.trace.find(c => c.id === 't6').isFailed = true
  const data = replayOf(s)
  assert.equal(data.to - data.from, 80000)
  assert.equal(data.bars.find(b => b.call.id === 't6').result, 'unknown')
  assert.ok(!data.bars.some(b => b.call.id === 'a1'))
  assert.ok(data.events.every(e => e.at <= data.to))
})

test('a retained older turn can play independently when the latest has no evidence', () => {
  const s = fixture()
  s.trace = s.trace.filter(c => c.id.startsWith('r3-'))
  s.gate = null
  s.checks = []
  assert.equal(canReplay(s), true)
  assert.equal(replayOf(s), undefined)
  const previous = replayOf(s, s.turns.length - 2)
  assert.equal(previous.bars.length, 4)
  assert.equal(previous.to - previous.from, 350000)
})

test('a late stop-hook gate belongs to the recap and never extends the turn or leaks into another', () => {
  const s = fixture()
  const turn = s.turns.at(-1)
  turn.isLive = false
  turn.wallMs = 60000
  const d = replayOf(s)
  assert.equal(d.to - d.from, 60000)
  assert.equal(frameAt(d, d.to - 1).event.kind === 'gate', false)
  assert.equal(frameAt(d, d.to).event.gate.at, s.gate.at)
  assert.ok(!replayOf(s, s.turns.length - 2).events.some(e => e.kind === 'gate'))
})

test('a failure followed 1 ms later by another call gets a visible hold in a 500-call reel', () => {
  const s = fixture()
  const start = s.turns.at(-1).startedAt
  s.trace = Array.from({ length: 500 }, (_, i) => ({
    ...s.trace[0], id: String(i), at: start + i * 200, ms: 199, isFailed: i === 260,
  }))
  s.gate = null
  s.checks = []
  const d = replayOf(s)
  assert.equal(d.duration, 30000)
  for (const step of [50, 250]) {
    let visible = 0
    for (let tick = 0; tick < d.duration; tick += step) {
      const at = clockMap(tick, d.clock, d.source)
      if (frameAt(d, at).event?.critical) visible += step
    }
    assert.ok(visible >= 1500)
  }
})

test('the earliest recorded edit after a pass marks it stale, including a different file', () => {
  const s = fixture()
  const from = s.turns.at(-1).startedAt
  s.checks[0].result = 'ok'
  s.files.editedTimes = { a: from + 51000, b: from + 80000 }
  assert.equal(replayOf(s).events.find(e => e.result === 'stale').at, from + 51000)
})

test('retry and counters follow the observed calls and their owner', () => {
  const d = replayOf(fixture())
  const last = frameAt(d, d.to)
  assert.equal(last.edits, 2)
  assert.equal(last.failures, 1)
  assert.equal(isRetry(d.events, last.event), true)
  assert.equal(isRetry(d.events, { ...last.event, call: { ...last.event.call, agentId: 'other' } }), false)
  assert.equal(frameAt(d, d.from + 11000).edits, 0)
  assert.equal(frameAt(d, d.from + 44000).failures, 0)
})

// A turn of the main session alone: each call is [start, duration, tool, what, more fields].
function deskOf(calls, { checks = [], agents = [], gate = null, wall = 60000 } = {}) {
  const s = fixture()
  const from = s.turns.at(-1).startedAt
  Object.assign(s, { now: from + wall, active: [], agents, gate, checks: checks.map(c => ({ kind: 'test', who: 'main session', ...c, at: from + c.at })), files: { read: [], edited: [], editedAt: 0 } })
  s.trace = calls.map(([at, ms, tool, what, more], i) => ({ id: `c${i}`, at: from + at, ms, tool, what, who: 'main session', ...more }))
  const data = replayOf(s)
  const desk = ms => deskAt(data, data.stops, agents, from + ms, clockMap(from + ms, data.source, data.clock))
  return { data, from, desk }
}

test('the desk follows a failing test, its fix, the pass and a later edit', () => {
  const run = 'date; node --test total.test.mjs'
  const { desk } = deskOf([
    [8000, 190, 'Write', '/p/total.mjs'], [11000, 200, 'Bash', run, { isFailed: true, error: 'not ok 1', test: { result: 'failed' } }],
    [13500, 170, 'Edit', '/p/total.mjs'], [15300, 180, 'Bash', run, { test: { result: 'ok', ran: 2 } }], [18000, 200, 'Edit', '/p/total.mjs'], [43000, 30, 'Read', '/p/shot.png'],
  ], { checks: [{ at: 15300, command: 'node --test total.test.mjs', result: 'ok', ran: 2 }] })
  assert.deepEqual(desk(0).place, { kind: 'home' })
  assert.equal(desk(0).test, undefined)
  assert.deepEqual(desk(8050).files, [{ path: '/p/total.mjs', edits: 0, isRead: false, isLive: true }])
  assert.deepEqual([desk(11100).test, desk(11100).place, desk(11100).screen.result], [{ result: 'running' }, { kind: 'screen' }, 'running'])
  assert.deepEqual([desk(11200).test, desk(11200).screen.result, desk(11200).screen.call.error], [{ result: 'failed' }, 'failed', 'not ok 1'])
  assert.deepEqual(desk(13670).place, { kind: 'file', row: 0 })
  // It grumbles where the run failed, not on the way through the fix, though the tests still count as failed.
  assert.deepEqual([11100, 11200, 13670, 15299, 15480].map(ms => [desk(ms).test.result, desk(ms).isGrumbling]), [['running', false], ['failed', true], ['failed', false], ['failed', false], ['ok', false]])
  assert.deepEqual(desk(15400).test, { result: 'running' })
  assert.deepEqual(desk(15480).test, { result: 'ok', ran: 2 })
  const end = desk(60000)
  assert.deepEqual(end.files.map(f => [f.path, f.edits, f.isRead]), [['/p/total.mjs', 3, false], ['/p/shot.png', 0, true]])
  assert.deepEqual([end.place, end.doing], [{ kind: 'home' }, undefined])
})

test('a turn that ends on a failed test run ends with a grumble, and a failure that is no test has none', () => {
  const bad = { isFailed: true, error: 'no' }
  assert.equal(deskOf([[1000, 100, 'Bash', 'npm test', { ...bad, test: { result: 'failed' } }]]).desk(60000).isGrumbling, true)
  assert.equal(deskOf([[1000, 100, 'Bash', 'ls /nowhere', bad]]).desk(60000).isGrumbling, false)
})

test('a call says itself whether it ran tests and how they ended, whatever its text and its exit status', () => {
  const { desk, data, from } = deskOf([
    [1000, 100, 'Bash', 'cd /a/long/path && npm tes', { isFailed: true, test: { result: 'failed' } }], [3000, 100, 'Bash', 'npm test | tail -3', { test: { result: 'failed', ran: 3 } }],
    [5000, 50, 'Bash', 'npm test', { test: { result: 'unknown' } }], [7000, 100, 'Bash', 'npm test', { test: { result: 'ok', ran: 0 } }], [9000, 100, 'Bash', 'echo npm test'],
  ])
  assert.deepEqual([1200, 3200, 5200, 7200, 9200].map(ms => desk(ms).test), [{ result: 'failed' }, { result: 'failed', ran: 3 }, { result: 'unknown' }, { result: 'empty', ran: 0 }, { result: 'empty', ran: 0 }])
  // A run in the background returned at once: the headline must not call it passed either.
  assert.deepEqual([3100, 5050].map(ms => frameAt(data, from + ms).event.result), ['failed', 'unknown'])
})

test('a call of an older mod counts as the test only when the test comes last, so its exit status is the one read', () => {
  const checks = [{ at: 30000, command: 'npm test', result: 'ok', ran: 4 }]
  const { desk, data } = deskOf([
    [1000, 100, 'Bash', 'cd web && npm test', { isFailed: true }], [2000, 100, 'Bash', 'npm test; echo done', { isFailed: true }], [3000, 100, 'Bash', 'npm test | tail -3'],
    [4000, 100, 'Bash', 'git commit -m "fix npm test"'], [5000, 100, 'Bash', 'npm test', { test: { result: 'unknown' } }], [30000, 100, 'Bash', 'make all'],
  ], { checks })
  assert.deepEqual(data.bars.map(b => b.test?.result), ['failed', undefined, undefined, undefined, 'unknown', 'ok'])
  assert.deepEqual([desk(1200).test, desk(31000).test], [{ result: 'failed' }, { result: 'ok', ran: 4 }])
})

test('a test run has no result before it is over, in the headline as on the lamp', () => {
  const check = { at: 10000, command: 'npm test', result: 'failed' }
  const { data, from, desk } = deskOf([[10000, 8000, 'Bash', 'npm test', { isFailed: true, test: { result: 'failed' } }]], { checks: [check] })
  assert.deepEqual([frameAt(data, from + 17999).event.result, desk(17999).test.result], ['running', 'running'])
  const { event } = frameAt(data, from + 18000)
  assert.deepEqual([event.kind, event.result, desk(18000).test.result], ['check', 'failed', 'failed'])
  // Still open: the call's own start is the last thing known, so a retry shows as one.
  const s = fixture()
  const at = s.now - 5000
  Object.assign(s, { gate: null, checks: [{ ...s.checks[0], at, result: 'running' }], active: [{ id: 'r2', startedAt: at }] })
  s.trace = [{ id: 'r1', at: at - 9000, ms: 100, tool: 'Bash', what: 'npm test', who: 'main session', isFailed: true, test: { result: 'failed' } }, { id: 'r2', at, tool: 'Bash', what: 'npm test', who: 'main session', test: { result: 'running' } }]
  const open = replayOf(s)
  assert.equal(isRetry(open.events, frameAt(open, open.to).event), true)
})

test('a command that changes files after a pass turns the lamp yellow like an edit, the test command itself does not', () => {
  const pass = [1000, 100, 'Bash', 'sed -i x a.ts && npm test', { files: ['a.ts'], test: { result: 'ok', ran: 3 } }]
  const change = [5000, 100, 'Bash', 'sed -i y b.ts', { files: ['b.ts'] }]
  const checks = [{ at: 1000, command: 'npm test', result: 'ok', ran: 3 }]
  const { desk, data } = deskOf([pass, [3000, 100, 'Bash', 'ls', { files: [] }], change], { checks })
  assert.deepEqual([4000, 5050, 5100].map(ms => desk(ms).test.result), ['ok', 'ok', 'stale'])
  assert.equal(data.events.filter(e => e.result === 'stale').length, 1)
  // The same for a pass that is not the last run.
  const later = deskOf([pass, change, [9000, 100, 'Bash', 'npm test', { test: { result: 'ok', ran: 3 } }]], { checks: [{ ...checks[0], at: 9000 }] })
  assert.deepEqual([4000, 5100, 9100].map(ms => later.desk(ms).test.result), ['ok', 'stale', 'ok'])
})

test('a chat of another agent shows its files, edits, commands and subagents like one of Claude Code', () => {
  const agents = [{ id: 'w1', type: 'worker', callId: 'c4' }]
  const { desk, data, from } = deskOf([
    [1000, 100, 'shell', 'sed -n 1,9p src/a.ts', { kind: 'read', files: ['/w/src/a.ts'] }], [3000, 100, 'apply_patch', 'src/a.ts src/b.ts', { kind: 'edit', files: ['/w/src/a.ts', '/w/src/b.ts'] }],
    [5000, 100, 'shell', 'ls', { kind: 'read' }], [7000, 100, 'shell', 'npm test', { kind: 'execute', test: { result: 'ok' } }], [9000, 100, 'spawn_agent', 'worker'],
  ], { agents })
  assert.deepEqual(desk(4000).files.map(f => [f.path, f.edits, f.isRead]), [['/w/src/a.ts', 1, true], ['/w/src/b.ts', 1, false]])
  assert.deepEqual([desk(1050).place.kind, desk(5050).place.kind, desk(7050).place.kind, desk(9050).place.kind], ['file', 'screen', 'screen', 'agent'])
  assert.equal(frameAt(data, from + 60000).edits, 1)
  // Nobody says which files a command of such a chat changed; one that only reads changed none.
  assert.deepEqual([desk(6000).isShellUnseen, desk(8000).isShellUnseen], [false, true])
})

test('the file count takes in the files Highlights passes by', () => {
  assert.equal(deskOf(Array.from({ length: 50 }, (_, i) => [1000 * (i + 1), 100, 'Read', `f${i % 40}.ts`])).desk(59000).fileCount, 40)
})

test('a sixth file takes the place of the one left alone longest and moves no other card', () => {
  const { desk } = deskOf(['a', 'b', 'c', 'd', 'e', 'a', 'f'].map((f, i) => [1000 * (i + 1), 100, 'Read', f]))
  assert.deepEqual(desk(6100).files.map(f => f.path), ['a', 'b', 'c', 'd', 'e'])
  assert.deepEqual(desk(7100).files.map(f => f.path), ['a', 'f', 'c', 'd', 'e'])
  assert.deepEqual([desk(7100).place, desk(7100).fileCount], [{ kind: 'file', row: 1 }, 6])
})

test('a subagent appears when its call starts and works on its own card', () => {
  const agents = [{ id: 'w1', type: 'general-purpose', task: 'Watch the rollout', callId: 'c1' }]
  const { desk } = deskOf([
    [5000, 300, 'Bash', 'git status'], [20000, 1700, 'Agent', 'watcher'], [22000, 100, 'Bash', 'date'],
    [27000, 4000, 'Bash', 'git ls-remote', { who: 'general-purpose', agentId: 'w1', label: 'Check the release' }],
  ], { agents })
  assert.deepEqual(desk(19000).agents, [])
  const born = desk(21000)
  assert.deepEqual([born.place, born.agents[0].id, born.agents[0].text, born.agents[0].isNew], [{ kind: 'agent', row: 0 }, 'w1', 'general-purpose', true])
  assert.equal(desk(28000).agents[0].since - desk(28000).agents[0].seenAt, 7000)
  assert.deepEqual([desk(40000).agents[0].calls, desk(40000).agents[0].text, desk(40000).agents[0].since], [1, 'Check the release', undefined])
  assert.equal(desk(28000).screen.call.what, 'date')
})

test('a 500-call reel visits 24 calls in order, every failure among them', () => {
  const { data } = deskOf(Array.from({ length: 500 }, (_, i) => [i * 100, 90, 'Bash', `echo ${i}`, i === 260 ? { isFailed: true } : {}]))
  assert.equal(data.duration, 30000)
  assert.ok(data.stops.length <= 24 && data.stops.length > 12)
  assert.ok(data.stops.some(s => s.bar.result === 'failed'))
  assert.ok(data.stops.every((s, i, all) => s.leave <= s.arrive && (i === 0 || s.leave >= all[i - 1].arrive)))
})

test('a turn with more edits than visits is shown from its start, and the calls passed by are counted', () => {
  const { data, from, desk } = deskOf(Array.from({ length: 400 }, (_, i) => [i * 100, 90, i % 2 ? 'Edit' : 'Read', `/p/${i % 9}.ts`]))
  assert.ok(data.stops[0].bar.call.at - from < 2000)
  assert.ok(data.stops.at(-1).bar.call.at - from > 35000)
  const [first, second] = data.stops.map(s => s.bar)
  assert.equal(desk(second.call.at - from - 1).passed, (second.call.at - first.call.at) / 100 - 1)
})

test('real time visits every call of the main session and none of a subagent', () => {
  const data = replayOf(fixture())
  const stops = stopsOf(data.bars, at => at - data.from)
  assert.deepEqual(stops.map(s => s.bar.call.id), data.bars.filter(b => !b.call.agentId).map(b => b.call.id))
  assert.deepEqual(stops.slice(0, 2).map(s => [s.leave, s.arrive]), [[1300, 2000], [5300, 6000]])
})

test('a long call is seen before Claude leaves it, though the next one starts before it reports back', () => {
  const { data, from } = deskOf([[1000, 200, 'Bash', 'ls'], [2000, 40000, 'Bash', 'gh run watch'], [41992, 100, 'Bash', 'date']])
  const [, long, last] = data.stops
  const place = at => clockMap(from + at, data.source, data.clock)
  assert.ok(last.leave - long.arrive >= 1500, 'Claude leaves at once')
  assert.ok(place(42000) - last.arrive <= 400, 'the long call stays open behind the next one')
})

test('a call that never reported back does not read as running', () => {
  const { desk } = deskOf([[1000, undefined, 'Bash', 'sleep 5'], [9000, 100, 'Bash', 'date']])
  assert.equal(desk(4000).screen.result, 'unknown')
})

test('a command puts the files it changed on the desk once it is over', () => {
  const files = ['src/a.ts', 'src/b.ts', 'docs/guide.md', 'x/1', 'x/2', 'dist/app.js', 'dist/app.css']
  const { data, desk, from } = deskOf([[1000, 200, 'Read', '/w/src/old.ts'], [3000, 4000, 'Bash', 'python3 edit.py && npm run build', { files }], [20000, 1000, 'Edit', '/w/src/b.ts', { files: ['src/b.ts'] }]])
  assert.deepEqual(desk(6000).files.map(f => f.path), ['/w/src/old.ts'])
  const after = desk(7000)
  assert.deepEqual(after.files.map(f => f.path), [files[4], ...files.slice(0, 4)], 'the first ones written stay, not what a build made of them')
  assert.ok(after.files.every(f => f.edits === 1 && f.isLive))
  assert.equal(after.fileCount, 8)
  assert.equal(after.place.kind, 'screen')
  assert.equal(frameAt(data, from + 7000).edits, 1)
  // The edit tool's call finds the same card.
  assert.deepEqual(desk(21000).files.map(f => [f.path, f.edits]), [['x/2', 1], ['src/a.ts', 1], ['src/b.ts', 2], ['docs/guide.md', 1], ['x/1', 1]])
})

test('the desk says files may be missing only where a command left none on record', () => {
  const says = more => deskOf([[1000, 200, 'Bash', 'ls', more]]).desk(5000).isShellUnseen
  assert.equal(says({}), true)
  assert.equal(says({ files: [] }), false)
  assert.equal(deskOf([[3000, 200, 'Bash', 'ls']]).desk(1000).isShellUnseen, false)
})

test('a command that changed files is visited like an edit', () => {
  const calls = Array.from({ length: 60 }, (_, i) => [1000 + i * 900, 100, 'Bash', 'ls ' + i, { files: i === 31 ? ['a.ts'] : [] }])
  assert.ok(deskOf(calls).data.stops.some(s => s.bar.call.what === 'ls 31'))
})

test('commits pile up, a push takes the pile away, and a command that still runs or failed adds nothing', () => {
  const { desk } = deskOf([
    [1000, 100, 'Bash', 'git add -A', { git: ['commit'] }], [3000, 100, 'Bash', 'git add -A', { git: ['commit', 'commit'] }], [5000, 2000, 'Bash', 'git push', { git: ['push'] }],
    [9000, 100, 'Bash', 'git add -A', { git: ['commit', 'push', 'pr'] }], [12000, 100, 'Bash', 'git commit', { isFailed: true }], [14000, 100, 'Bash', 'git push', { git: ['push'] }],
  ])
  assert.equal(desk(500).git, undefined)
  assert.deepEqual([1100, 3100, 6900].map(ms => desk(ms).git), [1, 3, 3].map(pile => ({ pile, pushes: 0, pushed: 0, lot: 0, hasPr: false, isLeaving: false })))
  assert.deepEqual(desk(7000).git, { pile: 0, pushes: 1, pushed: 3, lot: 3, hasPr: false, isLeaving: true })
  assert.deepEqual([desk(9100).git, desk(12100).git], [true, false].map(isLeaving => ({ pile: 0, pushes: 2, pushed: 4, lot: 1, hasPr: true, isLeaving })))
  // Commits of an earlier turn went out: the pile had none of them.
  assert.deepEqual(desk(14100).git, { pile: 0, pushes: 3, pushed: 4, lot: 0, hasPr: true, isLeaving: true })
})

test('the screen names the git steps its cut command leaves out', () => {
  const { desk } = deskOf([[1000, 100, 'Bash', 'git add -A', { git: ['commit', 'commit', 'push', 'pr'] }], [5000, 100, 'Bash', 'git push origin main', { git: ['push'] }]])
  assert.deepEqual([desk(1100).screen.text, desk(5100).screen.text], ['git add -A … git commit … git push … gh pr create', 'git push origin main'])
})

test('Highlights visit a commit among many commands', () => {
  const calls = Array.from({ length: 60 }, (_, i) => [1000 + i * 900, 100, 'Bash', 'ls ' + i, i === 31 ? { git: ['commit'] } : {}])
  assert.ok(deskOf(calls).data.stops.some(s => s.bar.call.what === 'ls 31'))
})

test('a call to an MCP server names the server and its tool, and a browser keeps the last address', () => {
  const pw = 'mcp__plugin_playwright_playwright__browser_'
  const { desk } = deskOf([
    [1000, 100, 'mcp__claude-artifacts__publish_files', 'claude-artifacts publish_files'], [3000, 100, pw + 'click', 'plugin_playwright_playwright browser_click Save'],
    [5000, 100, pw + 'navigate', 'plugin_playwright_playwright browser_navigate https://example.com/a?b=1'], [7000, 100, pw + 'click', 'plugin_playwright_playwright browser_click Save'],
    [9000, 100, 'mcp__claude_ai_Google_Drive__read_file', 'x'], [11000, 100, '@docs/search', 'x'], [13000, 100, 'Bash', 'ls'],
  ])
  assert.deepEqual([1050, 3050, 5050, 7050, 9050, 11050, 13050].map(ms => desk(ms).screen.server), [
    { name: 'claude-artifacts', tool: 'publish_files' }, { name: 'playwright', tool: 'browser_click', url: '' },
    { name: 'playwright', tool: 'browser_navigate', url: 'https://example.com/a?b=1' }, { name: 'playwright', tool: 'browser_click', url: 'https://example.com/a?b=1' },
    { name: 'Google Drive', tool: 'read_file' }, { name: 'docs', tool: 'search' }, undefined,
  ])
  assert.equal(desk(3050).doing.tool, 'browser_click')
  // The plug is in while Claude stands at the server, and only there.
  assert.deepEqual([1050, 3050, 13050].map(ms => desk(ms).isPlugged), [true, true, false])
})

test('a closed browser leaves the screen, and one that did not close stays', () => {
  const pw = 'mcp__plugin_playwright_playwright__browser_'
  const { desk } = deskOf([[1000, 100, pw + 'close', ''], [3000, 100, 'Agent', 'worker'], [9000, 100, pw + 'close', '', { isFailed: true }], [11000, 100, 'Agent', 'worker'], [20000, 100, 'Bash', 'ls']])
  assert.deepEqual([1100, 4000, 12000, 20100].map(ms => desk(ms).screen?.call.tool), [pw + 'close', undefined, pw + 'close', 'Bash'])
})

test('an edit whose file is not known counts, with no card of its own', () => {
  const { data, desk, from } = deskOf([[1000, 100, 'str_replace', 'Update the retry limit', { kind: 'edit' }], [3000, 100, 'write', '/w/a.py', { kind: 'edit', isDenied: true }]])
  assert.deepEqual([desk(1100).files, desk(1100).place.kind, desk(1100).screen.text], [[], 'screen', 'Update the retry limit'])
  assert.deepEqual([frameAt(data, from + 1100).edits, frameAt(data, from + 4000).edits, desk(4000).screen.result], [1, 1, 'denied'])
})

test('a subagent Kiro Crew starts has a card', () => {
  const from = fixture().turns.at(-1).startedAt
  const { desk } = deskOf([[1000, 50, '@kirocrew-core/spawn_run', 'spawn_run']], { agents: [{ id: 'w', type: 'kirocrew', callId: 'c0', status: 'done', startedAt: from + 1010, endedAt: from + 20000 }] })
  assert.deepEqual([desk(1050).place, desk(1050).agents.map(a => [a.id, a.isNew, a.end]), desk(21000).agents.map(a => [a.isNew, a.end])], [{ kind: 'agent', row: 0 }, [['w', true, undefined]], [[false, 'ok']]])
})

test('a subagent that outlives its turn says so, and comes back in the next one without a call there', () => {
  const s = fixture()
  const first = 1_000_000, second = first + 60_000
  const agent = (id, status, end, i) => ({ id, type: 'worker', callId: id, status, startedAt: first + 1000 + i, ...(end ? { endedAt: end } : {}) })
  const agents = [agent('in', 'done', first + 5000, 0), agent('gap', 'error', second - 40, 1), agent('later', 'done', second + 9000, 2), agent('works', 'running', undefined, 3)]
  Object.assign(s, { now: second + 20_000, active: [], agents, gate: null, checks: [], files: { read: [], edited: [], editedAt: 0 } })
  s.turns = [{ startedAt: first, wallMs: 10_000, buckets: {} }, { startedAt: second, wallMs: 20_000, buckets: {} }]
  s.trace = [...agents.map(a => ({ id: a.id, at: a.startedAt, ms: 50, tool: 'Agent', what: 'worker', who: 'main session' })), { id: 'ls', at: second + 15_000, ms: 50, tool: 'Bash', what: 'ls', who: 'main session' }]
  const look = (turn, at) => {
    const data = replayOf(s, turn), d = deskAt(data, data.stops, agents, at, clockMap(at, data.source, data.clock))
    return { cards: d.agents.map(a => [a.id, a.end, a.isLeft]), back: d.back.map(a => a.id) }
  }
  assert.deepEqual(look(0, first + 9999).cards, [['in', 'ok', false], ['gap', undefined, false], ['later', undefined, false], ['works', undefined, false]])
  assert.deepEqual(look(0, first + 10_000).cards, [['in', 'ok', false], ['gap', undefined, true], ['later', undefined, true], ['works', undefined, true]])
  assert.deepEqual(look(1, second), { cards: [['gap', 'failed', false], ['later', undefined, false]], back: ['gap'] })
  // Highlights shorten the wait between the two, so both are on their way.
  assert.deepEqual(look(1, second + 9000), { cards: [['gap', 'failed', false], ['later', 'ok', false]], back: ['gap', 'later'] })
})

test('a subagent that still works keeps its card when five others have ended', () => {
  const from = fixture().turns.at(-1).startedAt
  const agents = Array.from({ length: 6 }, (_, i) => ({ id: `w${i}`, type: 'worker', callId: `c${i}`, startedAt: from + 1000, ...(i === 0 ? { status: 'running' } : { status: 'done', endedAt: from + 20000 + i }) }))
  const { desk } = deskOf([...agents.map((_, i) => [1000 + i, 50, 'Agent', 'worker']), [5000, 40000, 'Bash', 'sleep 40', { agentId: 'w0' }], ...[1, 2, 3, 4, 5].map(i => [15000 + i, 50, 'Bash', 'ls', { agentId: `w${i}` }])], { agents })
  assert.deepEqual(desk(30000).agents.map(a => [a.id, a.since !== undefined]), [['w0', true], ['w2', false], ['w3', false], ['w4', false], ['w5', false]])
})

test('files have the whole column until the first subagent starts', () => {
  const agents = [{ id: 'w1', type: 'worker', callId: 'c4' }]
  const { desk } = deskOf([...['a', 'b', 'c', 'd'].map((name, i) => [1000 + i * 1000, 50, 'Read', `/p/${name}.ts`]), [9000, 50, 'Agent', 'worker']], { agents })
  assert.deepEqual([desk(8000).files.length, desk(8000).agentCount], [4, 0])
  assert.deepEqual([desk(9000).files.map(f => f.path), desk(9000).agentCount], [['/p/c.ts', '/p/d.ts'], 1])
})

test('five subagents have a card each, and one that ended says how', () => {
  const from = fixture().turns.at(-1).startedAt
  const ends = [['done', 20000], ['error', 22000], ['cancelled', 24000], ['running'], ['done', 70000], ['running']]
  const agents = ends.map(([status, end], i) => ({ id: `w${i}`, type: 'worker', callId: `c${i}`, status, ...(end ? { endedAt: from + end } : {}) }))
  const { desk, data } = deskOf([
    ...ends.map((_, i) => [1000 + i * 100, 50, 'Agent', 'worker']), ...ends.map((_, i) => [10000 + i * 100, 500, 'Bash', 'ls', { agentId: `w${i}` }]), ...ends.map((_, i) => [19000 + i * 10, 50, 'SubagentHandback', '', { agentId: `w${i}` }]), [26000, 100, 'Bash', 'ls'],
  ], { agents })
  assert.deepEqual([desk(19999).agents.length, desk(19999).agentCount, desk(19999).agentRows], [5, 6, 5])
  // Handing the result back is no work of its own: the card keeps the call before it.
  assert.deepEqual(desk(19999).agents.map(a => a.text), Array(5).fill('ls'))
  assert.ok(desk(19999).agents.every(a => a.end === undefined))
  assert.deepEqual(Object.fromEntries(desk(30000).agents.map(a => [a.id, a.end])), { w1: 'failed', w2: 'unknown', w3: undefined, w4: undefined, w5: undefined })
  assert.equal(desk(21000).agents.find(a => a.id === 'w0')?.end ?? 'left for one that works', 'left for one that works')
  // Highlights stop for an end, so the way back can be seen; one after the turn is not part of it.
  const span = ms => clockMap(from + ms + 1500, data.source, data.clock) - clockMap(from + ms - 1, data.source, data.clock)
  assert.ok([20000, 22000, 24000].every(ms => data.source.includes(from + ms) && span(ms) > 400))
  assert.equal(data.source.includes(from + 70000), false)
})

test('turns count from 1, also while one is running', () => {
  const turns = [{ isLive: false }, { isLive: true }]
  assert.equal(turnNumber({ turnCount: 0, turns: [turns[1]] }, 0), 1)
  assert.equal(turnNumber({ turnCount: 1, turns }, 1), 2)
  assert.equal(turnNumber({ turnCount: 5, turns: [turns[0]] }, 0), 5)
  // A turn the done gate sent back goes on as the same turn, also while it runs.
  const [one, live] = turns
  const again = { ...one, isContinued: true }
  const numbers = (turnCount, list) => list.map((_, i) => turnNumber({ turnCount, turns: list }, i))
  assert.deepEqual(numbers(1, [one, again]), [1, 1])
  assert.deepEqual(numbers(3, [one, one, again, again, one, live]), [1, 2, 2, 2, 3, 4])
  assert.deepEqual(numbers(2, [one, one, { ...live, isContinued: true }]), [1, 2, 2])
  // An older mod does not mark them: no number below 1.
  assert.deepEqual(numbers(1, [one, one]), [1, 1])
})
