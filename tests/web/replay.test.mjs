import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { canReplay, clockMap, frameAt, isRetry, replayOf, turnNumber } from '../../web/src/replay.ts'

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
  s.trace = s.trace.slice(0, 4)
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

test('turns count from 1, also while one is running', () => {
  const turns = [{ isLive: false }, { isLive: true }]
  assert.equal(turnNumber({ turnCount: 0, turns: [turns[1]] }, 0), 1)
  assert.equal(turnNumber({ turnCount: 1, turns }, 1), 2)
  assert.equal(turnNumber({ turnCount: 5, turns: [turns[0]] }, 0), 5)
})
