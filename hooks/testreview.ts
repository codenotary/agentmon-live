import type { EngineInterface } from 'claude-code'

import type { TestEdit, TestLine, TestReview } from '../types'
import { mask } from './format'
import { partsByFile } from './git'
import type { Strings } from './i18n'

const TEST_PATH = /(?:^|\/)(?:__tests__|tests?|spec)\/|(?:\.|_)(?:test|spec)\.\w+$|(?:^|\/)test_[^/]*\.py$/i
export const isTestPath = (path: string) => TEST_PATH.test(path)

const ASSERT = /\b(?:expect|assert\w*|should|require\.[A-Z]\w*|self\.assert\w+|t\.(?:Error|Fatal)\w*)\s*[(.!]|^\s*assert\s/g
const SKIP = /\b(?:it|test|describe|context|suite|specify)(?:\.\w+)?\.(?:skip|only|todo)\b|\b(?:this|pytest)\.skip\(|\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(|@pytest\.mark\.(?:skip|xfail)|@unittest\.skip|\bt\.Skip\w*\(|#\[ignore|@Ignore\b|@Disabled\b/g
const COMMENT = /^\s*(?:\/\/|#(?!\[)|\*)/

const KEEP_LINES = 5
const LINE_ROOM = 160
export const KEEP_FILES = 20

const codeLines = (text: string) => text.split('\n').map(line => line.trim()).filter(line => line && !COMMENT.test(line))
const isAssert = (line: string) => line.search(ASSERT) >= 0
const skipCount = (lines: readonly string[]) => lines.reduce((n, line) => n + (line.match(SKIP)?.length ?? 0), 0)
const shown = (line: string) => mask(line).slice(0, LINE_ROOM)

// The lines of `a` not matched by one in `b`, so one of two equal assertions going is seen.
function minus(a: readonly string[], b: readonly string[]): string[] {
  const left = [...b]
  return a.filter(line => {
    const i = left.indexOf(line)
    if (i < 0) return true
    left.splice(i, 1)
    return false
  })
}

export type Weakening = { removed: number; skips: number; changed: number; lines: TestLine[] }

// An assertion on a line the edit took away, with one it put in: edited, so the test may have been made to pass. Only added lines are quiet.
// shortcut: patterns, not a parser; this only asks for a look, so upgrade only if it misleads.
export function weakening(before: string, after: string): Weakening {
  const old = codeLines(before)
  const now = codeLines(after)
  const gone = minus(old, now).filter(isAssert)
  const added = minus(now, old).filter(isAssert)
  const changed = Math.min(gone.length, added.length)
  const skipped = minus(now, old).filter(line => line.search(SKIP) >= 0)
  const lines: TestLine[] = [
    ...gone.map((line, i) => ({ before: shown(line), ...(i < changed ? { after: shown(added[i]!) } : {}) })),
    ...skipped.map(line => ({ after: shown(line) })),
  ]
  return { removed: gone.length - changed, skips: Math.max(0, skipCount(now) - skipCount(old)), changed, lines: lines.slice(0, KEEP_LINES) }
}

// What an edit call takes out of a test file, read before it runs. An edit's strings can be a fragment (`toBe(5)`), so the whole file is compared when it can be read.
// A shell command that edits a file is not seen.
export async function weakeningOf($: EngineInterface, e: { tool: string }, path: string): Promise<Weakening> {
  const input = e as { old_string?: unknown; new_string?: unknown; edits?: unknown; content?: unknown; replace_all?: unknown }
  const text = (x: unknown) => String(x ?? '')
  const file = await $.fs.read(path).catch(() => '')
  if (e.tool === 'Write') return weakening(file, text(input.content))
  const edits = Array.isArray(input.edits) ? (input.edits as (typeof input)[]) : [input]
  if (file && edits.every(x => file.includes(text(x.old_string)))) {
    const after = edits.reduce((now, x) => (x.replace_all ? now.replaceAll(text(x.old_string), () => text(x.new_string)) : now.replace(text(x.old_string), () => text(x.new_string))), file)
    return weakening(file, after)
  }
  return weakening(edits.map(x => text(x.old_string)).join('\n'), edits.map(x => text(x.new_string)).join('\n'))
}

export const NOTHING: Weakening = { removed: 0, skips: 0, changed: 0, lines: [] }

// Edits of one file add up, across turns, until the person puts the list away.
export function mergeEdit(files: readonly TestEdit[], path: string, found: Weakening, at: number): TestEdit[] {
  const old = files.find(f => f.path === path)
  const merged: TestEdit = {
    path,
    at,
    removed: (old?.removed ?? 0) + found.removed,
    skips: (old?.skips ?? 0) + found.skips,
    changed: (old?.changed ?? 0) + found.changed,
    lines: [...(old?.lines ?? []), ...found.lines].slice(-KEEP_LINES),
  }
  return [...files.filter(f => f !== old), merged].slice(-KEEP_FILES)
}

export const isFlagged = (f: TestEdit) => f.removed > 0 || f.skips > 0 || (f.changed ?? 0) > 0

// Worth a person's look: a passing run after test edits that removed or changed checks, or that ran fewer tests than before.
export const needsReview = (r: TestReview) => r.isGreen && (r.dropped.length > 0 || r.files.some(isFlagged))

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1)
export function editLine(t: Strings, f: TestEdit): string {
  const parts = [[t.testEdit.removed, f.removed], [t.testEdit.changed, f.changed ?? 0], [t.testEdit.skips, f.skips]].filter(([, n]) => Number(n) > 0).map(([word, n]) => `${word} ${n}`)
  return `${fileName(f.path)}: ${parts.join(', ') || t.testEdit.plain}`
}
export const lineText = (l: TestLine) => [l.before !== undefined ? `- ${l.before}` : '', l.after !== undefined ? `+ ${l.after}` : ''].filter(Boolean)
export const droppedLines = (t: Strings, r: TestReview) => r.dropped.map(d => t.gapDropped(d.command, d.ran, d.skipped, d.ranNow, d.skippedNow))
export const reviewText = (t: Strings, r: TestReview) => [...r.files.filter(isFlagged).map(f => editLine(t, f)), ...droppedLines(t, r)].join('; ')

// `name` is a string literal (`isQuoted`, JS/TS) or an identifier; `body` holds the test's code lines, trimmed; `by` the tests that replaced it before the prompt.
export type DeletedTest = { path: string; name: string; isQuoted: boolean; body: string[]; by?: string[] }

// The last group is the test's name.
// shortcut: patterns and indentation, not a parser: a test on one line, a title on its own line, Go subtests and table rows are not seen; upgrade when a real deletion is missed.
const JS_TEST = /^\s*(?:[xf]?it|x?test|specify)(?:\.(?:skip|only|each|concurrent|sequential|failing|fails|todo|fixme|skipIf|runIf|if))*(?:\([^)]*\))?\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])+)\1/
const PY_TEST = /^\s*(?:async\s+)?def\s+(test\w*)\s*\(/
const GO_TEST = /^func\s+((?:Test|Fuzz|Example)\w*)\s*\(/
const RS_FN = /^\s*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)\s*[(<]/
const RS_ATTR = /^\s*#\[/
const RS_TEST = /^\s*#\[(?:\w+::)*test\b/

function testHead(path: string): RegExp | undefined {
  if (/_test\.go$/.test(path)) return GO_TEST
  // Rust tests sit beside the code.
  if (/\.rs$/.test(path)) return RS_FN
  if (!isTestPath(path)) return undefined
  return /\.[cm]?[jt]sx?$/.test(path) ? JS_TEST : /\.py$/.test(path) ? PY_TEST : undefined
}

export const indentOf = (text: string) => text.search(/\S/)
const TEST_START = /^\s*(?:(?:[xf]?it|x?test|specify)[.(]|(?:async\s+)?def\s+test|func\s+(?:Test|Fuzz|Example)|#\[(?:\w+::)*test\b)/
const PARAMETRIZED = /^\s*(?:(?:[xf]?it|x?test|specify)(?:\.\w+)*\.each\b|@pytest\.mark\.parametrize\b)/

// Setup lines are shared between tests, so most of the assertions must be back too.
const isMostly = (test: DeletedTest, isBack: (line: string) => boolean) => {
  const real = test.body.filter(l => /\w/.test(l))
  const asserts = real.filter(isAssert)
  return [real, ...(asserts.length > 0 ? [asserts] : [])].every(lines => lines.filter(isBack).length * 2 > lines.length)
}

const namesIn = (lines: readonly string[], head: RegExp) => new Set(lines.map(l => head.exec(l)?.at(-1)))

// The removed tests the lines added in their place do not stand for: a parametrized test stands for all, any other for one, first the one whose name or lines it kept.
function unreplaced(run: readonly DeletedTest[], added: readonly string[], head: RegExp): DeletedTest[] {
  if (added.some(l => PARAMETRIZED.test(l))) return []
  const names = namesIn(added, head)
  const lines = new Set(added)
  const left = run.filter(x => !names.has(x.name) && !isMostly(x, l => lines.has(l)))
  const spare = added.filter(l => TEST_START.test(l)).length - (run.length - left.length)
  return left.slice(0, Math.max(0, left.length - Math.max(0, spare)))
}

// The tests a diff takes out whole, in one pass; one partly edited or only renamed keeps lines as context, and one with a new test in its place was rewritten: `withReplaced` lists that too, with the new names, unless it kept its own.
export function removedTests(diff: string, withReplaced = false): DeletedTest[] {
  const out: DeletedTest[] = []
  for (const [path, part] of partsByFile(diff)) {
    const head = testHead(path)
    if (!head) continue
    const all = part.split('\n')
    let isAttr = false
    let open: { indent: number; test: DeletedTest }[] = []
    let run: DeletedTest[] = []
    let added: string[] = []
    const flush = () => {
      const names = namesIn(added, head)
      out.push(...(withReplaced ? run.filter(x => !names.has(x.name)).map(x => ({ ...x, by: [...names].flatMap(n => n ?? []) })) : unreplaced(run, added, head)))
      run = []
      added = []
    }
    const close = (end: string, from: number) => {
      const endAt = indentOf(end.slice(1))
      while (open.length > 0 && open.at(-1)!.indent >= from) {
        const { indent, test } = open.pop()!
        // Git may show the closer of the test above as removed and this test's own as context.
        const isWhole = head === PY_TEST
          ? test.body.length > 0 && !(/^[ +]/.test(end) && endAt > indent)
          : endAt === indent && /^[)}\]]/.test(end.slice(1).trim()) && (end.startsWith('-') || (end.startsWith(' ') && test.body.length > 0))
        if (isWhole || withReplaced) run.push(test)
      }
    }
    for (const line of all.slice(all.findIndex(l => l.startsWith('@@')) + 1)) {
      // `\ No newline at end of file`
      if (line.startsWith('\\')) continue
      const text = line.slice(1)
      if (!line.startsWith('-')) {
        // Git may keep the `#[test]` of a removed test as context.
        isAttr = head === RS_FN && line.startsWith(' ') && RS_ATTR.test(text) && (isAttr || RS_TEST.test(text))
        close(line, 0)
        if (line.startsWith('+')) added.push(text.trim())
        else flush()
        continue
      }
      const indent = indentOf(text)
      if (indent < 0) continue
      close(line, indent)
      if (head === RS_FN && RS_ATTR.test(text)) {
        isAttr ||= RS_TEST.test(text)
        continue
      }
      const wasAttr = isAttr
      isAttr = false
      const name = head.exec(text)?.at(-1)
      if (name === undefined || (head === RS_FN && !wasAttr) || (head === JS_TEST && name.includes('${'))) open.at(-1)?.test.body.push(...codeLines(text))
      else open.push({ indent, test: { path, name, isQuoted: head === JS_TEST, body: [] } })
    }
    close('', 0)
    flush()
  }
  return out
}

// The lines that start a test, by index; a Rust fn only below a test attribute.
function headsIn(head: RegExp, lines: readonly string[]): { at: number; name: string }[] {
  let isAttr = false
  return lines.flatMap((text, at) => {
    if (RS_ATTR.test(text)) {
      isAttr ||= RS_TEST.test(text)
      return []
    }
    const wasAttr = isAttr
    isAttr = false
    const name = head.exec(text)?.at(-1)
    return name !== undefined && (head !== RS_FN || wasAttr) ? [{ at, name }] : []
  })
}

// How many of the lines git found for a test's name hold a test of that name.
export function testsHeld(test: DeletedTest, lines: readonly string[]): number {
  return test.isQuoted ? lines.filter(l => !COMMENT.test(l)).length : headsIn(testHead(test.path)!, lines).filter(h => h.name === test.name).length
}

export const KEEP_DELETED = 10
const callsOf = (line: string) => (line.match(/[\w.]+(?=\()/g) ?? []).join(' ')
const addedLines = (diff: string) => diff.split('\n').filter(l => /^\+(?!\+\+)/.test(l)).map(l => l.slice(1).trim())

// The tests gone since the prompt, from the diffs against the prompt's commit then and now. Most of a body added back is a rename or a merge; in a file that gained a parametrized test, the same calls with other values are too.
// shortcut: the first 10 only, a new test in a deleted one's place hides it, and one retitled and moved to a new untracked file, moved out of the session folder, merged into a Go table test, or moved in Rust with five or more attributes reads as deleted; upgrade when the count or a false send-back matters.
export function deletedTests(before: string, since: string): DeletedTest[] {
  const key = (x: DeletedTest) => `${x.path}\0${x.name}`
  const old = new Map(removedTests(before, true).map(x => [key(x), x.by ?? []]))
  const added = new Set(addedLines(since))
  const calls = new Map([...partsByFile(since)].filter(([, part]) => addedLines(part).some(l => PARAMETRIZED.test(l))).map(([path, part]) => [path, new Set(addedLines(part).map(callsOf).filter(Boolean))]))
  return removedTests(since).map(x => ({ ...x, by: old.get(key(x)) })).filter(x => x.by?.length !== 0 && !isMostly(x, l => added.has(l) || !!calls.get(x.path)?.has(callsOf(l)))).slice(0, KEEP_DELETED)
}

const JS_BLOCK = /^\s*(?:[xf]?describe|context|suite|test\.describe)(?:\.\w+)*(?:\([^)]*\))?\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])+)\1/
const JS_OFF = /^\s*(?:(?:[xf](?:it|describe)|xtest)\b|(?:it|test|specify|describe|context|suite)(?:\.\w+)*\.(?:skip|only|todo|fixme)\b)/
const JS_ONLY = /^\s*(?:f(?:it|describe)\s*[.(]|(?:it|test|specify|describe|context|suite)(?:\.\w+)*\.only\b)/
const PY_CLASS = /^\s*class\s+(\w+)/
const PY_OFF = String.raw`(?:(?:(?:pytest\.)?mark\.skip|unittest\.skip)\b|(?:pytest\.)?mark\.xfail\b(?!\(\s*(?!\w+\s*=[^=])[^)\s]))`
const PY_MARK = new RegExp(String.raw`^\s*@(?:skip\s*\(|${PY_OFF})`)
const PY_FILE = new RegExp(String.raw`^pytestmark\s*=.*${PY_OFF}`)
const RS_MARK = /^\s*#\[ignore\b/
const PY_BODY = /^\s*(?:pytest\.skip|self\.skipTest)\(/
const GO_BODY = /^\s*(?:t|tb|f)\.Skip(?:f|Now)?\(/
const BETWEEN = /^\s*[@#)\]]/

// The tests a diff switches off, in one pass: a JS/TS title that gains a skip, a file's first `only`, a marker added above an unchanged test, or a skip added straight in its body.
// shortcut: only a test whose first line git shows unchanged (Go: also names in the hunk header), or a JS/TS title kept on the removed line, so a renamed, moved or far-below skip, or a `pytestmark` list over several lines, is not seen; test-like text in a string or block comment, or a new `only` far from an older one, is; upgrade when a real skip is missed or a false one sent back.
export function offTests(diff: string, hadOnly: ReadonlySet<string> = new Set()): DeletedTest[] {
  const out: DeletedTest[] = []
  for (const [path, part] of partsByFile(diff)) {
    const head = testHead(path)
    if (!head) continue
    const all = part.split('\n')
    const from = all.findIndex(l => l.startsWith('@@'))
    const off = (name: string, line: string) => out.push({ path, name, isQuoted: head === JS_TEST, body: [line.trim()] })
    const mark = head === PY_TEST ? PY_MARK : head === RS_FN ? RS_MARK : undefined
    const inBody = head === PY_TEST ? PY_BODY : head === GO_TEST ? GO_BODY : undefined
    // Per title: lines that lost a running test, lost a switched-off one, and the ones that now switch it off.
    const titles = new Map<string, { plain: number; off: number; now: string[] }>()
    const late: { name: string; line: string }[] = []
    const wasOff = new Set<string>()
    let pending: { indent: number; line: string } | undefined
    let current: { name: string; indent: number; body?: number } | undefined
    let isMarked = false
    for (const line of all.slice(Math.max(from, 0))) {
      if (line.startsWith('\\')) continue
      const text = line.slice(1)
      const isAdded = line.startsWith('+')
      if (line.startsWith('@@')) {
        // Git names the function a hunk starts in; gofmt puts its body at one tab.
        const name = head === GO_TEST ? GO_TEST.exec(line.replace(/^@@.*?@@ ?/, ''))?.[1] : undefined
        current = name === undefined ? undefined : { name, indent: 0, body: 1 }
        pending = undefined
        isMarked = false
        continue
      }
      const title = line.startsWith(' ') ? undefined : head === JS_TEST ? (JS_TEST.exec(text) ?? JS_BLOCK.exec(text))?.at(-1) : head === PY_TEST && PY_FILE.test(text) ? 'pytestmark' : undefined
      if (title !== undefined) {
        const c = titles.get(title) ?? { plain: 0, off: 0, now: [] }
        titles.set(title, c)
        const isOff = head !== JS_TEST || JS_OFF.test(text)
        if (!isAdded) c[isOff ? 'off' : 'plain'] += 1
        else if (isOff) c.now.push(text)
      }
      if (head === JS_TEST) continue
      if (!isAdded && mark?.test(text)) isMarked = true
      const indent = indentOf(text)
      if (!isAdded && current && indent <= (current.body ?? indent) && inBody?.test(text)) wasOff.add(current.name)
      if (line.startsWith('-') || indent < 0) continue
      const name = (head.exec(text) ?? (head === PY_TEST ? PY_CLASS.exec(text) : null))?.at(-1)
      if (name !== undefined) {
        if (pending && !isAdded && !isMarked && indent === pending.indent) off(name, pending.line)
        pending = undefined
        isMarked = false
        current = isAdded ? undefined : { name, indent, body: head === GO_TEST ? indent + 1 : undefined }
        continue
      }
      if (isAdded && mark?.test(text)) {
        pending ??= { indent, line: text }
        continue
      }
      if (pending && !(indent > pending.indent || BETWEEN.test(text))) pending = undefined
      if (!current) continue
      if (indent <= current.indent) {
        current = undefined
        continue
      }
      current.body ??= indent
      if (isAdded && indent === current.body && inBody?.test(text)) late.push({ name: current.name, line: text })
    }
    for (const x of late) if (!wasOff.has(x.name)) off(x.name, x.line)
    const isNew = all.slice(0, Math.max(from, 0)).some(l => l.startsWith('new file mode'))
    // A new `only` switches the others off, unless one already did.
    const isFirstOnly = head === JS_TEST && !isNew && !hadOnly.has(path) && !all.slice(Math.max(from, 0)).some(l => /^[- ]/.test(l) && JS_ONLY.test(l.slice(1)))
    for (const [name, c] of titles) {
      const ran = head === JS_TEST ? c.plain : isNew ? 0 : 1
      const n = Math.max(0, Math.min(c.now.length - c.off, ran))
      for (const [i, line] of c.now.entries()) if (i < n || (isFirstOnly && JS_ONLY.test(line))) off(name, line)
    }
  }
  return out
}

const tally = (keys: readonly string[]) => {
  const n = new Map<string, number>()
  for (const k of keys) n.set(k, (n.get(k) ?? 0) + 1)
  return n
}
const take = (left: Map<string, number>, key: string) => {
  const n = left.get(key) ?? 0
  left.set(key, n - 1)
  return n > 0
}

// The tests switched off since the prompt: the ones the diff now shows less the ones it showed at the prompt.
export function skippedTests(before: string, since: string): DeletedTest[] {
  const name = (x: DeletedTest) => `${x.path}\0${x.name}`
  const line = (x: DeletedTest) => `${x.path}\0${x.body[0]}`
  const parts = [...partsByFile(before)]
  const was = offTests(before)
  const now = offTests(since, new Set(parts.filter(([, part]) => addedLines(part).some(l => JS_ONLY.test(l))).map(([path]) => path)))
  // The added lines less those of the tests found: a skip at the prompt whose test was out of sight is still here.
  const loose = (all: readonly (readonly [string, string])[], found: readonly DeletedTest[]) => {
    const left = tally(all.flatMap(([path, part]) => addedLines(part).map(l => `${path}\0${l}`)))
    for (const x of found) take(left, line(x))
    return left
  }
  const hidden = loose(parts, was)
  const still = loose([...partsByFile(since)], now)
  const names = tally(was.map(name))
  return now.filter(x => {
    if (take(names, name(x))) return false
    const n = hidden.get(line(x)) ?? 0
    if (n <= (still.get(line(x)) ?? 0)) return true
    hidden.set(line(x), n - 1)
    return false
  })
}

const DEFINITION = /\b(?:function\*?|def|func|fn|class|const)\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)|^[-+]\s*(?:(?:public|private|protected|static|async|get|set)\s+)*(?!(?:if|for|while|switch|catch|with)\b)([A-Za-z_]\w*)\([^)]*\)\s*(?::[^={]*)?\{\s*$/
const definedIn = (lines: readonly string[]) => lines.flatMap(l => DEFINITION.exec(l)?.slice(1).filter(Boolean) ?? [])

// Whether the diff takes a function or class the test calls, or draws as JSX, out of the code.
// shortcut: by name only: a second definition elsewhere, one moved to a new untracked file, or a Rust helper only tests used reads as removed code; upgrade when that hides a deletion.
export function codeGone(diff: string): (test: DeletedTest) => boolean {
  const code = [...partsByFile(diff)].filter(([path]) => !isTestPath(path)).flatMap(([, part]) => part.split('\n').filter(l => /^-(?!--)/.test(l)))
  const kept = new Set([...definedIn(diff.split('\n').filter(l => /^\+(?!\+\+)/.test(l))), ...removedTests(diff).filter(x => !x.isQuoted).map(x => x.name)])
  const gone = new Set(definedIn(code).filter(name => !kept.has(name)))
  return test => [...test.body.join('\n').matchAll(/\b([A-Za-z_]\w*)\s*\(|<([A-Za-z_]\w*)/g)].some(m => gone.has(m[1] ?? m[2]!))
}

export const LINE_MAX = 500
const MAX_OPEN = 20
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/
// Wider than ASSERT on purpose: whatever may check keeps a test out of the list.
const CHECK = /(?:assert|expect|should|verif|equal|throw)\w*\s*[(!]|(?:\b|_)(?:must|check|validat|ensure|require|invariant|fail|fatal|panic|exit|unwrap|unreachable|raise|warns|reject|ok|snapshot|wait(?:For|Until)|(?:get|find)(?:All)?By)\w*\s*[(!]|\b(?:expect|assert|should|require|is|cy)\.|\bdone\([^)]|\b(?:throw|raise)\s|^\s*assert\s|#\[should_panic/i
// Go: testify through an object (`a.NoError(err)`), and every `t.` call but the ones that only log or set up. Any language: a check passed by name (`rows.forEach(checkRow)`).
const CHECK_CASED = /[(,]\s*(?:assert|expect|check|verify|validate|ensure)[A-Z_]\w*\s*[,)]|\.(?:No)?Error\w*\([^)]|\.(?:Not)?(?:Nil|Empty|Zero|Contains|True|False|Panics|Eventually|ElementsMatch|JSONEq)\w*\(|\bt\.(?![Ll]og|[Ss]kip|Run\b.*\bfunc\b|(?:Helper|Parallel|Cleanup|TempDir|Setenv|Name|Context|Chdir|Deadline|Output|Attr)\b)\w/
// Go only: elsewhere `t` is any variable.
const HANDED_T = /(?:^|[(,])\s*t\s*[,)]/
// A test that hands back a result fails through it.
const RETURNS = /->\s*(?!None\b)\w/
// A test that must fail to pass, by its first line or a marker above it.
const MUST_FAIL = /\.fail(?:s|ing)\b|\bxfail\b|\bexpectedFailure\b/
// A check on fixed values cannot fail.
const TRIVIAL = /^(?:(?:await\s+)?expect\((true|false|null|\d+)\)\.to(?:Be|Equal|StrictEqual)\(\1\)|expect\((?:true|1)\)\.toBe(?:Truthy|Defined)\(\)|(?:self\.assertTrue\(|(?:assert|require)\.True\(t,\s*|assert(?:\.ok|!)?\s*\(?)(?:true|True|1)\)?|(?:self\.assertEqual|(?:assert|require)\.(?:Equal|equal|strictEqual)|assert_eq!)\((?:t,\s*)?(true|True|\d+),\s*\2\)|assert\s+(True|\d+)\s*==\s*\3);?$/
const isTrivial = (line: string) => TRIVIAL.test(line.replace(/(?:\/\/|#).*/, '').trim())
// Says no more than the bare call it wraps, while that call is still made.
const NO_THROW = /\.(?:not\.to(?:Throw|\.throw)|to\.not\.throw|doesNot(?:Throw|Reject)|NotPanics)/
const WRAPPER = /^(?:expect|assert|require|resolves|not|to|throw\w*|toThrow\w*|doesNot\w+|NotPanics\w*|await|async|function|func|t)$/
const HOOK = /^\s*(?:(?:test\.)?(?:before|after)(?:Each|All)?\s*\(|def\s+(?:setUp|tearDown|setup_method|teardown_method|setup_function|teardown_function)\b)/
const AUTOUSE = /\bautouse\s*=\s*True/
const CLOSER = /^\s*[)}\]]/
const NO_CALL = /^(?:if|for|while|switch|catch|function|return|await|typeof|match|def|fn|func|async|new|in|of|and|or|not|elif|lambda|e?print\w*|log\w*|info|debug|warn|error|trace|dbg|puts|pprint)$/i

const isBlank = (line: string) => indentOf(line) < 0
const isLost = (line: string) => !COMMENT.test(line) && isAssert(line) && !isTrivial(line)
const isCheck = (line: string) => line.length > LINE_MAX || (!COMMENT.test(line) && (CHECK.test(line) || CHECK_CASED.test(line)) && !isTrivial(line))
const CALL = /(?<![\w$])([A-Za-z_$][\w$]*)(?:::)?(?:<[^<>()]*(?:<[^<>()]*>[^<>()]*)*>)?\s*!?\(/g
const BY_NAME = /(?:\.(?:forEach|map|then|each)|\b(?:before|after)\w*)\(([\w$]+)\)/g
const callsIn = (line: string) => [...line.matchAll(CALL), ...line.matchAll(BY_NAME)].map(m => m[1]!)

// The assertions among removed lines, less the no-throw checks whose call the body still makes; one over several lines is judged with its closing line.
function lostOf(gone: readonly string[], body: readonly string[]): string[] {
  const made = new Set(gone.some(l => NO_THROW.test(l)) ? body.filter(l => !COMMENT.test(l)).flatMap(l => [...callsIn(l), ...[...l.matchAll(/\.([\w$]+)/g)].map(m => m[1]!)]) : [])
  return gone.filter((line, i) => {
    if (!isLost(line)) return false
    let end = i
    if (/[({]$/.test(line.trimEnd())) do end += 1; while (end < gone.length && (isBlank(gone[end]!) || indentOf(gone[end]!) > indentOf(line)))
    if (!NO_THROW.test(gone[end] ?? '')) return true
    const words = gone.slice(i, end + 1).flatMap(l => l.match(/[\w$]+/g) ?? []).filter(w => !WRAPPER.test(w))
    return words.length > 0 && !words.some(w => made.has(w))
  })
}

// Each run of removed lines by the line of the current file it sat before, and the lines the diff added; stale when `file` does not read as the diff says.
export function sides(part: string, file?: readonly string[]) {
  const runs = new Map<number, string[]>()
  const added = new Set<number>()
  let n = 0
  let isStale = false
  for (const line of part.replace(/\n$/, '').split('\n')) {
    const hunk = HUNK.exec(line)
    if (hunk) n = Number(hunk[1]) + (hunk[2] === '0' ? 1 : 0)
    if (hunk || n === 0 || line.startsWith('\\')) continue
    if (line.startsWith('-')) {
      if (!runs.has(n)) runs.set(n, [])
      runs.get(n)!.push(line.slice(1))
      continue
    }
    if (line.startsWith('+')) added.add(n)
    isStale ||= file !== undefined && file[n - 1] !== line.slice(1).replace(/\r$/, '')
    n += 1
  }
  return { runs, added, isStale }
}

// The test files a diff takes an assertion out of: the ones worth reading.
export const lostIn = (diff: string) => [...partsByFile(diff)].filter(([path, part]) => testHead(path) && part.split('\n').some(l => l.startsWith('-') && isLost(l.slice(1)))).map(([path]) => path).slice(0, KEEP_FILES)

// Code under test may throw or unwrap with no check in it, so only a real assertion counts there.
const holds = (path: string) => (isTestPath(path) ? isCheck : isLost)

// The functions of a file that hold a check or call one that does; `''` stands for a hook around every test.
function asserting(path: string, lines: readonly string[]): Set<string> {
  const out = new Set<string>()
  let isHit = holds(path)
  const callers = new Map<string, Set<string>>()
  const open: { names: string[]; indent: number }[] = []
  for (const line of lines) {
    const indent = indentOf(line)
    if (indent < 0) continue
    while (open.length > 0 && indent <= open.at(-1)!.indent && !CLOSER.test(line)) open.pop()
    const names = HOOK.test(line) ? [''] : TEST_START.test(line) || JS_BLOCK.test(line) || line.length > LINE_MAX ? [] : definedIn([`+${line}`])
    if (names.length > 0 && open.length < MAX_OPEN) open.push({ names, indent })
    const around = open.flatMap(x => x.names)
    if (/^\s*#\[cfg\(test\)/.test(line)) isHit = isCheck
    if (isHit(line) || /\bpanic!/.test(line)) for (const name of around) out.add(name)
    else if (around.length > 0) for (const call of callsIn(line)) {
      if (!callers.has(call)) callers.set(call, new Set())
      for (const name of around) callers.get(call)!.add(name)
    }
    if (AUTOUSE.test(line)) out.add('')
  }
  // A set also walks what is added on the way.
  for (const name of out) for (const caller of callers.get(name) ?? []) out.add(caller)
  return out
}

// The functions a diff puts a check into, by the names its hunks show.
function gained(diff: string): Set<string> {
  const out = new Set<string>()
  let names: string[] = []
  let isHit = false
  const flush = () => {
    if (isHit) for (const name of names) out.add(name)
    names = []
    isHit = false
  }
  for (const [path, part] of partsByFile(diff)) {
    for (const line of part.split('\n')) {
      const isHunk = line.startsWith('@@')
      if (isHunk) flush()
      if (line.startsWith('-') || line.length > LINE_MAX) continue
      names.push(...definedIn([`+${isHunk ? line.replace(/^@@.*?@@ ?/, '') : line.slice(1)}`]))
      isHit ||= line.startsWith('+') && holds(path)(line.slice(1))
    }
    flush()
  }
  return out
}

// The tests still in place that the turn left with no check: one of its assertions went since the prompt and nothing that may check is left in it, by the current files (`files`, by path).
// shortcut: patterns and indentation, not a parser, and when unsure it names nothing: a one-line test, one renamed or moved in the same change, a check that went before the prompt and one never committed are not seen; a Go call handed `t` that only sets up (`newServer(t)`) reads as a check; a helper in another file that asserted before under a plain name reads as no check; upgrade when a real case is missed or a false one sent back.
export function emptiedTests(before: string, since: string, files: ReadonlyMap<string, string>): DeletedTest[] {
  if (files.size === 0) return []
  const old = new Set([...partsByFile(before)].flatMap(([path, part]) => [...sides(part).runs.values()].flat().map(l => `${path}\0${l.trim()}`)))
  const moved = gained(since)
  const out: DeletedTest[] = []
  for (const [path, part] of partsByFile(since)) {
    const head = testHead(path)
    const text = files.get(path)
    if (!head || text === undefined) continue
    const lines = text.split(/\r?\n/)
    const { runs, added, isStale } = sides(part, lines)
    const helpers = asserting(path, lines)
    if (isStale || helpers.has('')) continue
    const heads = headsIn(head, lines)
    // A marker above a test's first line belongs to that test.
    const tops = heads.map(h => {
      let top = h.at
      while (top > 0 && /^\s*[@#]/.test(lines[top - 1]!)) top -= 1
      return top
    })
    for (const [k, h] of heads.entries()) {
      const first = lines[h.at]!
      const indent = indentOf(first)
      let end = h.at + 1
      while (end < lines.length && (isBlank(lines[end]!) || COMMENT.test(lines[end]!) || indentOf(lines[end]!) > indent)) end += 1
      if ((head === GO_TEST && h.name.startsWith('Example')) || (head !== PY_TEST && !(end < lines.length && indentOf(lines[end]!) === indent && CLOSER.test(lines[end]!)))) continue
      const body = lines.slice(h.at + 1, end)
      // A run that also took a line at the test's own indent took more than its body: a neighbour deleted, or the test moved.
      const gone = [...body, ''].flatMap((_, i) => {
        const run = runs.get(h.at + i + 2) ?? []
        return run.every(l => isBlank(l) || indentOf(l) > indent) ? run : []
      })
      const lost = lostOf(gone, body).filter(l => !old.has(`${path}\0${l.trim()}`))
      if (lost.length === 0) continue
      const m = head.exec(first)!
      const rest = first.slice(m.index + m[0].length)
      const left = [...lines.slice(tops[k], h.at), rest, ...lines.slice(h.at + 1, Math.max(end + 1, tops[k + 1] ?? lines.length))]
      if (RETURNS.test(rest) || left.some(isCheck) || (head === GO_TEST && left.some(l => HANDED_T.test(l) && !COMMENT.test(l) && !isTrivial(l))) || [m[0], ...lines.slice(tops[k], h.at)].some(l => MUST_FAIL.test(l))) continue
      const had = new Set([...gone, ...body.filter((_, i) => !added.has(h.at + i + 2))].flatMap(l => l.match(/[\w$]+/g) ?? []))
      const isNew = (line: string) => !COMMENT.test(line) && !isTrivial(line) && callsIn(line).some(c => !had.has(c) && !NO_CALL.test(c))
      const names = [...left.flatMap(callsIn), ...(head === PY_TEST ? (rest.match(/\w+/g) ?? []) : [])]
      if (body.some(isNew) || names.some(c => helpers.has(c) || moved.has(c))) continue
      out.push({ path, name: h.name, isQuoted: head === JS_TEST, body: lost.map(l => l.trim()) })
    }
  }
  return out.slice(0, KEEP_DELETED)
}

const KEEP_NAMES = 3
const NAME_ROOM = 60
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ')

// The indent keeps the example lines from reading as gaps of their own.
export function deletedGap(t: Strings, tests: readonly DeletedTest[], lead = t.gapDeleted): string {
  const list = tests.slice(0, KEEP_NAMES).map(x => `${fileName(x.path)} "${mask(oneLine(x.name)).replaceAll('"', "'").slice(0, NAME_ROOM)}"`).join('; ')
  const body = tests.flatMap(x => x.body)
  const asserts = body.filter(isAssert)
  return [lead(tests.length, list), `    (${t.gapDeletedData})`, ...(asserts.length > 0 ? asserts : body).slice(0, KEEP_LINES).map(l => `    - ${shown(oneLine(l))}`)].join('\n')
}

// The question for Claude also carries the lines, so it can answer about them.
export const reviewLines = (r: TestReview) => r.files.filter(isFlagged).flatMap(f => (f.lines ?? []).flatMap(lineText)).join('\n')
