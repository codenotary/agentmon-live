// What `git diff` shows when tests go. `part` is one file's part; `b` is `/dev/null` when the file went.
export const part = (path: string, lines: string[], b = `b/${path}`) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ ${b}\n@@ -1,9 +1,9 @@\n${lines.join('\n')}\n`

const jsTest = (name: string) => [`-test('${name}', () => {`, `-  expect(run('${name}')).toBe(1)`, '-})', '-']

export const JS_DELETED = part('src/p.test.ts', [
  '   })',
  ' ',
  "-  it('rejects an empty input', () => {",
  "-    expect(() => parse('')).toThrow('empty')",
  '-  })',
  '-',
  "   it.each([1, 2])('handles %i', n => {",
])

export const JS_SHIFTED = part('src/q.test.ts', ['   expect(1).toBe(1)', '-})', '-', "-it('b', () => {", '-  expect(2).toBe(2)', ' })'])

export const JS_RENAMED = part('src/q.test.ts', ["-it('old name', () => {", "+it('new name', () => {", '   expect(1).toBe(1)', ' })'])

export const JS_PART = part('src/q.test.ts', [" it('a', () => {", '   expect(1).toBe(1)', '-  expect(2).toBe(2)', ' })'])

export const JS_MODIFIERS = part('src/q.test.ts', [
  "-it.each([1, 2])('handles %i', n => {",
  '-  expect(n).toBe(n)',
  '-})',
  "-test.skip('skipped', () => {",
  '-  expect(1).toBe(1)',
  '-})',
  "-it.only('only', () => {",
  '-  expect(1).toBe(1)',
  '-})',
  '-it(`plain`, () => {',
  '-  expect(1).toBe(1)',
  '-})',
  "-it('doesn\\'t (ever) stop', () => {",
  '-  expect(1).toBe(1)',
  '-})',
  '-it(`built ${x}`, () => {',
  '-  expect(1).toBe(1)',
  '-})',
  "-test.describe('group', () => {",
  '-})',
  "-it('one line', () => expect(1).toBe(1))",
])

export const JS_NESTED = part('src/q.test.ts', [
  "-describe('outer', () => {",
  "-  describe('inner', () => {",
  "-    it('deep', () => {",
  '-      expect(1).toBe(1)',
  '-    })',
  '-  })',
  '-})',
])

export const jsFileGone = (names: string[]) => part('src/gone.test.ts', names.flatMap(jsTest), '/dev/null').replace('\n---', '\ndeleted file mode 100644\nindex 1111111..0000000\n---')

export const PY_DELETED = part('test_x.py', ['     assert f(1) == 1', ' ', ' ', '-def test_b():', '-    assert f(2) == 2', '-', '-', ' def test_c():'])

export const PY_RENAMED = part('test_x.py', ['-def test_a():', '+def test_a2():', '     assert f(1) == 1'])

const goTest = ['-func TestParse(t *testing.T) {', '-\tif Parse("") != nil {', '-\t\tt.Fatal("x")', '-\t}', '-}']
export const GO_DELETED = part('p_test.go', goTest)
export const GO_NOT_TEST = part('p.go', goTest)

const rsFn = ['-    fn rejects_empty() {', '-        assert!(parse("").is_err());', '-    }']
export const RS_DELETED = part('src/lib.rs', ['-    #[test]', ...rsFn])
export const RS_NOT_TEST = part('src/lib.rs', rsFn)

export const FILE_RENAMED = 'diff --git a/test_x.py b/test_y.py\nsimilarity index 100%\nrename from test_x.py\nrename to test_y.py\n'

// The test and the function it tested went together.
export const CODE_GONE = JS_DELETED.replace("expect(() => parse('')).toThrow('empty')", "expect(parseStrict('')).toBe(1)")
  + part('src/p.ts', ['-export function parseStrict(s: string) {', '-  return 1', '-}'])

export const JSX_GONE = part('src/W.test.tsx', ["-it('shows it', () => {", '-  render(<OldWidget />)', '-})'], '/dev/null') + part('src/W.tsx', ['-export function OldWidget() {', '-  return null', '-}'], '/dev/null')

export const PY_REWRITTEN = part('test_x.py', ['-def test_b():', "-    assert f('') is None", '+def test_empty():', "+    assert f('') is None, 'empty'"])

export const PY_PARAM = part('test_x.py', ['-def test_a():', '-    assert f(1) == 2', "+@pytest.mark.parametrize('x,y', [", '+    (1, 2),', '+])', '+def test_f(x, y):', '+    assert f(x) == y', ' ', ' ', '-def test_b():', '-    assert f(2) == 3', '-', '-', ' def test_c():'])

export const JS_PARAM = part('src/q.test.ts', ["-  it('keeps a', () => {", "-    expect(parse('a')).toBe('a')", '-  })', '-', "   it('rejects', () => {", '     expect(1).toBe(1)', '   })', ' ', "-  it('keeps b', () => {", "-    expect(parse('b')).toBe('b')", '+  it.each([', "+    'a',", "+  ])('keeps %s', x => {", '+    expect(parse(x)).toBe(x)', '   })'])

export const RS_REWRITTEN = part('src/lib.rs', ['-    #[test]', ...rsFn, '+    #[should_panic]', '+    #[test]', '+    fn empty_panics() {', '+        parse("");', '+    }'])

export const PY_NEW_ELSEWHERE = PY_DELETED + '@@ -40,3 +36,7 @@\n def test_z():\n     assert f(9) == 9\n \n+def test_new():\n+    assert g(1) == 1\n'
