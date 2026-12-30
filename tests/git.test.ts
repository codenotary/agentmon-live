import type { EngineInterface } from 'claude-code'
import type { TestBody } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { diffSince, grepLines, overlap, parseCounts, repoRoot, workState } from '../hooks/git'
import { focusList } from '../hooks/insights'
import { EMPTY_INSIGHTS } from '../hooks/state'
import { settingsWith } from './options-helper'

type On = Parameters<TestBody>[1]

const PANE = {
  plugin: 'agentmon-live',
  component: 'Pane',
  requestId: 'agentmon-live',
  surface: 'terminal',
  props: { title: 'AgentMon Live', isFocused: false, bodyColumns: 120, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const

// A repo at /r with no origin/HEAD, whose origin/main is 3 commits ahead and changed src/a.ts and src/b.ts; `runs` gets every git call.
function engine(on: On, runs: string[], options: Record<string, unknown> = {}, repoConfig = 'core.bare\0remote.origin.url\0') {
  on('command.register', () => ({ value: { command: 'agentmon' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000, tokens: 10000, percent: 1 }, rateLimits: [] } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
  on('env.get', () => ({ value: undefined }))
  on('fs.read', (_, e) => {
    if (e.path.endsWith('/settings.json')) return { value: settingsWith(options) }
    throw new Error('ENOENT')
  })
  on('tool.call', () => ({ result: {} }))
  const reply = (exitCode: number, stdout = '') => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('process.run', (_, e) => {
    const cmd = e.argv.join(' ')
    runs.push(cmd)
    if (cmd.includes('config --local')) return reply(0, repoConfig)
    if (cmd.startsWith('git symbolic-ref')) return reply(128)
    if (cmd === 'git rev-list --left-right --count HEAD...origin/main') return reply(0, '1\t3\n')
    if (cmd === 'git -c core.quotePath=false diff --name-only HEAD...origin/main') return reply(0, 'src/a.ts\nsrc/b.ts\n')
    return reply(0)
  })
}

test('rev-list counts read as ahead and behind', async () => {
  expect(parseCounts('2\t5\n')).toEqual({ ahead: 2, behind: 5 })
  expect(parseCounts('')).toBeUndefined()
  expect(parseCounts('fatal: bad revision')).toBeUndefined()
})

test('overlap keeps the edited files the base changed', async () => {
  expect(overlap(['/r/a.ts', '/r/b.ts'], ['/r/b.ts', '/r/c.ts'])).toEqual(['/r/b.ts'])
  // A root file is not the same-named file in a subfolder.
  expect(overlap(['/r/package.json'], ['/r/packages/web/package.json'])).toEqual([])
  expect(overlap([], ['/r/a.ts'])).toEqual([])
  expect(overlap(['/r/docs/ü.md'], ['/r/docs/ü.md'])).toEqual(['/r/docs/ü.md'])
})

test('the repo root keeps the path the session sees', async () => {
  expect(repoRoot('/link/r', '')).toBe('/link/r')
  expect(repoRoot('/link/r/sub/dir/', 'sub/dir/')).toBe('/link/r')
  expect(repoRoot('/elsewhere', 'sub/')).toBeUndefined()
})

test('focus flags a moved base, red when it changed files edited here', async () => {
  const base = { base: 'origin/main', ahead: 1, behind: 3, files: ['/r/src/a.ts', '/r/src/b.ts'] }
  const at = { ins: EMPTY_INSIGHTS, doing: [], agents: [], window: 1000000, now: 0, base }
  const [quiet] = focusList({ ...at, edited: ['/r/src/c.ts'] })
  expect(quiet?.color).toBe('blue')
  expect(quiet?.prompt).toBeUndefined()
  const [hit] = focusList({ ...at, edited: ['/r/src/b.ts'] })
  expect(hit?.color).toBe('red')
  expect(hit?.text).toBe('origin/main moved 3 commits and changed files edited here: src/b.ts · rebase before more edits')
  expect(hit?.prompt).toMatch(/rebase this branch onto origin\/main/)
  expect(focusList({ ...at, base: { ...base, behind: 0, files: [] }, edited: ['/r/src/b.ts'] })).toEqual([])
})

test('the base check falls back to origin/main, flags an edited file the base changed, and does not fetch by default', async ($, on) => {
  const clock = mock.clock(on)
  const runs: string[] = []
  engine(on, runs)
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: '/r/src/b.ts', old_string: 'a', new_string: 'b' })
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /origin\/main moved 3 commits and changed files edited here: src\/b\.ts/ })).toBeTruthy()
  await ui.unmount()
  expect(runs.some(c => c.startsWith('git fetch'))).toBe(false)
})

test('gitFetch fetches the base branch first', async ($, on) => {

  const clock = mock.clock(on)
  const runs: string[] = []
  engine(on, runs, { gitFetch: true })
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  await clock.settle()
  expect(runs).toContain('git fetch --no-recurse-submodules --quiet --no-tags origin refs/heads/main')
})

