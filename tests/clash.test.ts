import type { TestBody } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { CLASH_MS, focusList } from '../hooks/insights'
import { EMPTY_INSIGHTS } from '../hooks/state'
import { settingsWith } from './options-helper'

type Engine = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

// Sessions side by side: one disk for all of them, `s.id` says whose turn it is.
function sessions(on: On) {
  const s = { id: 'one', committedAt: 0, isRepo: true, config: 'core.bare\0remote.origin.url\0notes.rewriteref\0', logs: 0, disk: new Map<string, string>(), toasts: [] as string[] }
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  on('fs.read', (_, e) => {
    if (e.path.endsWith('/settings.json')) return { value: settingsWith({ web: 'off', advisorMode: 'off' }) }
    const text = s.disk.get(e.path)
    if (text === undefined) throw new Error('ENOENT')
    return { value: text }
  })
  on('fs.write', (_, e) => {
    if (e.path.includes('/edits/')) s.disk.set(e.path, e.text)
    return { value: undefined }
  })
  on('process.run', (_, e) => {
    if (e.argv.includes('--local')) return { value: { exitCode: s.isRepo ? 0 : 128, stdout: s.config, stderr: '' } } as never
    if (e.argv.includes('--format=%ct')) s.logs += 1
    return ({ value: { exitCode: s.isRepo && e.argv.includes('--format=%ct') ? 0 : 128, stdout: s.committedAt ? `${s.committedAt / 1000}\n` : '', stderr: '' } }) as never
  })
  on('session.id', () => ({ value: s.id }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }) as never)
  on('command.register', () => ({ value: { command: 'agentmon' } }))
  on('ui.toast', (_, e) => {
    if (/session is editing/.test(e.text)) s.toasts.push(e.text)
    return { value: undefined }
  })
  on('tool.call', () => ({ result: {} }))
  on('ui.log', () => ({ value: undefined }))
  return s
}

async function edit($: Engine, clock: { settle: () => Promise<void> }, path = '/repo/src/a.ts') {
  await $.tool.call({ tool: 'Edit', file_path: path, old_string: 'a', new_string: 'b' })
  for (let i = 0; i < 5; i++) await clock.settle()
}

const end = ($: Engine, sessionId: string) => $.session.end({ reason: 'other', sessionId, resume: { sessionId } } as never)

test('an edit of a file another open session edited last warns, once per file', async ($, on) => {
  const clock = mock.clock(on)
  const s = sessions(on)
  await clock.advance(1_000_000)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await edit($, clock)
  await edit($, clock)
  expect(s.toasts).toEqual([])
  s.id = 'two'
  await edit($, clock, '/repo/src/other.ts')
  expect(s.toasts).toEqual([])
  await edit($, clock)
  await edit($, clock)
  expect(s.toasts).toEqual(['AgentMon Live: another open session is editing src/a.ts too'])
  // The files on disk hold no path.
  expect([...s.disk.entries()].join()).not.toContain('a.ts')
})

test('no warning once the other session ended, committed, or edited long ago', async ($, on) => {
  const clock = mock.clock(on)
  const s = sessions(on)
  await clock.advance(1_000_000)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await edit($, clock, '/repo/ended.ts')
  await end($, 'one')
  s.id = 'two'
  await edit($, clock, '/repo/ended.ts')
  expect(s.toasts).toEqual([])

  await edit($, clock, '/repo/old.ts')
  await clock.advance(CLASH_MS)
  s.id = 'three'
  await edit($, clock, '/repo/old.ts')
  expect(s.toasts).toEqual([])

  await clock.advance(1000)
  s.committedAt = 1_000_000 + CLASH_MS + 1000
  s.id = 'four'
  await edit($, clock, '/repo/old.ts')
  expect(s.toasts).toEqual([])

  // A session that ended and was resumed is open again.
  s.committedAt = 0
  await end($, 'four')
  await clock.advance(1000)
  await edit($, clock, '/repo/again.ts')
  s.id = 'five'
  await edit($, clock, '/repo/again.ts')
  expect(s.toasts.length).toBe(1)
})

test('a session that edited and closed does not hide one still open', async ($, on) => {
  const clock = mock.clock(on)
  const s = sessions(on)
  await clock.advance(1_000_000)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await edit($, clock)
  // The kit's sessions share one state, so 'two' must not warn here, or 'three' would count as warned.
  s.isRepo = false
  s.id = 'two'
  await clock.advance(1000)
  await edit($, clock)
  await clock.advance(1000)
  await end($, 'two')
  s.isRepo = true
  s.id = 'three'
  await clock.advance(1000)
  await edit($, clock)
  expect(s.toasts.length).toBe(1)
})

test('another session on the same file later warns again', async ($, on) => {
  const clock = mock.clock(on)
  const s = sessions(on)
  await clock.advance(1_000_000)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await edit($, clock)
  s.id = 'two'
  await clock.advance(1000)
  await edit($, clock)
  expect(s.toasts.length).toBe(1)
  await clock.advance(CLASH_MS * 2)
  s.id = 'three'
  await edit($, clock)
  s.id = 'two'
  await clock.advance(1000)
  await edit($, clock)
  expect(s.toasts.length).toBe(2)
})

test('a session closed and resumed is open again, before it edits anything', async ($, on) => {
  const clock = mock.clock(on)
  const s = sessions(on)
  on('classic.SessionStart', () => ({}))
  await clock.advance(1_000_000)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await edit($, clock)
  await clock.advance(1000)
  await end($, 'one')
  await $.classic.SessionStart({ source: 'resume' } as never)
  for (let i = 0; i < 5; i++) await clock.settle()
  s.id = 'two'
  await clock.advance(1000)
  await edit($, clock)
  expect(s.toasts.length).toBe(1)
})

test('no warning where git cannot answer, such as a memory file outside a repo', async ($, on) => {
  const clock = mock.clock(on)
  const s = sessions(on)
  s.isRepo = false
  await clock.advance(1_000_000)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await edit($, clock, '/home/me/.claude/memory/MEMORY.md')
  s.id = 'two'
  await clock.advance(1000)
  await edit($, clock, '/home/me/.claude/memory/MEMORY.md')
  expect(s.toasts).toEqual([])
})

test('git log does not run in a repo whose config could name a program', async ($, on) => {
  const clock = mock.clock(on)
  const s = sessions(on)
  await clock.advance(1_000_000)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await edit($, clock)
  s.config = 'core.bare\0log.showsignature\0gpg.program\0'
  s.id = 'two'
  await clock.advance(1000)
  await edit($, clock)
  expect(s.logs).toBe(0)
  expect(s.toasts).toEqual([])
})

test('Focus shows the file red with a prompt to compare, until it is old', () => {
  const at = 1_000_000
  const list = (now: number) => focusList({ ins: { ...EMPTY_INSIGHTS, clashes: { '/repo/src/a.ts': { id: 'one', at } } }, doing: [], agents: [], window: 200_000, now })
  const item = list(at + 1000).find(i => i.key === 'clash:/repo/src/a.ts:one')
  expect(item?.color).toBe('red')
  expect(item?.text).toContain('src/a.ts')
  // It stays for hours, so it must not claim what git says now.
  expect(item?.text).not.toContain('has not committed')
  expect(item?.prompt).toContain('/repo/src/a.ts')
  expect(item?.prompt).toContain('one')
  expect(list(at + CLASH_MS).some(i => i.key.startsWith('clash:'))).toBe(false)
})
