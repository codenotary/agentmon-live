// Shows the All sessions page moving: serves the fixture, adds sessions in several states, feeds them tool calls, and screenshots it with motion on.
// `npm i --no-save playwright && npx playwright install chromium && node scripts/fleet-demo.mjs <out dir> [seconds]`. With seconds, it keeps feeding that long and screenshots every few.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PORT = '27391'
const out = process.argv[2] ?? '.'
const seconds = Number(process.argv[3] ?? 24)
const env = { ...process.env, HOME: mkdtempSync(join(tmpdir(), 'agentmon-demo-')) }
const fixturePath = join(ROOT, 'tests/fixtures/snapshot.json')
const server = spawn(process.execPath, [join(ROOT, 'server/web.mjs'), 'serve', PORT, '--fixture', fixturePath], { stdio: 'inherit', env })
process.on('exit', () => server.kill())
await new Promise(done => setTimeout(done, 500))
const base = `http://127.0.0.1:${PORT}`
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'))

const now = () => Date.now()
const agent = (id, status, task) => ({ ...fixture.agents[0], id, status, task, startedAt: now() - 60_000, lastAt: now() })
const sessions = {
  api: { cwd: '/home/dev/payments-api', usd: 4.1, ctx: 71, agents: [agent('a1', 'running', 'Map the refund flow'), agent('a2', 'running', 'Write the migration'), agent('a3', 'running', 'Review the schema')] },
  web: { cwd: '/home/dev/storefront', usd: 2.35, ctx: 38, asking: { tool: 'Bash', what: 'npm publish --tag next' } },
  docs: { cwd: '/home/dev/storefront/.claude/worktrees/docs-pass', usd: 0.62, ctx: 22, idle: true },
  infra: { cwd: '/home/dev/infra', usd: 7.9, ctx: 88, agents: [agent('b1', 'waiting', 'Approve the plan')] },
  ml: { cwd: '/home/dev/ranker', usd: 1.2, ctx: 15 },
}
const tools = ['Read', 'Bash', 'Edit', 'Grep', 'Bash', 'Read', 'Agent', 'Edit', 'WebFetch', 'mcp__github__search_code', 'Bash', 'Write']
const traces = Object.fromEntries(Object.keys(sessions).map(id => [id, []]))
let n = 0
// Half an hour of history, busier lately, so the chart has a shape from the start.
for (const [id, s] of Object.entries(sessions)) {
  if (s.idle) continue
  for (let m = 30; m >= 1; m -= 1) {
    const count = Math.round((2 + Math.random() * 4) * (1 + Math.sin(m / 5) * 0.6) * (s.agents?.length ? 1.6 : 1))
    for (let i = 0; i < count; i += 1) {
      n += 1
      traces[id].push({ id: `h${n}`, at: Date.now() - m * 60_000 + Math.random() * 60_000, who: 'main session', tool: tools[n % tools.length], what: 'src/app.ts', ms: 120, isFailed: Math.random() < 0.05 })
    }
  }
}

function snapshotOf(id) {
  const s = sessions[id]
  const t = now()
  const isIdle = Boolean(s.idle)
  return {
    ...fixture,
    now: t,
    session: { ...fixture.session, id, cwd: s.cwd },
    main: { ...fixture.main, turnLive: !isIdle, turnAt: t - 120_000 },
    usage: { ...fixture.usage, usd: s.usd, ctxPct: s.ctx, compactPct: Math.round((s.ctx / 92) * 100) },
    agents: s.agents ?? [],
    active: s.asking ? [{ id: `ask-${id}`, who: 'main session', tool: s.asking.tool, what: s.asking.what, startedAt: t - 75_000, isAsking: true }] : isIdle ? [] : [{ id: `run-${id}`, who: 'main session', tool: 'Bash', what: 'npm test', startedAt: t - 9000 }],
    focus: id === 'infra' ? fixture.focus : [],
    trace: traces[id],
  }
}

async function post(id) {
  await fetch(`${base}/state/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(snapshotOf(id)) })
}

// Calls arrive at each working session; some come from its subagents, a few fail.
function feed() {
  for (const [id, s] of Object.entries(sessions)) {
    if (s.idle || s.asking) continue
    const count = 1 + Math.floor(Math.random() * (s.agents?.length ? 5 : 3))
    for (let i = 0; i < count; i += 1) {
      n += 1
      const fromAgent = s.agents?.length && Math.random() < 0.6 ? s.agents[n % s.agents.length].id : undefined
      traces[id].push({ id: `c${n}`, at: now(), who: fromAgent ? 'agent' : 'main session', tool: tools[n % tools.length], what: 'src/app.ts', ms: 120, isFailed: Math.random() < 0.08, agentId: fromAgent })
    }
    traces[id] = traces[id].slice(-500)
    s.usd += Math.random() * 0.04
  }
}

for (const id of Object.keys(sessions)) await post(id)
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' })
page.on('pageerror', e => console.error('page error:', e.message))
await page.goto(`${base}/#sessions`)
await page.waitForSelector('[data-testid=fleet-map]')
const started = now()
let shot = 0
while (now() - started < seconds * 1000) {
  feed()
  for (const id of Object.keys(sessions)) await post(id)
  await page.waitForTimeout(1000)
  if (Math.round((now() - started) / 1000) % 4 === 0) {
    shot += 1
    await page.screenshot({ path: join(out, `fleet-demo-${String(shot).padStart(2, '0')}.png`) })
  }
}
await page.setViewportSize({ width: 390, height: 844 })
await page.waitForTimeout(800)
await page.screenshot({ path: join(out, 'fleet-demo-phone.png'), fullPage: true })
await browser.close()
server.kill()
console.log(`screenshots: ${shot + 1}`)