test('the done gate never enters a submodule: its config is not the one checked', async ($, on) => {
  const clock = mock.clock(on)
  const runs: string[] = []
  engine(on, runs)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'Fix it', turnId: 't1' })
  await clock.settle()
  const calls = runs.filter(c => / status | diff HEAD /.test(c))
  expect(calls.length).toBe(2)
  expect(calls.filter(c => !c.includes('--ignore-submodules=all'))).toEqual([])
})

test('a repo whose config could name a program gets no fetch and no status, and the base counts as last fetched', async ($, on) => {
  const clock = mock.clock(on)
  const runs: string[] = []
  engine(on, runs, { gitFetch: true }, 'core.bare\0core.sshcommand\0')
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  await clock.settle()
  expect(runs.some(c => c.includes('config --local'))).toBe(true)
  expect(runs.filter(c => /\bfetch\b/.test(c))).toEqual([])
  expect(runs).toContain('git rev-list --left-right --count HEAD...origin/main')
  // The done gate compares the work tree at a turn's start.
  await $.turn.start({ text: 'Fix it', turnId: 't1' })
  await clock.settle()
  expect(runs.filter(c => / status | diff HEAD /.test(c))).toEqual([])
})

// Answers each git call by the first key its command line holds; `calls` gets every argv.
function gitSays(calls: string[][], answers: Record<string, { exitCode?: number; stdout?: string; isStdoutTruncated?: boolean }>) {
  const run = async (argv: string[]) => {
    calls.push(argv)
    const a = Object.entries(answers).find(([key]) => argv.join(' ').includes(key))?.[1]
    return { exitCode: 0, stdout: '', isStdoutTruncated: false, ...a }
  }
  return { process: { run } } as unknown as EngineInterface
}
const at = (head: string, diff = '') => ({ head, text: diff, diff })

test('the same head needs no git call', async () => {
  const calls: string[][] = []
  const $ = gitSays(calls, {})
  expect(await diffSince($, '/r', at('c1', 'old'), at('c1', 'new'))).toBe('new')
  expect(calls).toEqual([])
})

test("a moved head is read against the prompt's commit when only commits moved it", async () => {
  const $ = gitSays([], { 'log -g': { stdout: 'c3 commit: more\nc2 commit (amend): x\nc1 checkout: moving from main to feat\n' }, 'diff c1 --relative': { stdout: 'since c1' } })
  expect(await diffSince($, '/r', at('c1'), at('c3'))).toBe('since c1')
})

for (const [name, log] of [['a pull', 'c2 pull: Fast-forward\nc1 commit: x'], ['a checkout', 'c2 checkout: moving from a to b\nc1 commit: x'], ['a missing reflog', 'c2 commit: x']] as const) {
  test(`${name} gives nothing`, async () => {
    const calls: string[][] = []
    const $ = gitSays(calls, { 'log -g': { stdout: log } })
    expect(await diffSince($, '/r', at('c1'), at('c2'))).toBeUndefined()
    expect(calls.some(c => c.includes('diff'))).toBe(false)
  })
}

test('a diff cut short gives nothing', async () => {
  const $ = gitSays([], { 'log -g': { stdout: 'c2 commit: y\nc1 commit: x' }, 'diff c1': { stdout: 'half', isStdoutTruncated: true } })
  expect(await diffSince($, '/r', at('c1'), at('c2'))).toBeUndefined()
})

test('grep takes each pattern as fixed text', async () => {
  const calls: string[][] = []
  const $ = gitSays(calls, { none: { exitCode: 1 }, both: { stdout: 'a\nb\n' }, broken: { exitCode: 128 }, long: { stdout: 'a\n', isStdoutTruncated: true } })
  await grepLines($, '/r', ['-x', "'a b'"], false)
  expect(calls[0]!.slice(0, 17)).toEqual(['git', '--no-optional-locks', 'grep', '-h', '-I', '-F', '--no-color', '--no-line-number', '--no-column', '--untracked', '--no-recurse-submodules', '-e', '-x', '-e', "'a b'", '--', '.'])
  expect(await grepLines($, '/r', ['none'], true)).toEqual([])
  expect(calls[1]!.join(' ')).toContain(' -w -B4 ')
  expect(await grepLines($, '/r', ['both'], true)).toEqual(['a', 'b'])
  await grepLines($, '/r', ['x'], false, 'c1')
  expect(calls.at(-1)!.join(' ')).toContain(' -e x c1 -- .')
  expect(calls.at(-1)).not.toContain('--untracked')
  expect(await grepLines($, '/r', ['broken'], true)).toBeUndefined()
  expect(await grepLines($, '/r', ['long'], true)).toBeUndefined()
})

test('a grep that cannot run gives nothing', async () => {
  const $ = { process: { run: async () => { throw new Error('ENOENT') } } } as unknown as EngineInterface
  expect(await grepLines($, '/r', ['x'], true)).toBeUndefined()
})

test("the diffs name files with git's usual prefixes, whatever the user's config says", async () => {
  const calls: string[][] = []
  await workState(gitSays(calls, {}), '/r')
  expect(calls.find(c => c.includes('diff'))).toEqual(expect.arrayContaining(['--src-prefix=a/', '--dst-prefix=b/']))
})
