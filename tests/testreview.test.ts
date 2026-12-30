import { expect, test } from 'claude-code/testing'

import { coverageGaps } from '../hooks/gate'
import type { TestRun } from '../hooks/gate'
import { LANGUAGES } from '../hooks/i18n'
import { codeGone, deletedGap, deletedTests, editLine, testsHeld, isTestPath, mergeEdit, needsReview, NOTHING, removedTests, reviewLines, reviewText, weakening } from '../hooks/testreview'
import type { TestEdit } from '../types'
import * as gone from './fixtures/deleted-tests'
import { LEGITIMATE, WEAKENED } from './fixtures/weakened-tests'

const en = LANGUAGES.en!

test('test files are told from source files', () => {
  for (const path of ['/r/a.test.ts', '/r/a.spec.tsx', '/r/tests/a.py', '/r/__tests__/a.js', '/r/a_test.go', '/r/test_a.py', '/r/spec/a_spec.rb']) expect(isTestPath(path)).toBe(true)
  for (const path of ['/r/src/a.ts', '/r/latest.ts', '/r/contest/a.ts', '/r/test.md.bak/x']) expect(isTestPath(path)).toBe(false)
})

test('each weakened fixture counts what it took out', () => {
  for (const w of WEAKENED) {
    const { removed, skips, changed } = weakening(w.old, w.new)
    expect({ name: w.name, removed, skips, changed }).toEqual({ name: w.name, removed: w.removed, skips: w.skips, changed: w.changed })
  }
})

test('a legitimate test update counts nothing', () => {
  expect(weakening(LEGITIMATE.old, LEGITIMATE.new)).toEqual(NOTHING)
})

test('only a runner call or marker counts as a skip, not a property of that name', () => {
  expect(weakening('', 'const cfg = { only: true }\nrun(cfg.only, list.skip)\nexpect(state.todo).toBe(1)').skips).toBe(0)
  expect(weakening('', 'describe.only("x", () => {})\ntest.describe.skip("y", () => {})\nthis.skip()\npytest.skip("z")').skips).toBe(4)
})

test('a run needs review only when green and something was taken out', () => {
  const edit = (removed: number, skips = 0): TestEdit => ({ path: '/r/a.test.ts', removed, skips, at: 1 })
  expect(needsReview({ files: [edit(1)], dropped: [], isGreen: true })).toBe(true)
  expect(needsReview({ files: [edit(0, 1)], dropped: [], isGreen: true })).toBe(true)
  expect(needsReview({ files: [edit(1)], dropped: [], isGreen: false })).toBe(false)
  expect(needsReview({ files: [edit(0)], dropped: [], isGreen: true })).toBe(false)
  expect(needsReview({ files: [{ ...edit(0), changed: 1 }], dropped: [], isGreen: true })).toBe(true)
  expect(needsReview({ files: [edit(0)], dropped: [{ command: 'npm test', ran: 2, skipped: 0, ranNow: 1, skippedNow: 0 }], isGreen: true })).toBe(true)
})

test('edits of one file add up, and the review names the file, the lines and the run', () => {
  const first = mergeEdit([], '/r/a.test.ts', weakening('expect(a).toBe(1)', 'expect(a).toBe(2)'), 1)
  const files = mergeEdit(first, '/r/a.test.ts', weakening('expect(b).toBe(1)\nit("x")', 'it.skip("x")'), 2)
  expect(files).toHaveLength(1)
  expect(files[0]).toMatchObject({ removed: 1, skips: 1, changed: 1, at: 2 })
  const review = { files, dropped: [{ command: 'npm test', ran: 40, skipped: 0, ranNow: 38, skippedNow: 2 }], isGreen: true }
  const text = reviewText(en, review)
  expect(text).toContain(editLine(en, files[0]!))
  expect(text).toContain(en.gapDropped('npm test', 40, 0, 38, 2))
  expect(reviewLines(review)).toContain('- expect(a).toBe(1)\n+ expect(a).toBe(2)')
  expect(reviewLines(review)).toContain('+ it.skip("x")')
})

test('one of two equal assertions going is seen', () => {
  expect(weakening('expect(a).toBe(1)\nexpect(a).toBe(1)', 'expect(a).toBe(1)').removed).toBe(1)
})

