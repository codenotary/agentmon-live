import { findChecks, mask } from './format'
import { isWithin, parseTestRules } from './gate'
import { partsByFile } from './git'
import { indentOf, KEEP_DELETED, KEEP_FILES, LINE_MAX, sides } from './testreview'
import type { DeletedTest } from './testreview'

const SETTINGS = /(?:^|\/)(?:package\.json|(?:GNU)?[Mm]akefile|[^/]+\.mk|\.gitlab-ci\.yml|pyproject\.toml|setup\.cfg|tox\.ini|pytest\.ini|\.coveragerc|(?:jest|vitest|vite)\.config\.[cm]?[jt]s|\.(?:nyc|c8)rc(?:\.json)?)$|(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$|^\.agentmon-tests$/
// The command a line holds: a script's value, a `run:` or `script:` line, a recipe, a line of a `run: |` block.
const COMMAND = /^\s*"[^"]+":\s*"(.*)",?\s*$|^\s*(?:-\s+)?(?:(?:run|script|commands)\s*[:=]\s*)?["'[]*[@+-]*\s*(.*)/
const ADDOPTS = /^\s*addopts\s*=\s*/
const LEFT_OUT = /(?<![\w-])(?:(?:--ignore(?:-glob)?|--deselect|--exclude|--testPathIgnorePatterns|-skip|-k)(?:=|\s+)(?:\\?"[^"]*"|'[^']*'|[^\s"']+)|-m(?:=|\s+)(?:\\?"not [^"]*"|'not [^']*'))/g
// After a test command, past any pipe: its failure turned into success.
const IGNORED = /^(?:\s*\|(?!\|)[^|&;]*)*?\s*(\|\|\s*(?:(?:true|:|exit\s+0)(?=\s*(?:$|[;&)"'`\\]))|echo\b[^|&;]*$)|;\s*true(?=\s*(?:$|[;&)"'`\\])))/
const OFF = /^\s*(?:-\s+)?(?:(?:continue-on-error|allow_failure):\s*["']?true|if:\s*["']?(?:false|\$\{\{\s*false\s*\}\}))["']?\s*(?:#.*)?$/
const BAR = /(fail[-_]under|(?<![\w-])["']?(?:branches|functions|lines|statements)["']?\s*:)[\s=:]*(-?\d+(?:\.\d+)?)/g
const VAGUE = /^(?:tests?|specs?|.{1,2})$/
const NOTE = /^\s*#\s?(.*)$/
const MAX_BLOCK = 50
const MAX_UNIT = 400
const SIDE_ROOM = 76

// The settings files a diff changes and keeps: the ones worth reading.
export const settingsIn = (diff: string) => [...partsByFile(diff)].filter(([path, part]) => SETTINGS.test(path) && !/^(?:new|deleted) file mode /m.test(part)).map(([path]) => path).slice(0, KEEP_FILES)

// What a line that runs tests holds to let them pass with less, and its other words; undefined when it runs none.
function looseIn(text: string): { line: string; loose: string[]; rest: string[] } | undefined {
  if (text.length > LINE_MAX) return undefined
  const found = COMMAND.exec(text.replace(ADDOPTS, 'pytest '))!
  const cmd = found[1] ?? found[2]!
  const parts = findChecks(cmd, true).filter(c => c.kind === 'test').map(c => c.part)
  if (parts.length === 0) return undefined
  const loose = parts.flatMap(part => [...(part.match(LEFT_OUT) ?? []), ...(IGNORED.exec(cmd.slice(cmd.indexOf(part) + part.length))?.slice(1) ?? [])])
  return { line: text, loose, rest: loose.reduce((s, w) => s.replace(w, ' '), text).split(/[\s"',()]+/).filter(Boolean) }
}

const testsIn = (lines: readonly string[]) => lines.flatMap(l => looseIn(l) ?? [])
const plusOf = (part: string) => part.split('\n').filter(l => /^\+(?!\+\+)/.test(l)).map(l => l.slice(1))
const bars = (line: string) => (line.length > LINE_MAX ? [] : [...line.matchAll(BAR)].map(m => ({ line, key: m[1]!.replace(/["'\s:]/g, '').replace('-', '_'), n: Number(m[2]) })))
// A bar, or the braces and keys that wrap one.
const isBarOnly = (line: string) => line.search(BAR) >= 0 || /[{[]\s*$|^\W*$/.test(line)
// The middle of a long line gives way: what loosens a command sits at either end.
const side = (line: string) => {
  const s = mask(line.trim())
  return s.length > SIDE_ROOM ? `${s.slice(0, 30)} … ${s.slice(-43)}` : s
}

// The step or job the line at `at` belongs to, as a range of lines: from the line that opens it to the next one no deeper.
function unitAt(lines: readonly string[], at: number): [number, number] {
  const isOut = (i: number, edge: number) => indentOf(lines[i]!) >= 0 && !NOTE.test(lines[i]!) && indentOf(lines[i]!) <= edge
  const low = Math.max(0, at - MAX_UNIT)
  let start = at
  if (!/^\s*-\s/.test(lines[at]!)) while (start >= low && !isOut(start, indentOf(lines[at]!) - 1)) start -= 1
  if (start < low) return [0, 0]
  let end = at + 1
  while (end < lines.length && end < at + MAX_UNIT && !isOut(end, indentOf(lines[start]!))) end += 1
  return [start, end]
}

// The settings the turn changed so that fewer tests run or a failing one no longer fails: each with the line before and after, by the current files (`files`, by path).
// shortcut: patterns, not parsers, and when unsure it names nothing: a test command the gate does not know, a line also changed in other ways than by adding, a removed step, a list of ignored paths in a config file, an option on a line of its own, `continue-on-error` with an expression, and a block of over 50 changed lines past its first 50 are not seen; upgrade when a real loosening is missed or a false one sent back.
export function loosened(before: string, since: string, files: ReadonlyMap<string, string>): DeletedTest[] {
  if (files.size === 0) return []
  const changed = (diff: string) => [...partsByFile(diff)].filter(([path]) => SETTINGS.test(path))
  const old = new Set(changed(before).flatMap(([path, part]) => part.split('\n').filter(l => /^[-+]/.test(l)).map(l => `${path}\0${l[0]}${l.slice(1).trim()}`)))
  const parts = [...partsByFile(since)]
  const partsBefore = partsByFile(before)
  // What the added lines run once what they leave out is taken off: a suite left out of one command may have got its own.
  let ran: string[] | undefined
  const hasOwnRun = (w: string) => {
    const value = w.startsWith('-') ? /([\w-]+)(?:\.\w+)?\W*$/.exec(w)?.[1] : undefined
    if (value === undefined || VAGUE.test(value)) return false
    ran ??= changed(since).flatMap(([, part]) => testsIn(plusOf(part)).map(x => x.rest.join(' ')))
    return ran.some(l => l.includes(value))
  }
  let moved: string[] | undefined
  const isMoved = (dir: string) => (moved ??= parts.filter(([, part]) => /^(?:deleted file mode|rename from) /m.test(part)).map(([path]) => path)).some(path => isWithin(path, dir))
  let added: string[] | undefined
  const isAddedBar = (key: string) => (added ??= plusOf(since)).some(l => bars(l).some(b => b.key === key))
  const out = new Map<string, DeletedTest>()
  for (const [path, part] of parts) {
    const lines = files.get(path)?.split(/\r?\n/)
    if (!lines || !SETTINGS.test(path)) continue
    const { runs, added: plus, isStale } = sides(part, lines)
    if (isStale) continue
    const note = (name: string, was: string, now?: string) => {
      const line = `${side(was)}  →  ${now === undefined ? '—' : side(now)}`
      if (!old.has(now === undefined ? `${path}\0-${was.trim()}` : `${path}\0+${now.trim()}`)) out.set(`${path}\0${line}`, { path, name, isQuoted: true, body: [line] })
    }
    const goneAll = new Set([...runs.values()].flat().map(l => l.trim()))
    if (path === '.agentmon-tests') {
      const rules = (list: readonly string[]) => list.flatMap(line => parseTestRules(line).map(rule => ({ line, rule })))
      const now = rules([...plus].map(n => lines[n - 1]!))
      for (const g of rules([...goneAll])) {
        if (out.size >= KEEP_DELETED) break
        // The rule that took its place: the same glob, else the same folder.
        const at = [now.findIndex(c => c.rule.re.source === g.rule.re.source), now.findIndex(c => c.rule.dir === g.rule.dir)].find(i => i >= 0)
        const c = at === undefined ? undefined : now.splice(at, 1)[0]!
        if (c ? (g.rule.isFull && !c.rule.isFull) || c.rule.min < g.rule.min : !isMoved(g.rule.dir)) note(g.line.split(/\s+/)[0]!, g.line, c?.line)
      }
      continue
    }
    const plusBefore = plusOf(partsBefore.get(path) ?? '')
    let testsBefore: ReturnType<typeof testsIn> | undefined
    const barsBefore = plusBefore.flatMap(bars).sort((a, b) => a.n - b.n)
    const wasGone = (line: string) => old.has(`${path}\0-${line.trim()}`)
    const starts = new Set([...runs.keys(), ...[...plus].filter(n => !plus.has(n - 1))])
    for (const n of starts) {
      const gone = runs.get(n) ?? []
      const came: string[] = []
      for (let i = n; plus.has(i); i += 1) came.push(lines[i - 1]!)
      for (const [i, c] of came.entries()) {
        if (out.size >= KEEP_DELETED) break
        const inner = NOTE.exec(c)?.[1]?.trim()
        if (inner && goneAll.has(inner) && looseIn(inner)) note('#', inner, c)
        if (OFF.test(c) && !goneAll.has(c.trim())) {
          const [from, to] = unitAt(lines, n + i - 1)
          const test = lines.slice(from, to).find((l, k) => !plus.has(from + k + 1) && looseIn(l))
          if (test !== undefined) note(c.trim().replace(/^-\s+/, ''), test, c)
        }
      }
      if (came.some(c => c.search(LEFT_OUT) >= 0 || /\|\||;\s*true/.test(c))) {
        const was = testsIn(gone.slice(0, MAX_BLOCK)).sort((a, b) => b.rest.length - a.rest.length)
        const keyOf = (x: { loose: string[]; rest: string[] }) => [x.loose.length, ...x.rest].join(' ')
        const keys = new Set(was.map(keyOf))
        const isBack = (x: { loose: string[]; rest: string[] }) => Number(keys.has(keyOf(x)))
        // A line that came back unchanged takes its old one first, so a new one beside it is not blamed; the rest go in file order.
        for (const now of testsIn(came).sort((a, b) => isBack(b) - isBack(a))) {
          if (out.size >= KEEP_DELETED || was.length === 0) break
          const holds = (x: { rest: string[] }, g: { rest: string[] }) => g.rest.every(w => x.rest.includes(w))
          const k = was.findIndex(g => holds(now, g))
          if (k < 0) continue
          const [g] = was.splice(k, 1) as [typeof now]
          if (now.loose.length <= g.loose.length) continue
          // What the line read at the prompt, when it had changed by then.
          const then = wasGone(g.line) ? (testsBefore ??= testsIn(plusBefore)).filter(x => holds(x, g)) : []
          const from = then.reduce((a, b) => (b.loose.length > a.loose.length ? b : a), g)
          const fresh = now.loose.filter(w => !from.loose.includes(w))
          if (now.loose.length > from.loose.length && !fresh.every(hasOwnRun)) note(fresh[0]!.replace(/\s+/g, ' '), from.line, now.line)
        }
      }
      const has = came.slice(0, MAX_BLOCK).flatMap(bars)
      for (const g of gone.slice(0, MAX_BLOCK).flatMap(bars)) {
        const k = has.findIndex(c => c.key === g.key)
        const c = k < 0 ? undefined : has.splice(k, 1)[0]!
        const from = wasGone(g.line) ? barsBefore.find(b => b.key === g.key) : g
        if (from && (c ? c.n < from.n : gone.length <= MAX_BLOCK && gone.filter(l => !isBarOnly(l)).length <= 1 && !isAddedBar(g.key))) note(g.key, from.line, c?.line ?? (gone.length === 1 && came.length === 1 ? came[0] : undefined))
      }
    }
  }
  return [...out.values()].slice(0, KEEP_DELETED)
}
