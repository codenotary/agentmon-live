// Draws the README's web view pictures from a made-up session, one per section of the page's navigation: `node scripts/readme-shots.mjs` (setup as for web-shot.mjs, in docs/develop.md, plus ffmpeg for the moving picture).
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'docs/web')
const PORT = '27392'
const url = `http://127.0.0.1:${PORT}/`
const raw = readFileSync(join(ROOT, 'tests/fixtures/snapshot.json'), 'utf8')
const base = JSON.parse(raw.replaceAll('agent-radar', 'shop-api').replaceAll('parser.test', 'coupon.test').replaceAll('parse(', 'round(').replaceAll('web.test', 'payment.test'))
const { version } = JSON.parse(readFileSync(join(ROOT, '.claude-plugin/plugin.json'), 'utf8'))
const NOW = base.now
const ago = seconds => NOW - seconds * 1000
const repo = name => `/home/dev/github/shop-api/${name}`

const TOOLS = [['Read', 'src/checkout/coupon.ts'], ['Grep', 'applyCoupon'], ['Read', 'src/checkout/total.ts'], ['Bash', 'npm test -- coupon'], ['Edit', 'src/checkout/coupon.ts'], ['Read', 'tests/coupon.test.ts']]
const AGENTS = [
  { id: 'map', type: 'Explore', model: 'haiku', task: 'Map the checkout', from: 108, to: 74, every: 4 },
  { id: 'callers', type: 'Explore', model: 'haiku', task: 'Find the callers', from: 106, to: 66, every: 6 },
  { id: 'review', type: 'reviewer', model: 'sonnet', task: 'Review the change', from: 62, to: 26, every: 5 },
  { id: 'tests', type: 'tester', model: 'sonnet', task: 'Run the tests', from: 60, to: 32, every: 4, failAt: 2, tests: 'FAIL', testsWhy: '2 failing: coupon rounds half down' },
  { id: 'fix', type: 'coder', model: 'opus', task: 'Fix the rounding bug', from: 30, every: 3 },
  { id: 'rerun', type: 'tester', model: 'sonnet', task: 'Run the tests again', from: 14, every: 3 },
]

const trace = []
const log = []
const MAIN = 'main session'
for (const [at, tool, what, ms, isFailed] of [[110, 'Read', 'README.md', 90], [109, 'Grep', 'coupon', 240], [72, 'Read', 'src/checkout/coupon.ts', 80], [70, 'Edit', 'src/checkout/coupon.ts', 310], [68, 'Bash', 'npx tsc --noEmit', 9000], [44, 'Read', 'tests/coupon.test.ts', 70], [24, 'Bash', 'git diff --stat', 200], [6, 'Read', 'src/checkout/total.ts', 90]]) {
  trace.push({ id: `m${at}`, at: ago(at), who: MAIN, tool, what, ms, ...(isFailed ? { isFailed } : {}) })
}
const agents = AGENTS.map((a, index) => {
  const end = a.to ?? 0
  const count = Math.floor((a.from - end) / a.every)
  trace.push({ id: `start-${a.id}`, at: ago(a.from + 1), who: MAIN, tool: 'Agent', what: a.task, ms: 800 })
  for (let i = 0; i < count; i += 1) {
    const [tool, what] = TOOLS[(i + index) % TOOLS.length]
    const isFailed = i === a.failAt
    const isLast = a.to === undefined && i === count - 1
    trace.push({ id: `${a.id}-${i}`, at: ago(a.from - i * a.every - 1), who: a.type, agentId: a.id, tool: isFailed ? 'Bash' : tool, what: isFailed ? 'npm test -- payment' : what, ...(isLast ? {} : { ms: 1500 + (i % 3) * 900 }), ...(isFailed ? { isFailed, error: 'exit 1' } : {}) })
  }
  log.push({ at: ago(a.from), who: a.type, what: a.task, result: 'started', agentId: a.id })
  if (a.tests) log.push({ at: ago(end + 1), who: a.type, what: 'Tests failed', result: `${a.tests} (reported)`, agentId: a.id })
  if (a.to !== undefined) log.push({ at: ago(a.to), who: a.type, what: 'done', result: `${index + 1} files · ${count} tools`, agentId: a.id })
  return {
    id: a.id, type: a.type, model: a.model, effort: '', task: a.task, status: a.to === undefined ? 'running' : 'done', files: a.to === undefined ? 1 : index + 1, tools: count,
    input: 42_000 + index * 31_000, output: 1800 + index * 700, cached: 30_000 + index * 20_000, usd: 0.08 + index * 0.21, startedAt: ago(a.from), callId: `start-${a.id}`, prompt: `${a.task}. Report what you find, with file and line.`,
    ...(a.to === undefined ? {} : { endedAt: ago(a.to) }), ...(a.tests ? { tests: a.tests, testsWhy: a.testsWhy, errors: 1 } : {}),
  }
})
trace.sort((x, y) => x.at - y.at)
const running = trace.filter(c => c.ms === undefined).map(c => ({ id: c.id, who: c.who, tool: c.tool, what: c.what, startedAt: c.at, agentId: c.agentId }))
const edited = { 'src/checkout/coupon.ts': [12, 4], 'tests/coupon.test.ts': [20, 2], 'src/checkout/total.ts': [130, 3], 'src/checkout/index.ts': [150, 1] }
const reads = { 'src/checkout/cart.ts': 5, 'README.md': 1, 'src/money.ts': 2, 'package.json': 1 }
const fromEntries = (list, f) => Object.fromEntries(Object.entries(list).map(([path, v]) => [repo(path), f(v)]))