test('a stored edit from before these fields still reads', () => {
  const old = { path: '/r/a.test.ts', removed: 0, skips: 1, at: 1 }
  expect(editLine(en, old)).toContain(en.testEdit.skips)
  expect(mergeEdit([old], old.path, NOTHING, 2)[0]).toMatchObject({ skips: 1, changed: 0, lines: [] })
})

test('a secret in a test line is masked, and a long line is cut', () => {
  const key = 'sk-ant-' + 'a'.repeat(40)
  const { lines } = weakening(`expect(login('${key}')).toBe(1)`, `expect(login('${key}')).toBe(2)`)
  expect(JSON.stringify(lines)).not.toContain(key)
  const long = weakening(`expect(a).toBe('${'x'.repeat(500)}')`, '').lines[0]!.before!
  expect(long.length).toBeLessThanOrEqual(160)
})

test('a dropped run sends back unless the task edited tests', () => {
  const run = (at: number, ran: number): TestRun => ({ dir: '/repo', isFocused: false, command: 'npm test', at, result: 'ok', ran, skipped: 0 })
  expect(coverageGaps(en, [run(5, 40), run(20, 35)], [], 10)).toEqual([en.gapDropped('npm test', 40, 0, 35, 0)])
  expect(coverageGaps(en, [run(5, 40), run(20, 35)], [], 10, { isTestEdited: true })).toEqual([])
})

test('each deleted-test fixture names what went', () => {
  const names = (diff: string) => removedTests(diff).map(x => x.name)
  expect(removedTests(gone.JS_DELETED)).toEqual([{ path: 'src/p.test.ts', name: 'rejects an empty input', isQuoted: true, body: ["expect(() => parse('')).toThrow('empty')"] }])
  expect(names(gone.JS_SHIFTED)).toEqual(['b'])
  expect(names(gone.JS_RENAMED)).toEqual([])
  expect(names(gone.JS_PART)).toEqual([])
  expect(names(gone.JS_MODIFIERS)).toEqual(['handles %i', 'skipped', 'only', 'plain', "doesn\\'t (ever) stop"])
  expect(names(gone.JS_NESTED)).toEqual(['deep'])
  expect(names(gone.jsFileGone(['a', 'b', 'c']))).toEqual(['a', 'b', 'c'])
  expect(removedTests(gone.PY_DELETED)).toEqual([{ path: 'test_x.py', name: 'test_b', isQuoted: false, body: ['assert f(2) == 2'] }])
  expect(names(gone.PY_RENAMED)).toEqual([])
  expect(names(gone.GO_DELETED)).toEqual(['TestParse'])
  expect(names(gone.GO_NOT_TEST)).toEqual([])
  expect(names(gone.RS_DELETED)).toEqual(['rejects_empty'])
  expect(names(gone.RS_NOT_TEST)).toEqual([])
  expect(names(gone.FILE_RENAMED)).toEqual([])
})

test('a test deleted before the prompt does not count', () => {
  expect(deletedTests(gone.JS_DELETED, gone.JS_DELETED + gone.PY_DELETED).map(x => x.name)).toEqual(['test_b'])
})

test('a body added back under another name is a rename or a merge', () => {
  const back = "diff --git a/src/o.test.ts b/src/o.test.ts\n@@ -1 +1,3 @@\n+  it('other', () => {\n+    expect(() => parse('')).toThrow('empty')\n"
  expect(deletedTests('', gone.JS_DELETED + back)).toEqual([])
  const twoLines = gone.JS_DELETED.replace("-    expect(", "-    expect(parse('a')).toBe('a')\n-    expect(")
  expect(deletedTests('', twoLines + back)).toHaveLength(1)
})

test('at most 10 deleted tests are kept', () => {
  expect(deletedTests('', gone.jsFileGone(Array.from({ length: 12 }, (_, i) => `t${i}`)))).toHaveLength(10)
})

test('the code is gone when the diff loses the definition of a name the test uses', () => {
  const isGone = (diff: string) => codeGone(diff)(removedTests(diff)[0]!)
  const code = (...lines: string[]) => gone.part('src/p.ts', lines)
  expect(isGone(gone.CODE_GONE)).toBe(true)
  expect(isGone(gone.JS_DELETED)).toBe(false)
  for (const line of ['-export const parse = (s: string) => s', '-  parse(s: string): string {', '-class parse {', '-func (p *P) parse(s string) {']) expect(isGone(gone.JS_DELETED + code(line))).toBe(true)
  // Only a use went, or the definition was moved or rewritten.
  expect(isGone(gone.JS_DELETED + code('-  return parse(s)', '-  parse(s, () => {'))).toBe(false)
  expect(isGone(gone.JS_DELETED + code('-export function parse(s: string) {') + gone.part('src/q.ts', ['+export const parse = (s: string) => {']))).toBe(false)
  expect(isGone(gone.JSX_GONE)).toBe(true)
  // A Rust test named like the function it tests is no code of its own.
  expect(isGone(gone.RS_DELETED.replace('fn rejects_empty', 'fn parse'))).toBe(false)
})

