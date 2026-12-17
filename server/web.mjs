import { execFile, spawn, spawnSync } from 'node:child_process'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, get, request } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readEnded, saveEnded } from './history.mjs'
import { envMs, kiroHome, kiroHost, readCron, readKiro, readKiroSlot, stateDir } from './kiro.mjs'
import { codexHome, readCodex, withAgents } from './codex.mjs'
import { MAX_SNAPSHOT as MAX_BODY, readSpool } from './spool.mjs'
import { otlpTarget, postOtlp, toOtlp } from './otlp.mjs'
import { readViews, SHIPPED } from './views.mjs'
import { makeGithub, makeRepos, readIndex, readReview, readWork, reviewsDir, workDir } from './review.mjs'
import { costsOf, foldersOf, readSpend } from './spend.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const NAME = 'agentmon-live'
const KIRO_RESEND_MS = 15_000
// How long a tab's ask for an idle Kiro chat holds; the tab asks again every minute.
const KIRO_WANT_MS = 120_000
const KEEP_WANTED = 8
// The page calls a session silent after 45 s without a snapshot: one that ended a moment ago must not read as live.
const ENDED_AGE_MS = 60_000
const MAX_BACKLOG = 16 * 1024 * 1024
const PORT_TRIES = 20
const TOKEN = /^[0-9a-f]{64}$/
// How long the address a session hands out for the browser stays good.
const TICKET_MS = 5 * 60_000
const KEEP_TICKETS = 20
const FONTS = [
  'dm-sans-latin-400-normal.woff2',
  'dm-sans-latin-500-normal.woff2',
  'dm-sans-latin-600-normal.woff2',
  'dm-sans-latin-700-normal.woff2',
  'manrope-latin-700-normal.woff2',
  'jetbrains-mono-latin-400-normal.woff2',
]
// shortcut: a reload during a server takeover can leave a blank tab, add a load-error retry if people hit it.
const ASSETS = {
  '/app.js': 'text/javascript; charset=utf-8',
  '/vendor.js': 'text/javascript; charset=utf-8',
  '/app.css': 'text/css; charset=utf-8',
  '/favicon.ico': 'image/x-icon',
}
const HEADERS = {
  'content-security-policy': '',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
}

// Which server is newer: file times, because a rebuild keeps the version and a total order stops two sessions replacing each other in turn.
function stampOfFiles() {
  return Math.max(...['app.html', 'web.mjs', 'kiro.mjs', 'codex.mjs', 'spool.mjs', 'otlp.mjs', 'views.mjs', 'review.mjs', 'spend.mjs', 'price.mjs'].map(f => statSync(join(HERE, f)).mtimeMs))
}

// One secret per account, in a file only that account reads: another account's process on this machine can reach the port, not the sessions.
// It never leaves this file and the processes that read it: `ensure` and the server prove to each other that they hold it, and what a session or a tab sends is made for one server run or cannot be turned back into it.
// The same file whatever CLAUDE_CONFIG_DIR says, so sessions with different ones still share a server.
// With the Kiro Crew app it sits in the app's data folder, which the app's `credentialMasks` hides from Kiro Crew's sandbox; the app's start hook puts it there.
// shortcut: the folder is found from KIROCREW_HOME, not from Kiro Crew's own data home; ask the gateway for it if Kiro Crew ever relocates it on its own.
const kiroToken = () => join(kiroHome(), 'apps', NAME, 'data', 'web.token')
function readToken() {
  const kiro = kiroToken()
  const path = process.env.AGENTMON_WEB_TOKEN_FILE || (existsSync(kiro) ? kiro : join(stateDir(), 'web.token'))
  const read = () => {
    try {
      return readFileSync(path, 'utf8').trim()
    } catch {
      return ''
    }
  }
  // Never written here: in the sandbox that file is a mask, and a second name for it would unmask nothing but refuse every sandboxed start.
  if (path === kiro && !TOKEN.test(read())) throw new Error(`no secret readable in ${path}`)
  if (!TOKEN.test(read())) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    // Put in place whole: of two servers starting together, the second reads the first one's, never a half-written one.
    const draft = `${path}.${process.pid}`
    writeFileSync(draft, randomBytes(32).toString('hex'), { mode: 0o600 })
    try {
      linkSync(draft, path)
    } catch {
      if (!TOKEN.test(read())) renameSync(draft, path)
    }
    rmSync(draft, { force: true })
  }
  return read()
}

function isSame(given, token) {
  const [a, b] = [Buffer.from(String(given ?? '')), Buffer.from(token)]
  return a.length === b.length && timingSafeEqual(a, b)
}

const sign = (token, text) => createHmac('sha256', token).update(text).digest('hex')

