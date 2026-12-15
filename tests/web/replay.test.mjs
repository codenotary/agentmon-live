import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { canReplay, clockMap, frameAt, replayOf } from '../../web/src/replay.ts'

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
  const { anchors, from, to, events } = data
  const clock = anchors.map((_, i) => i * 30000 / (anchors.length - 1))
  assert.ok(anchors.includes(from + 44200) && anchors.includes(s.gate.at))
  for (let i = 0; i < 100; i++) {
    const at = from + (i * 7919) % (to - from)
    assert.equal(frameAt(data, at).event, events.filter(e => e.at <= at).at(-1))
    assert.equal(Math.round(clockMap(clockMap(at, anchors, clock), clock, anchors)), at)
  }
  s.now = from - 1
  assert.equal(canReplay(s), false)
  assert.equal(replayOf(s), undefined)
})
