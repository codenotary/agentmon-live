import type { EngineInterface } from 'claude-code'

import type { TestEdit, TestLine, TestReview } from '../types'
import { mask } from './format'
import { partsByFile } from './git'
import type { Strings } from './i18n'

const TEST_PATH = /(?:^|\/)(?:__tests__|tests?|spec)\/|(?:\.|_)(?:test|spec)\.\w+$|(?:^|\/)test_[^/]*\.py$/i
export const isTestPath = (path: string) => TEST_PATH.test(path)

const ASSERT = /\b(?:expect|assert\w*|should|require\.\w+|self\.assert\w+|t\.(?:Error|Fatal)\w*)\s*[(.!]|^\s*assert\s/g
const SKIP = /\b(?:it|test|describe|context|suite|specify)(?:\.\w+)?\.(?:skip|only|todo)\b|\b(?:this|pytest)\.skip\(|\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(|@pytest\.mark\.(?:skip|xfail)|@unittest\.skip|\bt\.Skip\w*\(|#\[ignore|@Ignore\b|@Disabled\b/g
const COMMENT = /^\s*(?:\/\/|#(?!\[)|\*)/

const KEEP_LINES = 5
const LINE_ROOM = 160
const KEEP_FILES = 20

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

const indentOf = (text: string) => text.search(/\S/)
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

// How many of the lines git found for a test's name hold a test of that name.
export function testsHeld(test: DeletedTest, lines: readonly string[]): number {
  if (test.isQuoted) return lines.filter(l => !COMMENT.test(l)).length
  const head = testHead(test.path)!
  let isAttr = false
  return lines.filter(text => {
    if (RS_ATTR.test(text)) {
      isAttr ||= RS_TEST.test(text)
      return false
    }
    const wasAttr = isAttr
    isAttr = false
    return head.exec(text)?.at(-1) === test.name && (head !== RS_FN || wasAttr)
  }).length
}

const KEEP_DELETED = 10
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