// The account that holds the other end of a local connection, as the system lists it; undefined where it cannot be told (Windows, or the listing failed).
// It is what lets a browser of the same account in with nothing to type or carry, also through an SSH port forward, whose end here is that account's sshd.
async function peerUid(socket) {
  if (process.env.AGENTMON_WEB_NO_UID) return undefined
  if (process.platform === 'darwin') {
    const args = ['-nP', `-iTCP@127.0.0.1:${socket.remotePort}`, '-sTCP:ESTABLISHED', '-Fpun']
    const text = await new Promise(done => execFile('/usr/sbin/lsof', args, { encoding: 'utf8', timeout: 2000 }, (e, out) => done(e ? '' : out)))
    return uidFromLsof(text, process.pid, `127.0.0.1:${socket.remotePort}->127.0.0.1:${socket.localPort}`)
  }
  if (process.platform !== 'linux') return undefined
  const hex = n => n.toString(16).toUpperCase().padStart(4, '0')
  const ends = [hex(socket.remotePort), hex(socket.localPort)]
  try {
    for (const line of readFileSync('/proc/net/tcp', 'utf8').split('\n')) {
      const f = line.trim().split(/\s+/)
      // 127.0.0.1, as a little- or a big-endian machine prints it.
      if (/^(0100007F|7F000001):/.test(f[1] ?? '') && f[1].slice(9) === ends[0] && (f[2] ?? '').slice(9) === ends[1]) return Number(f[7])
    }
  } catch {
    return undefined
  }
  return undefined
}

// The server's own account, and those named in AGENTMON_WEB_UIDS, such as the SSH login on a box where Kiro Crew runs as a service.
export function allowedUids(text, own) {
  return new Set([own, ...String(text ?? '').split(',').map(s => s.trim()).filter(s => /^\d+$/.test(s)).map(Number)])
}

// macOS has no /proc: lsof lists each process (`p`, `u`) and its sockets (`n`); the peer is the one holding this connection from the other end, never just a socket on the same port.
export function uidFromLsof(text, selfPid, pair) {
  let pid
  let uid
  for (const line of String(text).split('\n')) {
    if (line.startsWith('p')) [pid, uid] = [Number(line.slice(1)), undefined]
    else if (/^u\d+$/.test(line)) uid = Number(line.slice(1))
    else if (line === `n${pair}` && pid !== selfPid && uid !== undefined) return uid
  }
  return undefined
}

function reply(res, status, type, body, extra = {}) {
  res.writeHead(status, { ...HEADERS, ...extra, ...(type ? { 'content-type': type } : {}) })
  res.end(body)
}

const forbid = res => reply(res, 403, 'text/plain', 'forbidden')

// Kiro Crew's gateway hands its dashboard's visitors on to the backend it spawned under /api/, each request signed with the app's secret and a fresh nonce.
// shortcut: only bodiless requests pass, which is all the page sends; hash the body when a proxied request carries one.
// The hashes a page's inline scripts run by. A browser reads CRLF in a page as LF before it hashes a script, so this does too: a Windows checkout writes app.html with CRLF.
export const inlineHashes = html => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => `'sha256-${createHash('sha256').update(m[1].replace(/\r\n?/g, '\n')).digest('base64')}'`)