const snapshot = {
  ...base,
  session: { id: 'readme', cwd: '/home/dev/github/shop-api', branch: 'fix-coupon-rounding' },
  build: version,
  focus: [
    { key: 'agent:tests:1', tag: 'FAIL', text: 'tester 2 failing: coupon rounds half down', isUrgent: true },
    { key: 'context:7', tag: 'context', text: 'Context is 38% full, and your sessions here compact near 70%.', isUrgent: false },
  ],
  usage: { ctxPct: 38, ctxTokens: 380_000, ctxWindow: 1_000_000, compactPct: 48, cache: { ttl: '1h', expiresAt: NOW + 41 * 60_000, readUsd: 0.08, writeUsd: 3.04 }, rate: [{ kind: 'five_hour', pct: 18, resetsAt: NOW + 3 * 3_600_000 }, { kind: 'seven_day', pct: 41, resetsAt: NOW + 4 * 86_400_000 }], usd: 3.12 },
  turns: [...base.turns.filter(t => !t.isLive), { startedAt: ago(112), wallMs: 112_000, buckets: { model: 46_000, agents: 52_000, shell: 9000, edit: 5000 }, isLive: true, cachePct: 97, prompt: 'Coupons round the wrong way at checkout, find out why and fix it' }],
  main: { ...base.main, turnAt: ago(112) },
  turnCount: 12,
  active: running,
  calls: [],
  trace,
  agents,
  checks: [{ kind: 'test', command: 'npm test', who: MAIN, at: ago(95), result: 'ok', ran: 214 }, { kind: 'typecheck', command: 'npx tsc --noEmit', who: MAIN, at: ago(68), result: 'ok' }, { kind: 'lint', command: 'npm run lint', who: MAIN, at: ago(300), result: 'ok' }],
  files: { read: Object.keys(reads).map(repo), edited: Object.keys(edited).map(repo), editedAt: ago(12), editedTimes: fromEntries(edited, ([at]) => ago(at)) },
  log: log.sort((x, y) => x.at - y.at),
  tasks: [{ id: '1', subject: 'Find why coupons round down', status: 'completed' }, { id: '2', subject: 'Fix the rounding', status: 'in_progress' }, { id: '3', subject: 'Run the payment tests', status: 'pending' }],
  insights: {
    ...base.insights,
    slow: [{ tool: 'Bash', what: 'npx tsc --noEmit', who: MAIN, ms: 9000, at: ago(68) }],
    big: [{ tool: 'Read', what: 'src/checkout/cart.ts', tokens: 14_000, at: ago(100) }],
    tokens: { mainIn: 2_400_000, mainOut: 41_000, mainCached: 2_230_000, agentsIn: 610_000, agentsOut: 18_000 },
    reads: fromEntries(reads, n => n),
    edits: fromEntries(edited, ([, n]) => n),
    sizes: { [repo('tests/coupon.test.ts')]: { now: 1800 }, [repo('src/checkout/coupon.ts')]: { first: 2600, now: 2750 } },
  },
}

// Its own empty folders: the server would otherwise show this machine's ended sessions beside the made-up one.
const STATE = mkdtempSync(join(tmpdir(), 'agentmon-shots-'))
const server = spawn(process.execPath, [join(ROOT, 'server/web.mjs'), 'serve', PORT, '--open'], { stdio: 'inherit', env: { ...process.env, KIROCREW_HOME: '/nonexistent', CODEX_HOME: '/nonexistent', AGENTMON_HISTORY: join(STATE, 'history'), AGENTMON_SPOOL: join(STATE, 'spool') } })
process.on('exit', () => server.kill())
await new Promise(done => setTimeout(done, 500))
await fetch(`${url}state/readme`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(snapshot) })