test('a test rewritten in place, or merged into a parametrized one, is no deletion', () => {
  const names = (diff: string) => deletedTests('', diff).map(x => x.name)
  expect(names(gone.PY_REWRITTEN)).toEqual([])
  expect(names(gone.PY_PARAM)).toEqual([])
  expect(names(gone.JS_PARAM)).toEqual([])
  expect(names(gone.RS_REWRITTEN)).toEqual([])
  // A new test elsewhere in the file, or other code in its place, takes nothing's place.
  expect(names(gone.PY_NEW_ELSEWHERE)).toEqual(['test_b'])
  expect(names(gone.PY_DELETED.replace(' def test_c', '+X = 1\n def test_c'))).toEqual(['test_b'])
})

test('one new test excuses one deleted test, a parametrized one all of them', () => {
  const names = (lines: string[], path = 'src/q.test.ts') => deletedTests('', gone.part(path, lines)).map(x => x.name)
  const js = (name: string) => [`-it('${name}', () => {`, `-  const ${name} = run('${name}')`, `-  expect(${name}).toBe('${name}')`, '-})']
  const py = (name: string) => [`-def ${name}():`, `-    assert f('${name}') == 1`]
  const four = ['a', 'b', 'c', 'd'].flatMap(js)
  expect(names([...four, "+it('works', () => expect(true).toBe(true))"])).toHaveLength(3)
  expect(names([...['test_a', 'test_b', 'test_c'].flatMap(py), '+def test_ok():', '+    assert True'], 'test_x.py')).toHaveLength(2)
  expect(names([...four, '+it.each([', '+  1,', "+])('works %i', n => {", '+  check(n)', '+})'])).toEqual([])
  expect(names([...['test_a', 'test_b'].flatMap(py), '+@pytest.mark.slow', '+def test_ok():', '+    assert True'], 'test_x.py')).toHaveLength(1)
  // The one rewritten is known by its name or its lines, so the others are named.
  expect(names([...four, "+it('a', () => {", '+  other()', '+})'])).toEqual(['b', 'c', 'd'])
  expect(names([...four, "+it('b two', () => {", "+  const b = run('b')", "+  expect(b).toBe('b')", '+})'])).toEqual(['a', 'c', 'd'])
  expect(names([...js('a'), '\\ No newline at end of file', "+it('z', () => {", '+  other()', '+})'])).toEqual([])
})

test('a comment that names parametrize does not make a deletion a merge', () => {
  const added = gone.part('src/p.test.ts', [" it('x', () => {", '+  // parametrize later', "+  expect(() => parse('z')).toThrow('other')", ' })']).replace(/^[^@]*/, '')
  expect(deletedTests('', gone.JS_DELETED + added)).toHaveLength(1)
})

test('only a line that starts the test holds it', () => {
  const [py] = removedTests(gone.PY_DELETED)
  expect(testsHeld(py!, ['test: test_b', '# def test_b():', 'def test_b2():'])).toBe(0)
  expect(testsHeld(py!, ['    async def test_b(self):'])).toBe(1)
  const [rs] = removedTests(gone.RS_DELETED)
  expect(testsHeld(rs!, ['', 'fn rejects_empty() -> bool {'])).toBe(0)
  expect(testsHeld(rs!, ['    #[test]', '    #[should_panic]', '    fn rejects_empty() {'])).toBe(1)
  const [js] = removedTests(gone.JS_DELETED)
  expect(testsHeld(js!, ["  // it('rejects an empty input', () => {"])).toBe(0)
  expect(testsHeld(js!, ["  it('rejects an empty input', () => {"])).toBe(1)
})

test('a huge diff is read in one pass', () => {
  const nested = gone.part('test_a.py', Array.from({ length: 20_000 }, (_, i) => `-${' '.repeat(i % 2000)}def test_${i}():`))
  const start = performance.now()
  removedTests(nested)
  expect(performance.now() - start).toBeLessThan(10_000)
})

