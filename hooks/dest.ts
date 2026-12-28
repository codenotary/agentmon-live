import type { DestKind, Destination } from '../types'
import { mask } from './format'
import { clean } from './label'

const MAX_COMMAND = 100_000
const MAX_DESTS = 8
const MAX_NAME = 60
const MAX_DEPTH = 3
// Each assignment, keyword and wrapper before a program copies the words left: without limits a long run of them is quadratic.
const MAX_PREFIX = 64
const MAX_WORDS = 1000
// Stands in a word for text only the shell knows: a variable or a command's output.
const HOLE = '$v'

const KEYWORDS = /^(do|then|else|elif|if|while|until|!|\{)$/
const ASSIGNMENT = /^([A-Za-z_]\w*)=(.*)$/s
// Programs that run the one after them, with the short options that take a value.
const WRAPPERS: Record<string, string> = { sudo: 'ughpCrtUD', env: 'uCS', time: 'fo', nohup: '', command: '', exec: 'a', timeout: 'sk', sshpass: 'pfdP' }
const DEVICE_COMMAND = /^(show|display)\s+(running-config|startup-config|current-configuration|version|inventory|interfaces?|vlan|ip|mac|arp|lldp|cdp)\b/
const URL_START = /^[a-z][\w+.-]*:\/\//i
// `C:` is a drive, so a remote host has two letters at least.
const REMOTE_PATH = /^([^/:]{2,}):/
const HOST = /^(?:[\w.+-]+@)?(?:[\w.-]+|\[[\da-f:.]+\])(?::\d+)?$/i

type Found = { kind: DestKind; name?: string }
type Args = { flags: Map<string, string>; rest: string[] }
type Env = Record<string, string>

// The tag of a heredoc that starts at `i`: `<<EOF`, `<<-'EOF'`; not the here-string `<<<`.
function heredocTag(text: string, i: number): string | undefined {
  const m = text[i - 1] === '<' ? null : /^<<-?[ \t]*(?:(["'])([^\n]+?)\1|\\?([A-Za-z_][^\s;&|<>()"'`$]*))/.exec(text.slice(i, i + 80))
  return m?.[2] ?? m?.[3]
}

// From the newline at `i`, the end of the last heredoc body that waits there.
function skipBodies(text: string, i: number, tags: string[]): number {
  let at = i
  while (tags.length && at < text.length) {
    const end = text.indexOf('\n', at + 1)
    const next = end < 0 ? text.length : end
    if (text.slice(at + 1, next).trim() === tags[0]) tags.shift()
    at = next
  }
  return at
}

// Where the `$(` opened before `from` closes; -1 when it never does.
function closeOf(text: string, from: number): number {
  const tags: string[] = []
  let depth = 1
  let quote = ''
  for (let i = from; i < text.length; i += 1) {
    const c = text[i]!
    const tag = c === '<' && !quote ? heredocTag(text, i) : undefined
    if (tag) tags.push(tag)
    if (c === '\n' && !quote && tags.length) i = skipBodies(text, i, tags) - 1
    else if (c === '\\' && quote !== "'") i += 1
    else if (quote) quote = c === quote ? '' : quote
    else if (c === '"' || c === "'") quote = c
    else if (c === '(') depth += 1
    else if (c === ')' && --depth === 0) return i
  }
  return -1
}

// The commands of a shell text as words, and the texts of its substitutions; undefined when a quote or a substitution never closes.
function split(text: string): { parts: string[][]; inner: string[] } | undefined {
  const parts: string[][] = [[]]
  const inner: string[] = []
  const tags: string[] = []
  let word: string | undefined
  let quote = ''
  let isTarget = false
  const endWord = () => {
    if (word === undefined) return
    if (!isTarget) parts.at(-1)!.push(word)
    isTarget = false
    word = undefined
  }
  const endPart = () => {
    endWord()
    isTarget = false
    if (parts.at(-1)!.length) parts.push([])
  }
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]!
    if (quote === "'") {
      if (c === "'") quote = ''
      else word += c
    } else if (c === '\\') {
      i += 1
      if (text[i] !== '\n') word = (word ?? '') + (text[i] ?? '')
    } else if (c === '$' && /[\w({@*#?!$-]/.test(text[i + 1] ?? '')) {
      word = (word ?? '') + HOLE
      if (text[i + 1] === '(') {
        const end = closeOf(text, i + 2)
        if (end < 0) return undefined
        inner.push(text.slice(i + 2, end))
        i = end
      } else if (text[i + 1] === '{') {
        i = text.indexOf('}', i)
        if (i < 0) return undefined
      } else {
        i += 1
        while (/\w/.test(text[i] ?? '') && /\w/.test(text[i + 1] ?? '')) i += 1
      }
    } else if (c === '`') {
      const end = text.indexOf('`', i + 1)
      if (end < 0) return undefined
      word = (word ?? '') + HOLE
      inner.push(text.slice(i + 1, end))
      i = end
    } else if (quote) {
      if (c === quote) quote = ''
      else word += c
    } else if (c === '"' || c === "'") {
      quote = c
      word ??= ''
    } else if (c === '<' || c === '>') {
      // `2>&1`: the number before and the word after belong to the redirect.
      if (/^\d+$/.test(word ?? '')) word = undefined
      endWord()
      const tag = c === '<' ? heredocTag(text, i) : undefined
      if (tag) tags.push(tag)
      if (text[i + 1] === '&') i += 1
      isTarget = true
    } else if (c === '#' && word === undefined) {
      const end = text.indexOf('\n', i)
      i = end < 0 ? text.length : end - 1
    } else if (/[;&|\n()]/.test(c)) {
      endPart()
      if (c === '\n' && tags.length) i = skipBodies(text, i, tags) - 1
    }
    else if (/\s/.test(c)) endWord()
    else word = (word ?? '') + c
  }
  if (quote) return undefined
  endWord()
  return { parts, inner }
}

// `valued`: the short options that take a value; `long`: the long ones whose value is a word of its own; `attached`: the short ones whose value can only be attached.
function argsOf(words: readonly string[], valued = '', long: readonly string[] = [], { attached = '', isFirstOnly = false } = {}): Args {
  const flags = new Map<string, string>()
  const rest: string[] = []
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i]!
    if (w === '--' || (isFirstOnly && !/^-./.test(w))) return { flags, rest: [...rest, ...words.slice(w === '--' ? i + 1 : i)] }
    if (w.startsWith('--')) {
      const [, name, value] = /^--([^=]+)(?:=(.*))?$/s.exec(w) ?? []
      if (name) flags.set(name, value ?? (long.includes(name) ? words[++i] ?? '' : ''))
    } else if (/^-./.test(w)) {
      for (let j = 1; j < w.length; j += 1) {
        const c = w[j]!
        if (valued.includes(c)) {
          flags.set(c, w.slice(j + 1) || (words[++i] ?? ''))
          break
        }
        flags.set(c, '')
        if (attached.includes(c)) break
      }
    } else rest.push(w)
  }
  return { flags, rest }
}

const isInfo = ({ flags }: Args) => flags.has('version') || flags.has('help')
const noPort = (host: string) => host.replace(/:\d+$/, '')
const noUser = (host: string) => host.replace(/^.*@/s, '')

// A name only when all of it can be read as a host: a part of a password or a path never passes.
function found(kind: DestKind, name: string | undefined): Found {
  const text = name?.slice(0, 300) ?? ''
  return HOST.test(text) ? { kind, name: clean(mask(text), MAX_NAME) } : { kind }
}

// A dev server's own paths, such as `localhost:3000/@vite/client`.
const DEV_PATH = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}):\d+\/@[^@]*$/i

// The login and host of a URL. Empty when an `@` follows a login or a port: then what looks like the host may be a password's start.
function authorityOf(url: string): string {
  const text = url.replace(URL_START, '')
  const authority = text.split(/[/?#]/)[0]!
  return /[:@]/.test(authority) && text.slice(authority.length).includes('@') && !DEV_PATH.test(text) ? '' : authority
}

function dbUrlHost(url: string): string | undefined {
  const authority = authorityOf(url)
  // An `@` past the host part means a password with a raw `/`, `?` or `#`: what looks like the host is part of the login.
  if (!authority.includes('@') && url.includes('@')) return undefined
  return noPort(noUser(authority))
}

// `user@host`, `host:path` or `ssh://user:pw@host:22/path`, with the user but never a password.
function loginOf(target: string): string {
  if (!URL_START.test(target)) return target
  const authority = authorityOf(target)
  const at = authority.lastIndexOf('@')
  return (at < 0 ? '' : `${authority.slice(0, at).split(':')[0]}@`) + noPort(authority.slice(at + 1))
}

function ssh(words: string[]): Found[] {
  const { flags, rest: [target, ...remote] } = argsOf(words, 'BbcDEeFIiJLlmOopQRSWw', [], { isFirstOnly: true })
  if (!target || ['V', 'Q', 'G'].some(f => flags.has(f))) return []
  return [found(DEVICE_COMMAND.test(remote.join(' ')) ? 'net' : 'ssh', loginOf(target))]
}

function copy(words: string[], valued: string, long: string[] = []): Found[] {
  return argsOf(words, valued, long).rest.flatMap(w => {
    const host = URL_START.test(w) ? loginOf(w) : REMOTE_PATH.exec(w)?.[1]
    return host === undefined ? [] : [found('ssh', host)]
  })
}

function snmp(words: string[]): Found[] {
  const { flags, rest: [agent] } = argsOf(words, 'vculaAxXnOrtmMekK', [], { attached: 'C' })
  if (!agent) return []
  // An option not known here may take a secret as its value, which would then stand where the host does.
  const isClear = [...flags.keys()].every(f => /^[vculaAxXnOrtmMekKC3d]$/.test(f)) && !/^0x/i.test(agent)
  return [isClear ? found('net', noPort(agent.replace(/^(udp|tcp)6?:/, ''))) : { kind: 'net' }]
}

function psql(words: string[], env: Env): Found[] {
  const a = argsOf(words, 'hpUdcfovFRPLT', ['host', 'port', 'username', 'dbname', 'command', 'file', 'set', 'output'])
  if (isInfo(a) || a.flags.has('V')) return []
  const target = a.flags.get('d') ?? a.flags.get('dbname') ?? a.rest[0] ?? ''
  const fromTarget = URL_START.test(target) ? dbUrlHost(target) : /(?:^|\s)host=(\S+)/.exec(target)?.[1]
  return [found('db', a.flags.get('h') ?? a.flags.get('host') ?? fromTarget ?? env.PGHOST)]
}

function mysql(words: string[]): Found[] {
  const a = argsOf(words, 'hPuDeS', ['host', 'port', 'user', 'database', 'execute', 'socket'], { attached: 'p' })
  return isInfo(a) || a.flags.has('V') ? [] : [found('db', a.flags.get('h') ?? a.flags.get('host'))]
}

function redis(words: string[]): Found[] {
  const a = argsOf(words, 'hpaunris', ['user', 'pass'], { isFirstOnly: true })
  const url = a.flags.get('u')
  return isInfo(a) || a.flags.has('v') ? [] : [found('db', url === undefined ? a.flags.get('h') : dbUrlHost(url))]
}

function mongosh(words: string[]): Found[] {
  const a = argsOf(words, 'up', ['host', 'port', 'username', 'password', 'eval', 'file', 'authenticationDatabase'])
  if (isInfo(a)) return []
  const target = a.rest[0] ?? ''
  // A bare word is a database's name, not a host.
  const host = URL_START.test(target) ? dbUrlHost(target) : /^([^/]+)\//.exec(target)?.[1] ?? /^[^/]+:\d+$/.exec(target)?.[0]
  return [found('db', noPort(a.flags.get('host') ?? host ?? ''))]
}

function cluster(words: string[], flag: string, local: RegExp): Found[] {
  const a = argsOf(words, 'ns', ['namespace', 'kubeconfig', 'cluster', 'user', 'server', flag])
  if (isInfo(a) || !a.rest[0] || local.test(a.rest[0])) return []
  const context = a.flags.get(flag) ?? ''
  // `arn:aws:eks:…:cluster/prod`: a context's last part names the cluster.
  return [found('k8s', context.includes(HOLE) ? undefined : context.split('/').at(-1))]
}

function http(words: string[]): Found[] {
  if (words.some(w => w === '--version' || w === '--help')) return []
  const urls = words
    .filter((_, i) => !/^(-e|--referer|-x|--proxy)$/.test(words[i - 1] ?? ''))
    .map(w => w.replace(/^--url=/, ''))
    .filter(w => URL_START.test(w) || /^(localhost|\d{1,3}(\.\d{1,3}){3})(?=[:/?]|$)/.test(w))
  if (!urls.length) return [{ kind: 'web' }]
  return urls.filter(u => !/^file:/i.test(u)).map(u => found('web', noUser(authorityOf(u))))
}

function git(words: string[]): Found[] {
  const [sub, ...rest] = argsOf(words, 'Cc', ['git-dir', 'work-tree', 'namespace'], { isFirstOnly: true }).rest
  if (!/^(push|pull|fetch|clone|ls-remote)$/.test(sub ?? '')) return []
  const a = argsOf(rest, sub === 'clone' ? 'bocju' : 'oj', ['branch', 'depth', 'origin', 'config', 'reference', 'push-option'])
  const remote = a.rest[0] ?? ''
  if (isInfo(a) || /^([/.~]|file:)/.test(remote)) return []
  return [found('git', noUser(URL_START.test(remote) ? noPort(authorityOf(remote)) : REMOTE_PATH.exec(remote)?.[1] ?? remote))]
}

const PROGRAMS: Record<string, (words: string[], env: Env) => Found[]> = {
  ssh,
  sftp: words => {
    const [target] = argsOf(words, 'BbcDFiJloPRSsX').rest
    return target ? [found('ssh', URL_START.test(target) ? loginOf(target) : target.split(':')[0])] : []
  },
  scp: words => copy(words, 'cDFiJloPSX'),
  rsync: words => copy(words, 'efMBT', ['rsh', 'exclude', 'include', 'filter', 'files-from', 'exclude-from', 'include-from']),
  snmpget: snmp,
  snmpwalk: snmp,
  snmpbulkwalk: snmp,
  snmpset: snmp,
  psql,
  mysql,
  mariadb: mysql,
  'redis-cli': redis,
  mongosh,
  kubectl: words => cluster(words, 'context', /^(config|version|completion|kustomize)$/),
  helm: words => cluster(words, 'kube-context', /^(template|lint|version|package|create|dependency|repo)$/),
  curl: http,
  wget: http,
  gh: words => (words[0] && !/^(--version|--help|help)$/.test(words[0]) ? [{ kind: 'web', name: 'github.com' }] : []),
  git,
}

function partDests(words: string[]): Found[] {
  const env: Env = {}
  let left = words.slice(0, MAX_WORDS)
  for (let i = 0; i < MAX_PREFIX; i += 1) {
    const [first = '', ...rest] = left
    const assigned = ASSIGNMENT.exec(first)
    if (assigned) env[assigned[1]!] = assigned[2]!
    if (assigned || KEYWORDS.test(first)) {
      left = rest
      continue
    }
    const name = first.split('/').at(-1)!
    if (!Object.hasOwn(WRAPPERS, name)) return Object.hasOwn(PROGRAMS, name) ? PROGRAMS[name]!(rest, env) : []
    const inner = argsOf(rest, WRAPPERS[name], [], { isFirstOnly: true })
    // `command -v psql` only looks the program up.
    if (name === 'command' && /[vV]/.test([...inner.flags.keys()].join(''))) return []
    left = name === 'timeout' ? inner.rest.slice(1) : inner.rest
  }
  return []
}

function shellDests(text: string, depth = 0): Found[] {
  const cut = split(text)
  if (!cut) return []
  return [...cut.parts.flatMap(partDests), ...(depth < MAX_DEPTH ? cut.inner.flatMap(t => shellDests(t, depth + 1)) : [])]
}

function foundIn(tool: string, call: Record<string, unknown>): Found[] {
  if (tool === 'Bash') return typeof call.command === 'string' ? shellDests(call.command.slice(0, MAX_COMMAND)) : []
  if (tool === 'WebFetch') return typeof call.url === 'string' ? [found('web', noUser(authorityOf(call.url)))] : []
  const server = /^mcp__(.+?)__./.exec(tool)?.[1]
  return server ? [found('mcp', server)] : []
}

// The systems a call reaches, as far as its own text says; one without a name is unknown.
export function destinationsOf(tool: string, call: object): Destination[] {
  const unique = new Map(foundIn(tool, call as Record<string, unknown>).map(f => [`${f.kind} ${f.name ?? ''}`, f]))
  return [...unique.values()].slice(0, MAX_DESTS).map(f => ({ ...f, source: 'command' }))
}