mkdirSync(OUT, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage({ colorScheme: 'dark', viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2, reducedMotion: 'reduce' })
await page.goto(`${url}#session`)
await page.waitForSelector('[data-testid=instruments]')
// In a picture of one section, the bar that stays on top while scrolling would cover it.
await page.addStyleTag({ content: 'header { position: static !important; }' })
await page.waitForTimeout(800)
const problems = []
const shots = { band: '[data-testid=instruments]', flow: '#flow', overview: '.grid:has(#running)', calls: '#section-calls', verification: '#section-verification', agents: '#section-agents', files: '#section-files', log: '#section-log' }
for (const [name, selector] of Object.entries(shots)) {
  const where = page.locator(selector).first()
  if (await where.count() === 0) problems.push(`no ${selector}`)
  else await where.screenshot({ path: join(OUT, `${name}.png`) })
}
// Calls that reach other systems, for the Destinations picture only.
const reach = [
  [100, 'psql -h shop-db1 -c "select code, amount from coupons limit 20"', 'db', 'shop-db1', 900],
  [90, 'psql "$DATABASE_URL" -f checks/rounding.sql', 'db', undefined, 700],
  [80, 'curl -s https://api.stripe.com/v1/coupons', 'web', 'api.stripe.com', 600],
  [52, 'ssh admin@web2 systemctl status shop-api', 'ssh', 'admin@web2', 1200],
  [40, 'kubectl --context staging rollout status deploy/shop-api', 'k8s', 'staging', 4000, true],
  [3, 'ssh admin@web2 tail -n 50 /var/log/shop-api.log', 'ssh', 'admin@web2'],
].map(([at, what, kind, name, ms, isFailed], i) => ({ id: `reach-${i}`, at: ago(at), who: MAIN, tool: 'Bash', what, dest: [{ kind, ...(name ? { name } : {}), source: 'command' }], ...(ms ? { ms } : {}), ...(isFailed ? { isFailed, error: 'exit 1' } : {}) }))
await fetch(`${url}state/readme`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...snapshot, trace: [...trace, ...reach].sort((x, y) => x.at - y.at), active: [...running, ...reach.filter(c => c.ms === undefined).map(c => ({ ...c, startedAt: c.at }))] }) })
const map = page.locator('#destinations')
await map.waitFor()
await map.screenshot({ path: join(OUT, 'destinations.png') })
// The moving picture: the same session replayed up to each moment, `t` seconds before its end.
const atMoment = t => {
  const now = ago(t)
  const done = 1 - t / 112
  const seen = trace.filter(c => c.at <= now).map(({ ms, ...c }) => (ms !== undefined && c.at + ms <= now ? { ...c, ms } : c))
  return {
    ...snapshot,
    now,
    gate: undefined,
    trace: seen,
    active: seen.filter(c => c.ms === undefined).map(c => ({ id: c.id, who: c.who, tool: c.tool, what: c.what, startedAt: c.at, agentId: c.agentId })),
    agents: agents.filter(a => a.startedAt <= now).map(({ endedAt, tests, testsWhy, errors, ...a }) => (endedAt !== undefined && endedAt <= now ? { ...a, endedAt, ...(tests ? { tests, testsWhy, errors } : {}) } : { ...a, status: 'running' })),
    focus: snapshot.focus.filter(f => t <= 32 || !f.isUrgent),
    checks: snapshot.checks.filter(c => c.at <= now),
    log: snapshot.log.filter(l => l.at <= now),
    usage: { ...snapshot.usage, ctxPct: Math.round(12 + 26 * done), compactPct: Math.round((12 + 26 * done) / 0.8), ctxTokens: Math.round(120_000 + 260_000 * done), usd: 1 + 2.12 * done },
    turns: snapshot.turns.map(x => (x.isLive ? { ...x, wallMs: 112_000 - t * 1000, buckets: Object.fromEntries(Object.entries(x.buckets).map(([k, v]) => [k, v * done])) } : x)),
  }
}
const frameDir = mkdtempSync(join(tmpdir(), 'readme-frames-'))
// The page must meet the session at its start, or the final Focus items show as cleared.
await fetch(`${url}state/readme`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(atMoment(112)) })
const live = await browser.newPage({ colorScheme: 'dark', viewport: { width: 1440, height: 860 }, reducedMotion: 'reduce' })
await live.goto(`${url}#session`)
await live.waitForSelector('[data-testid=instruments]')
for (let t = 112, i = 0; t >= 0; t -= 2, i += 1) {
  await fetch(`${url}state/readme`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(atMoment(t)) })
  await live.waitForTimeout(200)
  await live.screenshot({ path: join(frameDir, `${String(i).padStart(3, '0')}.png`) })
}
const gif = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '8', '-i', join(frameDir, '%03d.png'), '-vf', 'tpad=stop_mode=clone:stop_duration=3,scale=1100:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', join(OUT, 'live.gif')], { stdio: 'inherit' })
rmSync(frameDir, { recursive: true })
if (gif.status !== 0) problems.push('ffmpeg failed')
await browser.close()
server.kill()
console.log(problems.length ? problems.join('\n') : `drawn in ${OUT}`)
process.exitCode = problems.length ? 1 : 0