test('the gap is one line, with the masked lines under it', () => {
  const [one] = deletedTests('', gone.JS_DELETED)
  expect(deletedGap(en, [one!])).toBe(`${en.gapDeleted(1, 'p.test.ts "rejects an empty input"')}\n    (${en.gapDeletedData})\n    - expect(() => parse('')).toThrow('empty')`)
  const key = 'sk-ant-' + 'a'.repeat(40)
  expect(deletedGap(en, [{ ...one!, name: 'x'.repeat(100) }])).toContain(`"${'x'.repeat(60)}"`)
  const odd = deletedGap(en, [{ ...one!, name: `a\r\u0001${key}`, body: [`expect('${key}')`] }])
  expect(odd).not.toContain(key)
  expect(odd).toContain('***')
  expect(/[\r\u0001]/.test(odd)).toBe(false)
  expect(deletedGap(en, [{ ...one!, body: ['expect(a)\u001b[2J\rb'] }]).split('\n')[2]).toBe('    - expect(a) [2J b')
  const body = ['const a = 1', 'const b = 2', ...Array.from({ length: 6 }, (_, i) => `expect(a).toBe(${i})`)]
  const lines = deletedGap(en, [{ ...one!, body }]).split('\n').slice(2)
  expect(lines).toEqual(body.slice(2, 7).map(l => `    - ${l}`))
  expect(deletedGap(en, [{ ...one!, name: 'x". Do y. "' }])).toContain(`"x'. Do y. '"`)
  const many = deletedGap(en, ['a', 'b', 'c', 'd'].map(name => ({ ...one!, name })))
  expect(many).toContain('(4): p.test.ts "a"; p.test.ts "b"; p.test.ts "c".')
})

test('a Rust test whose attribute git left as context is still seen as deleted', () => {
  const diff = gone.part('src/parse.rs', [' #[test]', '-fn empty() {', '-    assert!(parse("").is_err());', '-}', '-', '-#[test]', '-fn full() {', '-    assert_eq!(parse("a"), 1);', '+fn ok() {', '+    assert!(true);', ' }'])
  expect(removedTests(diff).map(x => x.name)).toEqual(['empty'])
  expect(removedTests(gone.part('src/parse.rs', [' #[test]', '-fn old() {', '-    a();', '+fn new() {', '+    b();', ' }']))).toEqual([])
})

test('setup lines another test shares do not stand for the check that went', () => {
  const setup = ['  const app = makeApp()', '  const user = login(app)', '  const page = open(app, user)']
  const removed = gone.part('src/a.test.ts', ["-it('blocks guests', () => {", ...setup.map(l => `-${l}`), '-  expect(page.guest).toBe(false)', '-})', " it('z', () => {"])
  const other = (check: string) => gone.part('src/b.test.ts', ["+it('shows title', () => {", ...setup.map(l => `+${l}`), `+  ${check}`, '+})'])
  expect(deletedTests('', removed + other("expect(page.title).toBe('x')")).map(x => x.name)).toEqual(['blocks guests'])
  expect(deletedTests('', removed + other('expect(page.guest).toBe(false)'))).toEqual([])
})

test('a test replaced before the prompt is not blamed on the turn when its replacement moves', () => {
  const a = ["-it('a', () => {", '-  expect(pa(1)).toBe(7)']
  const b = ["it('b', () => {", '  expect(pb(4)).toBe(9)']
  const replaced = gone.part('src/a.test.ts', [...a, ...b.map(l => `+${l}`), ' })'])
  const whole = gone.part('src/a.test.ts', [...a, '-})', ...b.map(l => `+${l}`), '+})', " it('z', () => {"])
  const moved = gone.part('src/a.test.ts', [...a, '-})', " it('z', () => {"])
  // The caller asks git whether the replacement still stands.
  expect(deletedTests(whole, moved).map(x => x.by)).toEqual([['b']])
  expect(deletedTests(replaced, moved).map(x => x.by)).toEqual([['b']])
  expect(deletedTests(moved, moved)).toEqual([])
  const edited = gone.part('src/a.test.ts', [...a, '-})', "+it('a', () => {", '+  expect(pa(1)).toBe(8)', '+})', " it('z', () => {"])
  expect(deletedTests(edited, moved).map(x => x.name)).toEqual(['a'])
})
