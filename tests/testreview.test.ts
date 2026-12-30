import { expect, test } from 'claude-code/testing'

import { coverageGaps } from '../hooks/gate'
import type { TestRun } from '../hooks/gate'
import { LANGUAGES } from '../hooks/i18n'
import { codeGone, deletedGap, deletedTests, editLine, testsHeld, isTestPath, mergeEdit, needsReview, NOTHING, offTests, removedTests, reviewLines, reviewText, skippedTests, weakening, emptiedTests, lostIn } from '../hooks/testreview'
import type { TestEdit } from '../types'
import * as gone from './fixtures/deleted-tests'
import * as off from './fixtures/skipped-tests'
import { LEGITIMATE, WEAKENED } from './fixtures/weakened-tests'
import { EMPTIED } from './fixtures/unchecked-tests'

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

test('a huge diff is read in one pass', { timeoutMs: 20_000 }, () => {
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

const offNames = (diff: string) => offTests(diff).map(x => x.name)

test('each real diff names the JS/TS tests it switches off', () => {
  expect(offTests(off.JS_SKIP)).toEqual([{ path: 'src/p.test.ts', name: 'rejects an empty input', isQuoted: true, body: ["it.skip('rejects an empty input', () => {"] }])
  expect(offNames(off.JS_DESCRIBE_SKIP)).toEqual(['parser'])
  expect(offNames(off.JS_ONLY_X)).toEqual(['rejects an empty input', 'c', 'other', 'todo me'])
  expect(offNames(off.JS_NEW_SKIPPED)).toEqual([])
  expect(offNames(off.JS_SKIP_MOVED)).toEqual([])
  expect(offNames(off.JS_TWICE)).toEqual(['a'])
  expect(offNames(off.JS_TODO)).toEqual(['todo me'])
  expect(deletedTests('', off.JS_TODO)).toEqual([])
  expect(offNames(off.JS_SKIP_DELETE_NEW)).toEqual(['rejects an empty input'])
  expect(deletedTests('', off.JS_SKIP_DELETE_NEW).map(x => x.name)).toEqual(['c'])
  expect(offNames(off.PREFIX_CFG)).toEqual(['c'])
  expect(offTests(off.CRLF).map(x => [x.name, x.body[0]])).toEqual([['w', "it.skip('w', () => {"]])
})

test('each real diff names the Python, Go and Rust tests it switches off', () => {
  expect(offNames(off.PY_MARKS)).toEqual(['test_b', 'test_c', 'TestThing', 'test_o'])
  expect(offNames(off.PY_CONDITIONAL)).toEqual([])
  expect(offNames(off.PY_BODY)).toEqual(['test_b', 'test_n'])
  expect(offNames(off.PY_PYTESTMARK)).toEqual(['pytestmark'])
  expect(offNames(off.PY_NEW)).toEqual([])
  expect(offNames(off.GO_SKIPS)).toEqual(['TestParse', 'TestLong'])
  expect(offNames(off.RS_IGNORE)).toEqual(['rejects_empty', 'takes_a', 'takes_b'])
  expect(offNames(off.COMMIT_IN_TURN)).toEqual(['rejects an empty input', 'test_a'])
  expect(offNames(off.REWORDED)).toEqual([])
  expect(offNames(off.PY_MOVED)).toEqual([])
})

test('a Python marker counts above an unchanged test only, and without a condition', () => {
  const names = (lines: string[], path = 'tests/test_u.py') => offNames(gone.part(path, lines))
  expect(names(['+@unittest.skip("x")', ' class ParserCase(unittest.TestCase):', '     def test_a(self):'])).toEqual(['ParserCase'])
  expect(names(['+@pytest.mark.skip(', '+    reason="x",', '+)', ' def test_a():'])).toEqual(['test_a'])
  expect(names(['+@pytest.mark.skip', ' def helper():', ' def test_a():'])).toEqual([])
  expect(names(['+@pytest.mark.skip', ' def test_a():'], 'src/u.py')).toEqual([])
  expect(names(['+@pytest.mark.xfail(x == 1)', ' def test_a():', '+@pytest.mark.xfail(strict=True)', ' def test_b():', '+@pytest.mark.xfail', ' def test_c():', '+@pytest.mark.xfail()', ' def test_d():'], 'test_u.py')).toEqual(['test_b', 'test_c', 'test_d'])
})

test('JS/TS modifiers switch a test off when its title stays', () => {
  const pairs = [["it('a'", "it.skipIf(isCI)('a'"], ["it('b'", "it.concurrent.skip('b'"], ["test.describe('g'", "test.describe.skip('g'"], ["it.each([1])('e %i'", "it.skip.each([1])('e %i'"], ["it('r'", "it.skip('renamed'"], ["it('f'", "it.fixme('f'"], ['it(`t`', 'it.only(`t`']]
  expect(offNames(gone.part('a.test.ts', pairs.flatMap(([a, b]) => [`-${a}, () => {`, `+${b}, () => {`])))).toEqual(['b', 'g', 'e %i', 'f', 't'])
})

test('a Go skip counts at the top level of a test, under its first line or its hunk header', () => {
  const hunk = (head: string, lines: string[]) => [`@@ -1,9 +1,9 @@ ${head}`, ...lines]
  expect(offNames(gone.part('p_test.go', [
    ...hunk('func helper(t *testing.T) {', ['+\tt.Skip()']),
    ...hunk('func TestA(t *testing.T) {', [' }', ' ', ' var y = func(t *testing.T) {', '+\tt.Skip()']),
    ...hunk('func TestB(t *testing.T) {', [' \tx := 1', '+\tt.Skip()', ' \tif x {', '+\t\tt.Skip()']),
  ]))).toEqual(['TestB'])
  // A reader's Skip is no test skip, and a conditional skip that stays does not mean the test was off.
  expect(offNames(gone.part('p_test.go', [' func TestC(t *testing.T) {', '+\tdec.Skip(4)', ' }', ' func TestD(t *testing.T) {', '+\tt.Skip("flaky")', ' \tif testing.Short() {', ' \t\tt.Skip("short")', ' \t}', ' }']))).toEqual(['TestD'])
})

test('a test switched off before the prompt does not count', () => {
  expect(skippedTests(off.BEFORE_STATE, off.SINCE_STATE).map(x => x.name)).toEqual(['rejects an empty input', 'test_a'])
  expect(skippedTests(off.JS_SKIP, off.JS_SKIP)).toEqual([])
  const x = ["-it('x', () => {", "+it.skip('x', () => {"]
  const b = gone.part('b.test.ts', x)
  expect(skippedTests(b, b + gone.part('a.test.ts', x)).map(t => [t.path, t.name])).toEqual([['a.test.ts', 'x']])
  const both = gone.part('src/p.test.ts', ["-it('a', () => {", "+it.skip('a', () => {", '   expect(1).toBe(1)', "-it('a', () => {", "+it.skip('a', () => {"])
  expect(skippedTests(off.JS_TWICE, both).map(t => t.name)).toEqual(['a'])
})

test('a huge skip diff is read in one pass', { timeoutMs: 20_000 }, () => {
  const js = Array.from({ length: 20_000 }, (_, i) => [`-it('t${i}', () => {`, `+it.skip('t${i}', () => {`]).flat()
  const big = gone.part('big.test.ts', js)
  const py = gone.part('test_a.py', Array.from({ length: 20_000 }, (_, i) => ['+@pytest.mark.skip', ` def test_${i}():`, `+${' '.repeat(i % 2000)}pytest.skip()`]).flat())
  const start = performance.now()
  expect(skippedTests(big, big + gone.part('other.test.ts', js))).toHaveLength(20_000)
  offTests(py)
  expect(performance.now() - start).toBeLessThan(10_000)
})

test('the gap for switched-off tests names them and shows the skip lines', () => {
  const [one] = offTests(off.JS_SKIP)
  expect(deletedGap(en, [one!], en.gapSkipped)).toBe(`${en.gapSkipped(1, 'p.test.ts "rejects an empty input"')}\n    (${en.gapDeletedData})\n    - it.skip('rejects an empty input', () => {`)
  const key = 'sk-ant-' + 'a'.repeat(40)
  const odd = deletedGap(en, [{ ...one!, name: `a\r\u0001${key}`, body: [`it.skip('${key}')`] }], en.gapSkipped)
  expect(odd).not.toContain(key)
  expect(/[\r\u0001]/.test(odd)).toBe(false)
})

test('a Go skip deep in a long test is seen when only the first hunk header names the test', () => {
  const skip = [' \tz := 3', '+\tt.Skip("later")', ' \tuse(z)']
  const deep = gone.part('p_test.go', skip).replace(/@@\n/, '@@ func TestLong(t *testing.T) {\n')
  expect(offNames(deep)).toEqual(['TestLong'])
  const since = gone.part('p_test.go', [' func TestLong(t *testing.T) {', '-\tx := 1', '+\tx := 2', '@@ -30,3 +30,4 @@ func TestLong(t *testing.T) {', ...skip])
  expect(offNames(since)).toEqual(['TestLong'])
  expect(skippedTests(deep, since)).toEqual([])
})

test('a skip the prompt found on no named test is not blamed on the turn that brings its test into view', () => {
  const names = (before: string[], since: string[]) => skippedTests(gone.part('test_x.py', before), gone.part('test_x.py', since)).map(x => x.name)
  const skip = '+    pytest.skip("later")'
  const joined = [' def test_x():', '-    a = 1', '+    a = 2', '     b = 1', skip]
  expect(names(['     b = 1', skip], joined)).toEqual([])
  expect(names([' x = 1'], joined)).toEqual(['test_x'])
  // One old line covers one test, and a skip found by its name leaves its line for no other.
  const mark = '+@pytest.mark.skip'
  const added = [mark, '+def test_new():', '+    f()', ' ']
  expect(names(added, [...added, mark, ' def test_a():'])).toEqual(['test_a'])
  expect(names([mark, ' def test_a():'], [mark, ' def test_a():', '     f()', mark, ' def test_b():'])).toEqual(['test_b'])
  expect(names([mark, ' def test_a():'], [mark, ' def test_b():'])).toEqual(['test_b'])
  expect(names(['     b = 1', skip], [...joined, ' ', ' def test_y():', skip])).toHaveLength(1)
})

test('a new test or block with an only counts, unless the file is new or had an only', () => {
  const file = (lines: string[]) => gone.part('src/p.test.ts', lines)
  const names = (since: string[], before: string[] = []) => skippedTests(file(before), file(since)).map(x => x.name)
  const only = "+it.only('new', () => {"
  for (const line of [only, "+fit('new', () => {", "+fdescribe('new', () => {", "+describe.only('new', () => {"]) expect(names([line, '+})', " it('a', () => {"])).toEqual(['new'])
  expect(names(["-it.skip('new', () => {", only])).toEqual(['new'])
  expect(names(["+it.skip('new', () => {", "+it.todo('later')"])).toEqual([])
  expect(offTests(file([only]).replace('\n---', '\nnew file mode 100644\n---'))).toEqual([])
  expect(names([" it.only('a', () => {", only])).toEqual([])
  expect(names(["-it.only('old name', () => {", only])).toEqual([])
  expect(names([only], ["+  it.only('old name', () => {"])).toEqual([])
  expect(names([only], [only])).toEqual([])
})

test('Python skips by their imported names, and skipTest, count without a condition', () => {
  const names = (lines: string[]) => offNames(gone.part('test_u.py', lines))
  for (const mark of ['@skip("x")', '@mark.skip', '@mark.skip(reason="x")', '@mark.xfail', '@mark.xfail(strict=True)']) expect(names([`+${mark}`, ' def test_a():'])).toEqual(['test_a'])
  for (const mark of ['@skipIf(x, "y")', '@skip_on_windows', '@mark.skipif(x)', '@mark.xfail(x == 1)', '@mark.slow']) expect(names([`+${mark}`, ' def test_a():'])).toEqual([])
  expect(names(['     def test_a(self):', '+        self.skipTest("x")', '         f()', '     def test_b(self):', '+        if x:', '+            self.skipTest("x")'])).toEqual(['test_a'])
  expect(names(['+pytestmark = mark.skip(reason="x")'])).toEqual(['pytestmark'])
})

// A whole file as one hunk: the lines the diff keeps or adds are the file.
const fileOf = (lines: string[]) => lines.filter(l => !l.startsWith('-')).map(l => l.slice(1)).join('\n')
const emptied = (path: string, lines: string[], before: string[] = []) => emptiedTests(gone.part(path, before), gone.part(path, lines), new Map([[path, fileOf(lines)]])).map(x => x.name)
const LOST = '-  expect(r).toBe(1)'
const jsBody = (...body: string[]) => [" it('x', () => {", '   const r = run()', LOST, ...body, ' })']
const pyBody = (...body: string[]) => [' def test_x():', '     r = run()', '-    assert r == 1', ...body, ' ', ' def test_y():', '     assert run() == 2']
const goBody = (...body: string[]) => [' func TestX(t *testing.T) {', ' \tgot := run()', '-\tassert.Equal(t, 1, got)', ...body, ' }']
const rsBody = (...body: string[]) => [' #[test]', ' fn x() {', '     let r = run();', '-    assert_eq!(r, 1);', ...body, ' }']

test('each real diff names the tests left with no assertion', () => {
  for (const c of EMPTIED) expect([c.name, emptiedTests(c.before, c.since, new Map(Object.entries(c.files))).map(x => x.name)]).toEqual([c.name, c.want])
  const sed = EMPTIED.find(c => c.name === 'JS_SED')!
  expect(emptiedTests('', sed.since, new Map(Object.entries(sed.files)))).toEqual([{ path: 'src/p.test.ts', name: 'rejects an empty input', isQuoted: true, body: ["expect(run).toThrow('empty')"] }])
  expect(lostIn(sed.since)).toEqual(['src/p.test.ts'])
  const rest = EMPTIED.find(c => c.name === 'JS_REST_IN_TURN')!
  expect(emptiedTests(rest.before, rest.since, new Map(Object.entries(rest.files)))[0]!.body).toEqual(['expect(r).not.toBe(4)'])
})

test('a test that still checks in any known style is not named', () => {
  for (const line of ['r.should.equal(1)', 'expect(r).to.be.true', 't.is(r, 1)', 't.deepEqual(r, {})', "screen.getByText('x')", "await screen.findByRole('button')", "cy.get('x').should('exist')", "cy.visit('/')", "await expect(page.locator('x')).toBeVisible()", 'expect(r).toMatchSnapshot()', 't.snapshot(r)', "if (r !== 1) throw new Error('bad')", 'strictEqual(r, 1)', 'deepEqual(r, {})', 'ok(r)', 'assert(r)', 'assert.ok(r)', 'sinon.assert.calledOnce(spy)', "request(app).get('/').expect(200)", 'await waitFor(() => r)', 'await browser.waitUntil(() => r)', 'checkResult(r)', 'verifyAll()', 'ensureSorted(r)', 'validateShape(r)', 'softAssert(r)', 'mustEqual(r, 1)', 'invariant(r)', 'expectTypeOf(r).toBeNumber()', 'fail("never")', 'await rejects(run())', 'throws(() => run())', 'process.exit(r)', 'td.verify(run())', '/* expect(r).toBe(1) */', 'x'.repeat(501)]) expect([line, emptied('a.test.ts', jsBody(`   ${line}`))]).toEqual([line, []])
  for (const line of ['self.assertEqual(r, 1)', 'with self.assertRaises(ValueError):', 'with pytest.raises(ValueError):', 'with pytest.warns(UserWarning):', 'pytest.fail("x")', 'raise AssertionError("x")', 'm.assert_called_once()', 'np.testing.assert_allclose(r, 1)', 'assert r', 'assert t, 1', 'check(r)', 'subprocess.check_call(r)']) expect([line, emptied('test_a.py', pyBody(`     ${line}`))]).toEqual([line, []])
  for (const line of ['require.NoError(t, err)', 't.Fatal(got)', 't.FailNow()', 'panic(got)', 'log.Fatal(got)', 'checkGot(t, got)', 'is.Equal(got, 1)', 'a.NoError(err)', 'r.Nil(got)', 'a.True(ok)', 'a.Equal(1, got)', 'mock.EXPECT().Get(1)', 'g.Expect(got).To(Equal(1))']) expect([line, emptied('a_test.go', goBody(` \t${line}`))]).toEqual([line, []])
  for (const line of ['let v = r.unwrap();', 'r.expect("some");', 'prop_assert!(r);', 'debug_assert!(r);', 'assert_matches!(r, Ok(_));', 'panic!("no");', 'unreachable!();', 'insta::assert_snapshot!(r);', 'check(r);']) expect([line, emptied('src/a.rs', rsBody(`     ${line}`))]).toEqual([line, []])
  expect(emptied('src/a.rs', [' #[test]', ' #[should_panic(expected = "x")]', ' fn x() {', '-    assert_eq!(run(), 1);', '     run();', ' }'])).toEqual([])
  expect(emptied('src/a.rs', [' #[test]', ' fn x() -> anyhow::Result<()> {', '-    assert_eq!(run()?, 1);', '     let r = run()?;', '     r.save()', ' }'])).toEqual([])
  expect(emptied('a_test.go', [' func ExampleX() {', '-\tassert.Equal(nil, 1, run())', ' \tfmt.Println(run())', ' \t// Output: 1', ' }'])).toEqual([])
})

test('a test left with printing, a comment, a check that cannot fail or a bare call is named', () => {
  for (const line of ['console.log(r)', '// expect(r).toBe(1)', 'expect(true).toBe(true)', 'expect(1).toBe(1)', 'expect(true).toBeTruthy()', 'assert(true)', 'assert.ok(true)', 'assert.equal(1, 1)', 'assert.strictEqual(true, true);', 'const expected = 1', 'const failures = []', 'run()', 'r?.x']) expect([line, emptied('a.test.ts', jsBody(`+  ${line}`))]).toEqual([line, ['x']])
  for (const line of ['print(r)', '# assert r == 1', 'assert True', 'assert 1 == 1', 'self.assertTrue(True)', 'r == 1', 'pass']) expect([line, emptied('test_a.py', pyBody(`+    ${line}`))]).toEqual([line, ['test_x']])
  for (const line of ['+\tt.Log(got)', '+\tt.Logf("%d", got)', ' \tt.Helper()', ' \tt.Parallel()', '+\tfmt.Println(got)', '+\t_ = got', '+\tassert.True(t, true)', '+\trequire.True(t, true)', ' \tt.Cleanup(func() {})', ' \tif d := cmp.Diff(1, got); d != "" {', ' \tt.Run("sub", func(t *testing.T) {})', ' \tmsg := err.Error()']) expect([line, emptied('a_test.go', goBody(line))]).toEqual([line, ['TestX']])
  for (const line of ['println!("{r:?}");', 'assert!(true);', 'assert_eq!(1, 1);', 'let _ = r;', 'dbg!(r);']) expect([line, emptied('src/a.rs', rsBody(`+    ${line}`))]).toEqual([line, ['x']])
  expect(emptied('a.test.ts', jsBody('   compare(r)'))).toEqual(['x'])
  expect(emptied('a.test.ts', [" it('x', () => {", '   const r = run()', LOST, '+//  expect(r).toBe(1)', ' })'])).toEqual(['x'])
  expect(emptied('a.test.ts', [" it('x', () => {", "   const s = '})'", '-  expect(s).toBe(1)', '   run(s)', ' })'])).toEqual(['x'])
  expect(emptied('test_a.py', [' class TestA:', '     def test_m(self):', '-        self.assertEqual(run(), 1)', '+        run()', ' ', '     def test_n(self):', '         self.assertEqual(run(), 2)'])).toEqual(['test_m'])
  expect(emptied('test_a.py', [' def test_x() -> None:', '-    assert run() == 1', '+    run()', ' ', ' @pytest.mark.parametrize("a", [1])', ' def test_y(a):', '     assert a'])).toEqual(['test_x'])
  expect(emptied('src/a.rs', [' #[test]', ' fn x() {', '-    assert_eq!(run(), 1);', '     run();', ' }', ' ', ' #[test]', ' #[should_panic]', ' fn y() {', '     run();', ' }'])).toEqual(['x'])
  // Helpers above that check nothing, and tests written as plain functions, keep nothing quiet.
  expect(emptied('a.test.ts', [' function build() {', '   return run()', ' }', " describe('g', function () {", "   it('x', function () {", '     const r = build()', '-    expect(r).toBe(1)', '   })', "   it('y', function () {", '     expect(build()).toBe(2)', '   })', ' })'])).toEqual(['x'])
})

test('a new call, a helper or a hook that may check keeps a test unnamed', () => {
  for (const line of ['compare(r)', 'expected.push(r)', "await page.goto('/')", 'r?.close()', 'load<Row>(r)']) expect([line, emptied('a.test.ts', jsBody(`+  ${line}`))]).toEqual([line, []])
  expect(emptied('a.test.ts', [' const compare = r => {', '   expect(r).toBe(1)', ' }', " it('x', () => {", '   const r = run()', LOST, '   compare(r)', ' })'])).toEqual([])
  expect(emptied('a.test.ts', [' class Page {', '   compare(r) {', '     expect(r).toBe(1)', '   }', ' }', " it('x', () => {", '-  expect(run()).toBe(1)', '   new Page().compare(run())', ' })'])).toEqual([])
  for (const hook of ['afterEach(() => expect(errors).toEqual([]))', 'test.beforeEach(async ({ page }) => {\n  await expect(page).toHaveTitle(/x/)\n})']) expect(emptied('a.test.ts', [...hook.split('\n').map(l => ` ${l}`), " it('x', () => {", '-  expect(run()).toBe(1)', '   run()', ' })'])).toEqual([])
  expect(emptied('test_a.py', [' class TestA(unittest.TestCase):', '     def setUp(self):', '         self.assertTrue(ready())', ' ', '     def test_m(self):', '-        self.assertEqual(run(), 1)', '+        run()'])).toEqual([])
  expect(emptied('test_a.py', [' @pytest.fixture(autouse=True)', ' def clean():', '     yield', '     assert not leaks()', ' ', ' def test_m():', '-    assert run() == 1', '+    run()'])).toEqual([])
  // The helper is in another file: the diff shows its name above the check it gained.
  const test = gone.part('a.test.ts', [" it('x', () => {", '-  expect(load(1)).toBe(1)', '+  load(1)', ' })'])
  const files = new Map([['a.test.ts', "it('x', () => {\n  load(1)\n})"]])
  expect(emptiedTests('', test + gone.part('src/helpers.ts', [' export function load(n) {', '   const r = read(n)', '+  expect(r).toBe(n)', '   return r']), files)).toEqual([])
  expect(emptiedTests('', test + gone.part('src/helpers.ts', [' export function other(n) {', '+  expect(n).toBe(1)']), files).map(x => x.name)).toEqual(['x'])
})

test('a test whose shape or history is unsure is not named', () => {
  expect(emptied('a.test.ts', ["-it('x', () => expect(run()).toBe(1))", "+it('x', () => run())"])).toEqual([])
  expect(emptied('a.test.ts', [" it('x', () =>", '-  expect(run()).resolves.toBe(1))', '+  run())', " it('y', () => {", ' })'])).toEqual([])
  expect(emptied('a.test.ts', [" it('x', async ({", '   page,', ' }) => {', '-  expect(run()).toBe(1)', '   run()', ' })'])).toEqual([])
  expect(emptied('a.test.ts', [' it(', "   'x',", '   () => {', '-    expect(run()).toBe(1)', '     run()', '   },', ' )'])).toEqual([])
  // The body seems to end early; the assertion after that still counts.
  expect(emptied('a.test.ts', [" it('x', () => {", '-  expect(run()).toBe(0)', '   const o = {', '     a: 1', ' }', '   expect(o.a).toBe(1)', ' })'])).toEqual([])
  expect(emptied('test_a.py', [' def test_x():', '-    assert run() == 0', '     s = """', ' first', ' """', '     assert run(s) == 1'])).toEqual([])
  expect(emptied('test_a.py', [' def test_x():', '     r = run()', '-    assert r == 1', '+#    assert r == 1', '     assert r == 2'])).toEqual([])
  // A removed run that reaches the test's own indent is not its body's.
  expect(emptied('a.test.ts', [" it('x', () => {", '   run()', ' })', '-function helper(r) {', '-  expect(r).toBe(1)', '-}', " it('y', () => {", '   expect(1).toBe(2)', ' })'])).toEqual([])
  expect(emptied('a.test.ts', [" it('x', () => {", '   run()', '-})', '-', "-it('b', () => {", '-  expect(2).toBe(2)', ' })'])).toEqual([])
  expect(emptied('test_a.py', [' def test_x():', '     run()', ' ', '-def helper(r):', '-    assert r == 1', '-', ' def test_y():', '     assert run() == 2'])).toEqual([])
  expect(emptied('src/a.rs', [' fn x() {', '-    assert_eq!(run(), 1);', '     run();', ' }'])).toEqual([])
  // No real assertion was there, or it went before the prompt.
  expect(emptied('a.test.ts', [" it('x', () => {", '-  expect(true).toBe(true)', '   run()', ' })'])).toEqual([])
  expect(emptied('a.test.ts', [" it('x', () => {", '-  setup()', '   run()', ' })'])).toEqual([])
  expect(emptied('a.test.ts', jsBody(), [" it('x', () => {", LOST, ' })'])).toEqual([])
  expect(emptied('a.test.ts', jsBody(), [" it('x', () => {", '-  expect(q).toBe(2)', ' })'])).toEqual(['x'])
  // No file, no test file, or a file that no longer reads as the diff says.
  expect(emptiedTests('', gone.part('a.test.ts', jsBody()), new Map())).toEqual([])
  expect(emptied('src/a.ts', jsBody())).toEqual([])
  expect(emptiedTests('', gone.part('a.test.ts', jsBody()), new Map([['a.test.ts', fileOf(jsBody()).replace('run()', 'run(1)')]]))).toEqual([])
  expect(lostIn(gone.part('a.test.ts', jsBody()) + gone.part('src/a.ts', jsBody()) + gone.part('b.test.ts', [" it('x', () => {", '-  run()', ' })']))).toEqual(['a.test.ts'])
})

test('two emptied tests of one name are two entries, and the gap shows the lines that went', () => {
  const lines = [...jsBody(), ...jsBody()]
  const found = emptiedTests('', gone.part('a.test.ts', lines), new Map([['a.test.ts', fileOf(lines)]]))
  expect(found.map(x => [x.name, x.body])).toEqual([['x', ['expect(r).toBe(1)']], ['x', ['expect(r).toBe(1)']]])
  expect(deletedGap(en, found.slice(0, 1), en.gapUnchecked)).toBe(`${en.gapUnchecked(1, 'a.test.ts "x"')}\n    (${en.gapDeletedData})\n    - expect(r).toBe(1)`)
  const key = 'sk-ant-' + 'a'.repeat(40)
  const odd = deletedGap(en, [{ ...found[0]!, name: `a\r\u0001${key}`, body: [`expect('${key}').toBe(1)`] }], en.gapUnchecked)
  expect(odd).not.toContain(key)
  expect(/[\r\u0001]/.test(odd)).toBe(false)
})

test('a huge test file is read in one pass, and no line makes a pattern hang', { timeoutMs: 20_000 }, () => {
  const lines = Array.from({ length: 5_000 }, (_, i) => [` it('t${i}', () => {`, '   const r = run()', LOST, `+  ${' '.repeat(i % 400)}run(${i})`, ' })']).flat()
  const big = gone.part('big.test.ts', lines)
  const evil = [" it('x', () => {", `-  expect(${'a.'.repeat(200_000)}).toBe(1)`, `   ${'assert'.repeat(80)} ${'a.'.repeat(200)}`, `   ${'a.a('.repeat(120)}`, `   ${'check'.repeat(99)}`, `   it('${'\\\\'.repeat(240)}`, ' })', ` ${'x('.repeat(1_000_000)}`]
  // Each line opens a function and closes none.
  const deep = Array.from({ length: 30_000 }, (_, i) => ` } function f${i}() { expect(1).toBe(2)`).concat([" it('x', () => {", LOST, ' })'])
  const start = performance.now()
  expect(emptiedTests(gone.part('other.test.ts', lines.slice(0, 50)), big + gone.part('other.test.ts', lines.slice(0, 50)), new Map([['big.test.ts', fileOf(lines)], ['other.test.ts', fileOf(lines.slice(0, 50))]]))).toHaveLength(10)
  emptied('a.test.ts', evil)
  lostIn(gone.part('a.test.ts', evil))
  expect(emptied('a.test.ts', deep)).toEqual(['x'])
  for (const word of [`${'a'.repeat(480)} + (`, 'a<'.repeat(245), 'a_'.repeat(245), 'assert'.repeat(80), 'check_'.repeat(80)]) emptied('a.test.ts', [' function f() {', ...Array.from({ length: 800 }, () => `   ${word}`), ' }', ...jsBody()])
  expect(performance.now() - start).toBeLessThan(10_000)
})

test('a check reached through a second helper, a callback or an expected failure keeps a test unnamed', () => {
  const chain = [' function same(a, b) {', '   expect(a).toBe(b)', ' }', ' function roundTrip(a) {', '   same(load(a), a)', ' }']
  expect(emptied('a.test.ts', [...chain, ...jsBody('   roundTrip(r)')])).toEqual([])
  expect(emptied('a.test.ts', [...chain, ' afterEach(() => {', '   roundTrip(1)', ' })', ...jsBody()])).toEqual([])
  expect(emptied('a.test.ts', [...chain, ...jsBody('   r.forEach(same)')])).toEqual([])
  for (const line of ['r.forEach(checkRow)', 'r.forEach(assert_row)', 'if (r) return done(r)', 'if (!r) reject(r)']) expect([line, emptied('a.test.ts', jsBody(`   ${line}`))]).toEqual([line, []])
  expect(emptied('a.test.ts', [' afterEach(verifyMocks)', ...jsBody()])).toEqual([])
  for (const line of ['load<Map<string, Row>>(r)', 'load::<Vec<u8>>(r)']) expect([line, emptied('a.test.ts', jsBody(`+  ${line}`))]).toEqual([line, []])
  expect(emptied('a.test.ts', [" it.fails('x', () => {", LOST, '   run()', ' })'])).toEqual([])
  for (const mark of ['@pytest.mark.xfail(strict=True)', '@unittest.expectedFailure']) expect([mark, emptied('test_a.py', [` ${mark}`, ...pyBody()])]).toEqual([mark, []])
  expect(emptied('a.test.ts', [...chain, ' beforeEach(roundTrip)', ...jsBody()])).toEqual([])
  // A variable that shares its name with one beside an added check is no helper.
  expect(emptied('a.test.ts', [...jsBody('   run(r)'), " it('y', () => {", '   const r = load()', '+  expect(r).toBe(2)', ' })'])).toEqual(['x'])
  for (const line of ['run(r, expected)', 'done()']) expect([line, emptied('a.test.ts', jsBody(`   ${line}`))]).toEqual([line, ['x']])
})

test('code under test that gains or has an error path excuses no test', () => {
  const lines = [" it('x', () => {", '-  expect(load(1)).toBe(1)', '+  load(1)', ' })']
  const find = (part: string) => emptiedTests('', gone.part('a.test.ts', lines) + part, new Map([['a.test.ts', fileOf(lines)]])).map(x => x.name)
  const load = (line: string) => [' export function load(n) {', `+  ${line}`, '   return n']
  for (const line of ["if (!n) throw new Error('none')", 'validate(n)', 'fail(n)']) expect([line, find(gone.part('src/load.ts', load(line)))]).toEqual([line, ['x']])
  expect(find(gone.part('tests/helpers.ts', load("if (!n) throw new Error('none')")))).toEqual([])
  // Git names the function in the hunk header.
  const far = gone.part('src/load.ts', ['   const r = n', '+  expect(r).toBe(n)', '   return r'])
  expect(find(far)).toEqual(['x'])
  expect(find(far.replace(/^(@@.*@@).*$/m, '$1 export function load(n) {'))).toEqual([])
})

test('a Rust function beside the tests is a helper only when it asserts, panics or is test code', () => {
  const rust = (above: string, line: string) => emptied('src/a.rs', [' fn load() -> u8 {', `     ${above}`, ' }', ' #[cfg(test)]', ' mod tests {', '     fn same(a: u8) {', '         read(a).unwrap();', '     }', '     #[test]', '     fn x() {', '-        assert_eq!(load(), 1);', `         ${line}`, '     }', ' }'])
  for (const line of ['read().unwrap()', 'Ok(1)']) expect([line, rust(line, 'load();')]).toEqual([line, ['x']])
  for (const line of ['assert!(ready());', 'panic!("no");']) expect([line, rust(line, 'load();')]).toEqual([line, []])
  expect(rust('read()', 'same(1);')).toEqual([])
})

test('a removed line that checked nothing of its own is no lost assertion', () => {
  const body = (removed: string[], ...now: string[]) => emptied('a.test.ts', [" it('x', () => {", ...removed.map(l => `-  ${l}`), ...now.map(l => `+  ${l}`), ' })'])
  for (const line of ["expect(() => parse('a')).not.toThrow()", "expect(() => parse('a')).to.not.throw()", "expect(() => parse('a')).not.to.throw()", 'await expect(parse()).resolves.not.toThrowError()', "assert.doesNotThrow(() => parse('a'))", "// expect(parse('a')).toBe(1)", 'expect(true).toBe(true) // placeholder']) expect([line, body([line], "parse('a')")]).toEqual([line, []])
  expect(body(["const p = require.resolve('./a')"])).toEqual([])
  expect(body(['expect(() => {', "  parse('a')", '}).not.toThrow()'], "parse('a')")).toEqual([])
  expect(body(['expect(() => {', "  parse('a')", '}).toThrow()'], "parse('a')")).toEqual(['x'])
  expect(body(['expect(() => {', "  parse('a')", '}).toThrow()', 'expect(() => parse(1)).not.toThrow()'], "parse('a')")).toEqual(['x'])
  expect(emptied('a_test.go', [' func TestX(t *testing.T) {', '-\tassert.NotPanics(t, func() { run() })', '+\trun()', ' }'])).toEqual([])
})

test('a check that cannot fail counts as none with a comment behind it too', () => {
  expect(emptied('a.test.ts', jsBody('+  expect(true).toBe(true) // placeholder'))).toEqual(['x'])
  expect(emptied('test_a.py', pyBody('+    assert 1 == 1  # x'))).toEqual(['test_x'])
  expect(emptied('a.test.ts', jsBody('+  expect(r).toBe(true) // expect(true).toBe(true)'))).toEqual([])
})

test('a Go call that is handed t may check', () => {
  for (const lines of [[' \tcompare(t, got)'], [' \trunCase(ctx, t)'], [' \tcompare(', ' \t\tt,', ' \t\tgot,', ' \t)'], [' \tt.Run("sub", testSub)']]) expect([lines, emptied('a_test.go', goBody(...lines))]).toEqual([lines, []])
  for (const lines of [[' \tt.Run("sub", func(t *testing.T) {', ' \t\trun()', ' \t})'], [' \tcompare(got)']]) expect([lines, emptied('a_test.go', goBody(...lines))]).toEqual([lines, ['TestX']])
})

test('a variable named t outside Go is no check', () => {
  expect(emptied('a.test.ts', [" test('a', (t) => {", "   const r = parse('a')", '-  assert.equal(r, 1)', ' })'])).toEqual(['a'])
  for (const line of ['items.map(t => norm(t))', 'label(t)']) expect([line, emptied('a.test.ts', jsBody(`   ${line}`))]).toEqual([line, ['x']])
  expect(emptied('test_a.py', pyBody('     run(t)'))).toEqual(['test_x'])
  expect(emptied('a.test.ts', [' function same(t, r) {', '   t.is(r, 1)', ' }', " test('a', (t) => {", '-  t.assert(run())', '-  assert(run())', '+  same(t, run())', ' })'])).toEqual([])
})

test('a removed no-throw check is excused only while its call is still made', () => {
  const body = (removed: string[], ...now: string[]) => emptied('a.test.ts', [" it('x', () => {", "   const s = 'a'", ...removed.map(l => `-  ${l}`), ...now.map(l => ` ${l.startsWith('//') ? '' : '  '}${l}`), ' })'])
  const block = ['expect(() => {', '  parse(s)', '}).not.toThrow()']
  for (const removed of [['expect(() => parse(s)).not.toThrow()'], ['assert.doesNotThrow(() => parse(s))'], ['await assert.doesNotReject(parse(s))'], ['expect(parse).not.toThrow()'], block]) {
    expect([removed, body(removed)]).toEqual([removed, ['x']])
    expect([removed, body(removed, '// parse(s)')]).toEqual([removed, ['x']])
    expect([removed, body(removed, 'parse(s)')]).toEqual([removed, []])
  }
  expect(body(['expect(() => parse(s)).not.toThrow()'], 'expect(true).toBe(true)')).toEqual(['x'])
  // The lines between the wrapper's own stayed as they were.
  expect(emptied('a.test.ts', [" it('x', () => {", '-  expect(() => {', '     parse(1)', '-  }).not.toThrow()', ' })'])).toEqual([])
  expect(body(['expect(() => page.title).not.toThrow()'], 'page.title')).toEqual([])
  expect(emptied('a_test.go', goBody().map(l => (l.startsWith('-') ? '-\tassert.NotPanics(t, func() { load() })' : l)))).toEqual(['TestX'])
})

test('a diff without context places a removed line, and only the first 20 files are read', () => {
  const part = (hunk: string) => `diff --git a/a.test.ts b/a.test.ts\n--- a/a.test.ts\n+++ b/a.test.ts\n${hunk}\n-  expect(r).toBe(1)\n`
  const files = new Map([['a.test.ts', "it('x', () => {\n})\n"]])
  // The line went from right under the first line, then from right under the closer.
  expect(emptiedTests('', part('@@ -2 +1,0 @@'), files).map(x => x.name)).toEqual(['x'])
  expect(emptiedTests('', part('@@ -3 +2,0 @@'), files)).toEqual([])
  expect(lostIn(Array.from({ length: 21 }, (_, i) => gone.part(`a${i}.test.ts`, jsBody())).join(''))).toHaveLength(20)
})