const EMPTY_SHA = createHash('sha256').update('').digest('hex')
const KEEP_NONCES = 1000
export function isKiroProxy(req, seen, now = Date.now()) {
  const [ts, mac] = String(req.headers['x-kirocrew-proxy-v2'] ?? '').split(':')
  const nonce = String(req.headers['x-kirocrew-proxy-nonce'] ?? '')
  if (!/^\d+$/.test(ts) || !/^[0-9a-f]{32}$/.test(nonce) || Math.abs(now / 1000 - Number(ts)) > 60 || seen.has(nonce)) return false
  if (Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding']) return false
  const secret = (process.env.KIROCREW_PROXY_SECRET ?? '').trim()
  if (!secret || !isSame(mac, sign(secret, `v2:${ts}:${nonce}:${req.method}:${req.url}:${EMPTY_SHA}`))) return false
  if (seen.size >= KEEP_NONCES) seen.delete(seen.values().next().value)
  seen.add(nonce)
  return true
}

// A session and a browser tab each reach the server by these names only: a rebound domain carries its own.
function isOurHost(host, port) {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`
}

// A browser sends Origin on every POST and DELETE, and JSON from another site needs a preflight this server never answers.
function isWriteAllowed(req) {
  return req.headers.origin === undefined && (req.headers['content-type'] ?? '').split(';')[0].trim() === 'application/json'
}

// The page's own button: a browser always sends Origin on a POST, and another site's is not one of these.
function isOwnPage(req, port) {
  return req.headers.origin === `http://127.0.0.1:${port}` || req.headers.origin === `http://localhost:${port}`
}

function serve(port, fixture, isOpen) {
  const stamp = stampOfFiles()
  // The fixture is no one's session, and `webToken: off` asks for no proof.
  const isLocked = !fixture && !isOpen
  const token = isLocked ? readToken() : ''
  // Made for this run: `boot` names it in the proofs, a session sends `key` and expects `mark` back, so a server that took the port later gets no snapshot.
  const [boot, key, mark] = [16, 32, 32].map(n => randomBytes(n).toString('hex'))
  // What a tab keeps: good for this port and this run only, so a pass a tab sends to a program that took the port later opens no other run; no way back to the secret.
  const pass = isLocked ? sign(token, `browser:${port}:${boot}`) : ''
  const relayProof = isLocked ? sign(token, `relay:${port}:${boot}`) : ''
  const tickets = new Map()
  const isSession = (req, res) => {
    if (!isLocked) return true
    if (!isSame(req.headers['x-agentmon-key'], key)) return false
    res.setHeader('x-agentmon-mark', mark)
    return true
  }
  const isSessionWrite = (req, res) => isWriteAllowed(req) && isSession(req, res)
  const isReader = (req, query = '') => !isLocked || req.isProxied || isSame(req.headers['x-agentmon-pass'] ?? new URLSearchParams(query).get('p'), pass)
  const uids = allowedUids(process.env.AGENTMON_WEB_UIDS, process.getuid?.())
  const isAllowedUser = async req => {
    const uid = await peerUid(req.socket)
    return uid !== undefined && uids.has(uid)
  }
  // In memory, so a plugin update that removes this folder leaves a running server whole.
  const page = readFileSync(join(HERE, 'app.html'))
  // The page's own inline script (the theme, set before the first paint) runs by its hash; any other inline script does not.
  const inline = inlineHashes(page.toString('utf8'))
  HEADERS['content-security-policy'] = `default-src 'self'; script-src ${["'self'", ...inline].join(' ')}; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
  const assets = new Map(Object.entries(ASSETS).map(([path, type]) => [path, { type, body: readFileSync(join(HERE, path)) }]))
  const fonts = new Map(FONTS.map(f => [f, readFileSync(join(HERE, 'fonts', f))]))
  const sessions = new Map()
  const paneRequests = new Map()
  const clients = new Set()
  const ttlMs = envMs('AGENTMON_WEB_TTL_MS', 90_000)
  const idleMs = envMs('AGENTMON_WEB_IDLE_MS', 60_000)
  let idleSince = Date.now()

  const send = (res, event, data) => res.write(`event: ${event}\ndata: ${data}\n\n`)
  const broadcast = (event, data) => {
    for (const res of clients) {
      // A tab that stopped reading would make this queue grow without end. Dropped, its EventSource reconnects once it wakes and gets every session again.
      if (res.writableLength > MAX_BACKLOG) res.destroy()
      else send(res, event, data)
    }
  }
  const packed = (id, json, age) => `{"id":${JSON.stringify(id)},"snapshot":${json}${age === undefined ? '' : `,"age":${age}`}}`
  // A session's last state outlives it, so a tab opened later shows where it stopped.
  const historyDir = process.env.AGENTMON_HISTORY || join(stateDir(), 'history')
  let ended = fixture ? [] : readEnded(historyDir)
  const drop = (id, isSilent = false) => {
    const s = sessions.get(id)
    if (s && !s.isKiro && !fixture) ended = saveEnded(historyDir, id, s.json, s.at)
    sessions.delete(id)
    paneRequests.delete(id)
    if (sessions.size === 0) idleSince = Date.now()
    broadcast('removed', JSON.stringify(isSilent ? { id, isSilent } : { id }))
  }

  // shortcut: no page-side save, add a POST behind isOwnPage+isReader if users want "save current layout" from the page.
  const viewsDir = join(stateDir(), 'views')
  let views = JSON.stringify(readViews(viewsDir, SHIPPED))

  // The Review page: projects found from the folders sessions work in, never from a path a page sends.
  const repos = makeRepos()
  const github = makeGithub()
  const indexes = new Map()
  // The first read of the transcripts takes seconds, so the page asks for the cost apart, and every project waits for the same read.
  const transcripts = new Map()
  let reading
  const spendRows = () => (reading ??= readSpend(undefined, transcripts).finally(() => (reading = undefined)))
  const cwdOf = json => {
    try {
      return JSON.parse(json)?.session?.cwd
    } catch {
      return undefined
    }
  }
  // Live and ended sessions' folders, then those of past sessions the mod recorded.
  const knownRepos = work => repos([...[...sessions].map(([id, s]) => [id, cwdOf(s.json)]), ...ended.filter(([id]) => !sessions.has(id)).map(([id, s]) => [id, cwdOf(s.json)]), ...work.map(w => [undefined, w.cwd])])
  const answerReview = async (res, path) => {
    const work = readWork(workDir())
    const list = await knownRepos(work)
    if (path === '/reviews') return reply(res, 200, 'application/json', JSON.stringify({ repos: list.map(({ id, name, sessions: ids }) => ({ id, name, sessions: ids })) }))
    const repo = list.find(r => r.id === path.slice(path.lastIndexOf('/') + 1))
    if (!repo) return reply(res, 404, 'text/plain', 'not found')
    const index = await readIndex(repo, indexes)
    if (!index) return reply(res, 404, 'text/plain', 'no history')
    if (path.startsWith('/spend/')) {
      const [folders, all, rows] = await Promise.all([foldersOf(repo.root), github(index, repo.root), spendRows()])
      return reply(res, 200, 'application/json', JSON.stringify(costsOf(rows, folders, all ?? [], index.ref)))
    }
    // Sessions of every folder of this project, its worktrees included.
    const rows = []
    for (const w of work) if ((await repos.find(w.cwd))?.id === repo.id) rows.push(...w.rows)
    const prs = await github(index, repo.root)
    return reply(res, 200, 'application/json', JSON.stringify({ ...index, work: rows.sort((a, b) => a.at - b.at), ...(prs ? { prs } : {}), ...readReview(reviewsDir(), index) }))
  }

  if (fixture) sessions.set('fixture', { json: JSON.stringify(JSON.parse(readFileSync(fixture, 'utf8'))), at: Infinity })

  const server = createServer((req, res) => {
    if (!isOurHost(req.headers.host, port)) return forbid(res)
    // The relay checked the gateway's signature, and the gateway already let this visitor into its dashboard.
    req.isProxied = (req.url ?? '').startsWith('/api/')
    // Without a lock, no proof to ask for: a browser always sends Origin on a POST, and the relay never does.
    if (req.isProxied && (isLocked ? !isSame(req.headers['x-agentmon-relay'], relayProof) : req.headers.origin !== undefined)) return forbid(res)
    const [path, query = ''] = (req.isProxied ? req.url.slice('/api'.length) : (req.url ?? '/')).split('?')
    const isOwn = req.isProxied || isOwnPage(req, port)

    if (req.method === 'GET') {
      if (path === '/') {
        // A VS Code webview may show this page in a tab, and so may Kiro Crew's own page while its gateway runs; no other page may.
        const frames = req.isProxied ? ["'self'"] : fixture ? [] : ['vscode-webview:', 'vscode-file:', ...(kiroHost()?.origins ?? [])]
        return reply(res, 200, 'text/html; charset=utf-8', page, frames.length ? { 'content-security-policy': HEADERS['content-security-policy'].replace("frame-ancestors 'none'", `frame-ancestors ${frames.join(' ')}`) } : {})
      }
      if (path === '/health') return reply(res, 200, 'application/json', JSON.stringify({ name: NAME, pid: process.pid, sessions: sessions.size, stamp, isLocked, boot }))
      // `ensure` proves it holds the secret and gets this run's key, with a proof that the server holds it too. The port and the run are in both proofs: one caught on another port, or from another run, is no use here.
      if (path === '/key') {
        const nonce = String(req.headers['x-agentmon-nonce'] ?? '')
        if (!isLocked || !/^[0-9a-f]{32}$/.test(nonce) || !isSame(req.headers['x-agentmon-proof'], sign(token, `client:${port}:${boot}:${nonce}`))) return forbid(res)
        return reply(res, 200, 'application/json', JSON.stringify({ key, mark, proof: sign(token, `server:${port}:${boot}:${nonce}:${key}:${mark}`) }))
      }
      const asset = assets.get(path)
      if (asset) return reply(res, 200, asset.type, asset.body)
      if (path.startsWith('/fonts/')) {
        const font = fonts.get(path.slice('/fonts/'.length))
        return font ? reply(res, 200, 'font/woff2', font) : reply(res, 404, 'text/plain', 'not found')
      }
      if (path === '/events') {
        if (!isReader(req, query)) return forbid(res)
        res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream' })
        send(res, 'build', String(stamp))
        send(res, 'sessions', JSON.stringify([...sessions.keys()]))
        if (clients.size === 0) views = JSON.stringify(readViews(viewsDir, SHIPPED))
        send(res, 'views', views)
        // A replay says how old it is: a dead session must not read as fresh to a tab that just connected. A fixture never ages.
        for (const [id, s] of sessions) send(res, 'snapshot', packed(id, s.json, s.at === Infinity ? undefined : Date.now() - s.at))
        // After the live ones, and with their age: the page shows them as stopped and opens on a live session.
        for (const [id, s] of ended) if (!sessions.has(id)) send(res, 'snapshot', packed(id, s.json, Math.max(Date.now() - s.at, ENDED_AGE_MS)))
        clients.add(res)
        req.on('close', () => clients.delete(res))
        return undefined
      }
      // Read from this machine's git for a tab of this account: never through Kiro Crew's gateway, never on the stream.
      if (path === '/reviews' || /^\/(review|spend)\/[0-9a-f]{16}$/.test(path)) {
        if (req.isProxied || !isReader(req, query)) return forbid(res)
        return void answerReview(res, path).catch(() => reply(res, 500, 'text/plain', 'failed'))
      }
      return reply(res, 404, 'text/plain', 'not found')
    }

    if (path === '/quit' && req.method === 'POST') {
      if (!isWriteAllowed(req) || (isLocked && !isSame(req.headers['x-agentmon-proof'], sign(token, `quit:${port}:${boot}`)))) return forbid(res)
      res.on('finish', () => process.exit(0))
      return reply(res, 204)
    }

    // A tab asks for its pass: given to a browser of this account, or for the one-time code in the address a session handed out.
    if (path === '/enter' && req.method === 'POST') {
      if (!isOwn) return forbid(res)
      const code = String(req.headers['x-agentmon-code'] ?? '')
      const isInvited = tickets.get(code) > Date.now()
      tickets.delete(code)
      const enter = () => reply(res, 200, 'application/json', JSON.stringify({ pass }))
      if (!isLocked || isInvited || req.isProxied) return enter()
      return void isAllowedUser(req).then(ok => (ok ? enter() : forbid(res))).catch(() => res.destroy())
    }
    // A session asks what the browser must open. Where the kernel names the account behind a connection, the plain address does; elsewhere it carries a code.
    // shortcut: that code shows in the opener's arguments, which other accounts can list, and whoever uses it first gets the pass; hand it over in a file if Windows machines are shared.
    if (path === '/ticket' && req.method === 'POST') {
      if (!isSessionWrite(req, res)) return forbid(res)
      if (!isLocked) return reply(res, 200, 'application/json', '{}')
      return void isAllowedUser(req).then(ok => {
        if (ok) return reply(res, 200, 'application/json', '{}')
        const now = Date.now()
        for (const [c, until] of tickets) if (until <= now || tickets.size >= KEEP_TICKETS) tickets.delete(c)
        const code = randomBytes(16).toString('hex')
        tickets.set(code, now + TICKET_MS)
        return reply(res, 200, 'application/json', JSON.stringify({ code }))
      }).catch(() => res.destroy())
    }

    const asked = path.match(/^\/pane\/([\w-]{1,80})\/(open|close)$/)
    if (asked && req.method === 'POST') {
      if (!isOwn || !isReader(req, query)) return forbid(res)
      if (!sessions.has(asked[1])) return reply(res, 404, 'text/plain', 'not found')
      paneRequests.set(asked[1], asked[2] === 'open')
      return reply(res, 204)
    }
    // Kiro Crew's tab names the chat beside it, so an idle or closed one is listed too while the tab shows it.
    const wants = path.match(/^\/kiro\/([\w-]{1,80})$/)
    if (wants && req.method === 'POST') {
      if (!isOwn || !isReader(req, query)) return forbid(res)
      wanted.delete(wants[1])
      if (wanted.size >= KEEP_WANTED) wanted.delete(wanted.keys().next().value)
      wanted.set(wants[1], Date.now() + KIRO_WANT_MS)
      return reply(res, 204)
    }
    const taken = path.match(/^\/pane\/([\w-]{1,80})$/)
    if (taken && req.method === 'POST') {
      if (!isSessionWrite(req, res)) return forbid(res)
      if (!sessions.has(taken[1])) return reply(res, 404)
      const isPaneOpen = paneRequests.get(taken[1])
      paneRequests.delete(taken[1])
      // The count lets a session with no tab to draw for spare its work. A header, because an older session takes any 200 for a pane request.
      const seen = { 'x-clients': String(clients.size) }
      return isPaneOpen === undefined ? reply(res, 204, undefined, undefined, seen) : reply(res, 200, 'application/json', JSON.stringify({ isOpen: isPaneOpen }), seen)
    }

    const match = /^\/state\/([\w-]{1,80})$/.exec(path)
    if (req.method !== 'POST' && req.method !== 'DELETE') return reply(res, 405, 'text/plain', 'method not allowed')
    if (!isSessionWrite(req, res)) return forbid(res)
    if (!match) return reply(res, 400, 'text/plain', 'bad session id')
    const id = match[1]

    if (req.method === 'DELETE') {
      drop(id)
      return reply(res, 204)
    }

    let size = 0
    const parts = []
    req.on('data', chunk => {
      size += chunk.length
      if (size <= MAX_BODY) parts.push(chunk)
    })
    req.on('end', () => {
      if (size > MAX_BODY) return reply(res, 413, 'text/plain', 'too large')
      let json
      try {
        const value = JSON.parse(Buffer.concat(parts).toString('utf8'))
        if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('no snapshot')
        // Written again: a line break in what was posted would end the event it is sent in.
        json = JSON.stringify(value)
      } catch {
        return reply(res, 400, 'text/plain', 'bad json')
      }
      sessions.set(id, { json, at: Date.now(), harness: 'claude' })
      broadcast('snapshot', packed(id, json))
      return reply(res, 204)
    })
    return undefined
  })

  // A crashed session sends no DELETE, so a silent one leaves by itself; the last one leaving ends the server.
  setInterval(() => {
    const now = Date.now()
    for (const [id, s] of sessions) if (now - s.at > ttlMs) drop(id, true)
    if (sessions.size === 0 && now - idleSince > idleMs && (fixture || !kiroHost())) process.exit(0)
    const next = clients.size ? JSON.stringify(readViews(viewsDir, SHIPPED)) : views
    if (next !== views) broadcast('views', (views = next))
  }, envMs('AGENTMON_WEB_SWEEP_MS', 5000))
  // A chat on the Claude harness with the mod loaded posts under the same id, and its own snapshot says more: that one stays.
  // Only behind the lock: a session chose `webToken: off` for itself, a Kiro Crew chat did not.
  const kiroCache = new Map()
  const wanted = new Map()
  const slotCache = new Map()
  const kiroIdleMs = envMs('AGENTMON_KIRO_IDLE_MS', 30 * 60_000)
  // Sessions in a VM or a container write here; listed under the same rules as a Kiro Crew chat.
  const spoolDir = process.env.AGENTMON_SPOOL || join(stateDir(), 'spool')
  const spoolCache = new Map()
  const codexCache = new Map()
  const cronCache = new Map()
  if (isLocked) setInterval(() => {
    const now = Date.now()
    const codex = withAgents(readCodex(codexHome(), now, kiroIdleMs, codexCache), codexCache)
    const isCodex = new Set(codex.map(([id]) => id))
    const live = new Map([...readKiro(kiroHome(), now, kiroIdleMs, kiroCache), ...readCron(kiroHome(), now, kiroIdleMs, cronCache), ...codex, ...readSpool(spoolDir, now, ttlMs, spoolCache)])
    for (const [slot, until] of wanted) {
      if (until < now) wanted.delete(slot)
      else if (![...live.values()].some(s => s.session.slot === slot)) {
        const got = readKiroSlot(kiroHome(), slot, now, slotCache)
        if (got) live.set(...got)
      }
    }
    for (const [id, s] of sessions) if (s.isKiro && !live.has(id)) drop(id)
    for (const [id, snapshot] of live) {
      const had = sessions.get(id)
      if (had && !had.isKiro) continue
      // The page calls a session silent after 45 s without a snapshot, so an idle chat is still sent, but not every 2 s.
      const mark = JSON.stringify({ ...snapshot, now: 0 })
      const isDue = had?.mark !== mark || now - had.sentAt > KIRO_RESEND_MS
      // A tab that connects in between gets the last one sent: as old as what the other tabs hold.
      const json = isDue ? JSON.stringify(snapshot) : had.json
      if (isDue) broadcast('snapshot', packed(id, json))
      // A spooled session is Claude Code in a VM or a container.
      const harness = isCodex.has(id) ? 'codex' : snapshot.session?.place ? 'claude' : 'kiro'
      sessions.set(id, { json, at: now, isKiro: true, mark, sentAt: isDue ? now : had.sentAt, harness })
    }
  }, envMs('AGENTMON_KIRO_POLL_MS', 2000))
  const otlp = fixture ? undefined : otlpTarget(process.env)
  const otlpSeen = new Map()
  if (otlp) setInterval(() => {
    if (sessions.size) void postOtlp(otlp, toOtlp([...sessions].map(([id, s]) => [id, JSON.parse(s.json), s.harness ?? 'claude']), otlpSeen, Date.now()))
  }, envMs('AGENTMON_OTLP_MS', 30_000))
  // A named event, not an SSE comment: the page must see it to notice a connection that hangs without closing. Empty data would not dispatch.
  setInterval(() => broadcast('ping', '1'), envMs('AGENTMON_WEB_PING_MS', 15_000))

  server.on('error', () => process.exit(1))
  server.listen(port, '127.0.0.1')
}

// A local JSON GET with a size cap: the port may be held by anything. `code` is why nothing answered.
// No shared agent: a kept-alive socket to a server that just quit would read as a port someone else holds.
function getJson(port, path, headers = {}) {
  return new Promise(resolve => {
    const req = get({ host: '127.0.0.1', port, path, headers, timeout: 1000, agent: false }, res => {
      let text = ''
      res.on('data', d => {
        text += d
        if (text.length > 65_536) req.destroy()
      })
      res.on('end', () => {
        try {
          resolve({ json: JSON.parse(text) })
        } catch {
          resolve({})
        }
      })
      res.on('close', () => resolve({}))
    })
    req.on('timeout', () => req.destroy())
    req.on('error', e => resolve({ code: e.code }))
  })
}

async function probe(port) {
  const { json, code } = await getJson(port, '/health')
  const { name, stamp, isLocked, boot } = json ?? {}
  // A server from before the stamp cannot be told to quit: leave it to idle out, on its port.
  if (name === NAME && typeof stamp === 'number') return { state: 'ours', stamp, isLocked, boot: String(boot ?? '') }
  return { state: code === 'ECONNREFUSED' ? 'free' : 'other' }
}

// This run's key and mark, from a server that proved it holds the account's secret; undefined from any other.
async function handshake(port, boot, token) {
  const nonce = randomBytes(16).toString('hex')
  const { json } = await getJson(port, '/key', { 'x-agentmon-nonce': nonce, 'x-agentmon-proof': sign(token, `client:${port}:${boot}:${nonce}`) })
  const { key, mark, proof } = json ?? {}
  return TOKEN.test(key) && TOKEN.test(mark) && isSame(proof, sign(token, `server:${port}:${boot}:${nonce}:${key}:${mark}`)) ? { key, mark } : undefined
}

function askToQuit(port, boot, token) {
  return new Promise(resolve => {
    const req = request({ host: '127.0.0.1', port, path: '/quit', method: 'POST', headers: { 'content-type': 'application/json', 'x-agentmon-proof': sign(token, `quit:${port}:${boot}`) }, timeout: 1000, agent: false }, res => {
      res.resume()
      res.on('end', resolve)
    })
    req.on('timeout', () => req.destroy())
    req.on('error', resolve)
    req.end('{}')
  })
}

// Detached with no pipes: the mod's `$.process.run` waits for this process's output to close, and the server outlives the session.
async function ensure(startPort, isOpen) {
  const mine = stampOfFiles()
  // Read only when a server asks for proof: `webToken: off` works in a home that cannot be written.
  let token
  const secret = () => {
    try {
      return (token ??= readToken())
    } catch (error) {
      process.stderr.write(`agentmon-live: no secret for the web view (${error.message}); set webToken to off, or make ~/.claude/agentmon-live writable\n`)
      return ''
    }
  }
  // Older files, or these files serving with no checks to a session that wants them; a session with `webToken: off` uses a checking server, so two settings never take turns replacing it.
  const isOlder = found => found.state === 'ours' && (found.stamp < mine || (found.stamp === mine && !found.isLocked && !isOpen))
  // A secret that cannot be read here (Kiro Crew's sandbox masks it) proves nothing to any server, and starts none that could run.
  if (!isOpen && !secret()) return 1
  for (let port = startPort; port < startPort + PORT_TRIES; port += 1) {
    let found = await probe(port)
    // shortcut: an older session that finds the port free in this gap can win it; the next ensure from a newer session replaces that server.
    if (isOlder(found)) {
      await askToQuit(port, found.boot, secret())
      for (let i = 0; i < 60 && isOlder(found); i += 1) {
        await new Promise(done => setTimeout(done, 50))
        found = await probe(port)
      }
    }
    if (found.state === 'free') {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve', String(port), ...(isOpen ? ['--open'] : [])], { detached: true, stdio: 'ignore', windowsHide: true })
      child.unref()
      // Two sessions starting together: the loser's server exits on the taken port, and this probe finds the winner's.
      let hasQuit = false
      for (let i = 0; i < 60 && found.state === 'free' && !hasQuit; i += 1) {
        await new Promise(done => setTimeout(done, 50))
        hasQuit = child.exitCode !== null
        found = await probe(port)
      }
      // Ours quit and nobody answers: Linux gives 32768 and up to outgoing connections, and one that holds the port refuses a probe yet blocks a listener.
      if (found.state === 'free' && hasQuit) continue
      // Still free: our server is slow to start, not refused. Trying the next port would start a second one beside it; the session retries.
      if (found.state === 'free') return 1
    }
    if (found.state === 'ours') {
      // A server that asks for no proof when one is wanted, or cannot give its own, is someone else's, whatever it calls itself: the next port.
      if (!isOpen && !found.isLocked) continue
      const run = found.isLocked ? secret() && (await handshake(port, found.boot, secret())) : {}
      if (!run) continue
      process.stdout.write(`${JSON.stringify({ port, ...run })}\n`)
      return 0
    }
  }
  return 1
}

// Kiro Crew's backend: its sandbox hides the crew log, so it hands the tab on to the server outside it, which the app's hook started.
// shortcut: the relay never starts that server itself, since one started in the sandbox cannot see the crew log; the hook or a Claude Code session starts it.
export function relay(port, upstream = 47311) {
  const nonces = new Set()
  // The first server from `upstream` on that proves it holds the account's secret: any program can say it is ours, and what it answers runs in the dashboard's origin.
  // shortcut: a server without the lock proves nothing, so it counts only when the gateway set AGENTMON_WEB_OPEN=1 for the relay too.
  const find = async token => {
    for (let at = upstream; at < upstream + PORT_TRIES; at += 1) {
      const found = await probe(at)
      if (found.state !== 'ours') continue
      if (found.isLocked ? await handshake(at, found.boot, token) : process.env.AGENTMON_WEB_OPEN === '1') return { port: at, boot: found.boot }
    }
    return undefined
  }
  let up
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') return reply(res, 200, 'application/json', JSON.stringify({ name: NAME, relay: upstream }))
    if (!(req.url ?? '').startsWith('/api/') || !isKiroProxy(req, nonces)) return forbid(res)
    const down = () => {
      up = undefined
      if (!res.headersSent) reply(res, 502, 'text/plain', "AgentMon Live's server is not running")
    }
    try {
      const token = readToken()
      up ??= await find(token)
      if (!up) return down()
      const headers = { host: `127.0.0.1:${up.port}`, 'x-agentmon-relay': sign(token, `relay:${up.port}:${up.boot}`) }
      for (const name of ['accept', 'content-type']) if (req.headers[name]) headers[name] = req.headers[name]
      const out = request({ host: '127.0.0.1', port: up.port, path: req.url, method: req.method, headers, agent: false }, answer => {
        if (answer.statusCode === 403) up = undefined
        res.writeHead(answer.statusCode, answer.headers)
        answer.pipe(res)
      })
      out.on('error', down)
      res.on('close', () => out.destroy())
      out.end()
    } catch {
      down()
    }
    return undefined
  })
  server.on('error', () => process.exit(1))
  server.listen(port, '127.0.0.1')
  return server
}

// An SSH shell has no DISPLAY even when the person has a desktop session on this machine; systemd knows that session's.
function desktopEnv() {
  if (process.platform !== 'linux' || process.env.DISPLAY || process.env.WAYLAND_DISPLAY) return process.env
  const { stdout } = spawnSync('systemctl', ['--user', 'show-environment'], { encoding: 'utf8', timeout: 2000 })
  const found = (stdout ?? '').split('\n').map(line => /^(DISPLAY|WAYLAND_DISPLAY|XAUTHORITY)=(.*)$/.exec(line)).filter(Boolean)
  return { ...process.env, ...Object.fromEntries(found.map(m => [m[1], m[2]])) }
}

const STARS_URL = 'https://github.com/codenotary/agentmon-live'

// The regex is what makes `cmd /c` safe here: it leaves no character the Windows shell would act on.
function open(url) {
  if (url !== STARS_URL && !/^http:\/\/127\.0\.0\.1:\d{1,5}\/?(\?c=[0-9a-f]{32})?(#review)?$/.test(url ?? '')) return Promise.resolve(2)
  const argv = process.platform === 'win32' ? ['cmd', '/c', 'start', '', url] : [process.platform === 'darwin' ? 'open' : 'xdg-open', url]
  return new Promise(resolve => {
    const child = spawn(argv[0], argv.slice(1), { detached: true, stdio: 'ignore', windowsHide: true, env: desktopEnv() })
    child.on('error', () => resolve(1))
    child.on('exit', code => resolve(code === 0 ? 0 : 1))
    child.unref()
    // An opener that starts the browser itself stays until the browser closes; one that failed has exited by now.
    setTimeout(() => resolve(0), 2000)
  })
}

// Run as a program; a test imports it for `uidFromLsof` only.
const isMain = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}
if (isMain()) {
  const [mode, arg, ...flags] = process.argv.slice(2)
  const isOpen = flags.includes('--open')
  // Kiro Crew starts an app's backend with no arguments and the port in PORT.
  if (mode === undefined && process.env.PORT) relay(Number(process.env.PORT))
  else if (mode === 'serve') serve(Number(arg), flags[0] === '--fixture' ? flags[1] : undefined, isOpen)
  else if (mode === 'ensure') process.exit(await ensure(Number(arg), isOpen))
  else if (mode === 'open') process.exit(await open(arg))
  else process.exit(2)
}
