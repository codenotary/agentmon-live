// Shows the All sessions page moving: serves the fixture, adds sessions in several states, feeds them tool calls, and screenshots it with motion on.
// `npm i --no-save playwright && npx playwright install chromium && node scripts/fleet-demo.mjs <out dir> [seconds]`. With seconds, it keeps feeding that long and screenshots every few.
// `node scripts/fleet-demo.mjs docs/web/fleet.gif [seconds]` records the README's moving picture instead, after `npm i --no-save gifenc pngjs` as well.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PORT = '27391'
const out = process.argv[2] ?? '.'
const isGif = out.endsWith('.gif')
const seconds = Number(process.argv[3] ?? (isGif ? 12 : 24))
const env = { ...process.env, HOME: mkdtempSync(join(tmpdir(), 'agentmon-demo-')) }
const fixturePath = join(ROOT, 'tests/fixtures/snapshot.json')
const server = spawn(process.execPath, [join(ROOT, 'server/web.mjs'), 'serve', PORT, '--fixture', fixturePath], { stdio: 'inherit', env })
process.on('exit', () => server.kill())
await new Promise(done => setTimeout(done, 500))
const base = `http://127.0.0.1:${PORT}`
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'))

const now = () => Date.now()
const agent = (id, status, task) => ({ ...fixture.agents[0], id, status, task, startedAt: now() - 60_000, lastAt: now() })
// Six sessions as a developer might run them on one afternoon: each with its own branch, model, tool habits and pace (calls a minute).
const sessions = {
  pay: {
    cwd: '/home/dev/payments-api', branch: 'refund-flow', model: 'claude-opus-5-5', usd: 6.84, ctx: 71, pace: 14,
    agents: [agent('a1', 'running', 'Map the refund flow'), agent('a2', 'running', 'Write the migration'), agent('a3', 'running', 'Review the schema')],
    tools: { Read: 5, Grep: 3, Edit: 4, Bash: 4, Agent: 1, Write: 1 },
    what: { Read: 'src/refunds/service.ts', Grep: 'refundId', Edit: 'src/refunds/handler.ts', Bash: 'go test ./refunds/...', Agent: 'Review the schema', Write: 'migrations/0042_refunds.sql' },
  },
  shop: {
    cwd: '/home/dev/storefront', branch: 'checkout-v2', model: 'claude-sonnet-5-5', usd: 2.35, ctx: 38, pace: 8,
    asking: { tool: 'Bash', what: 'npm publish --tag next' },
    tools: { Read: 4, Edit: 5, Bash: 3, Glob: 1, WebFetch: 1 },
    what: { Read: 'app/checkout/page.tsx', Edit: 'app/checkout/summary.tsx', Bash: 'npm run build', Glob: 'app/**/*.tsx', WebFetch: 'nextjs.org/docs/app' },
  },
  auth: {
    cwd: '/home/dev/identity', branch: 'token-refresh', model: 'claude-opus-5-5', usd: 8.42, ctx: 62, pace: 11, retry: true,
    tools: { Bash: 6, Edit: 3, Read: 3, Grep: 1 },
    what: { Bash: 'pytest tests/test_auth.py -k timeout', Edit: 'auth/refresh.py', Read: 'auth/session.py', Grep: 'expires_at' },
  },
  infra: {
    cwd: '/home/dev/infra', branch: 'eks-upgrade', model: 'claude-opus-5-5', usd: 4.18, ctx: 54, pace: 5,
    agents: [agent('b1', 'waiting', 'Approve the plan')],
    asking: { tool: 'Bash', what: 'terraform apply -target=module.eks' },
    tools: { Bash: 4, Read: 3, 'mcp__github__search_code': 2, WebSearch: 1 },
    what: { Bash: 'terraform plan', Read: 'modules/eks/main.tf', 'mcp__github__search_code': 'aws_eks_node_group', WebSearch: 'EKS 1.33 upgrade notes' },
  },
  ml: {
    cwd: '/home/dev/ranker', branch: 'feature-store', model: 'claude-sonnet-5-5', usd: 1.30, ctx: 22, pace: 6,
    tools: { Read: 4, Bash: 3, Edit: 2, 'mcp__notebook__run_cell': 2, WebFetch: 1 },
    what: { Read: 'ranker/features.py', Bash: 'python -m ranker.eval', Edit: 'ranker/features.py', 'mcp__notebook__run_cell': 'eval.ipynb cell 12', WebFetch: 'arxiv.org/abs/2405.01234' },
  },
  docs: { cwd: '/home/dev/storefront/.claude/worktrees/docs-pass', branch: 'docs-pass', model: 'claude-haiku-5-5', usd: 0.62, ctx: 18, pace: 0, idle: true, tools: { Read: 1 }, what: { Read: 'docs/index.md' } },
}
const pick = s => {
  const all = Object.entries(s.tools)
  let r = Math.random() * all.reduce((a, [, w]) => a + w, 0)
  for (const [tool, w] of all) if ((r -= w) < 0) return tool
  return all[0][0]
}
// A retry loop fails its test run nearly every time; other sessions fail now and then.
const failOf = (s, tool) => (s.retry && tool === 'Bash' ? Math.random() < 0.8 : Math.random() < 0.03)
const traces = Object.fromEntries(Object.keys(sessions).map(id => [id, []]))
let n = 0
const callOf = (id, s, at) => {
  n += 1
  const tool = pick(s)
  const fromAgent = s.agents?.length && Math.random() < 0.55 ? s.agents[n % s.agents.length].id : undefined
  return { id: `c${n}`, at, who: fromAgent ? 'agent' : 'main session', tool, what: s.what[tool] ?? '', ms: 80 + Math.round(Math.random() * 4000), isFailed: failOf(s, tool), agentId: fromAgent }
}
// Half an hour of history at each session's pace, swelling and easing, so the lines have a shape from the start.
for (const [id, s] of Object.entries(sessions)) {
  for (let m = 30; m >= 1; m -= 1) {
    const count = s.idle ? (m > 14 ? Math.round(Math.random() * 6) : 0) : Math.round(s.pace * (0.6 + Math.random() * 0.6) * (1 + Math.sin(m / 4 + id.length) * 0.4))
    for (let i = 0; i < count; i += 1) traces[id].push(callOf(id, s, now() - m * 60_000 + Math.random() * 60_000))
  }
  traces[id].sort((a, b) => a.at - b.at)
}

function snapshotOf(id) {
  const s = sessions[id]
  const t = now()
  const isIdle = Boolean(s.idle)
  return {
    ...fixture,
    now: t,
    session: { ...fixture.session, id, cwd: s.cwd, branch: s.branch },
    main: { ...fixture.main, model: s.model, turnLive: !isIdle, turnAt: t - 120_000 },
    usage: { ...fixture.usage, usd: s.usd, ctxPct: s.ctx, compactPct: Math.round((s.ctx / 92) * 100) },
    agents: s.agents ?? [],
    active: s.asking ? [{ id: `ask-${id}`, who: 'main session', tool: s.asking.tool, what: s.asking.what, startedAt: t - (id === 'infra' ? 190_000 : 75_000), isAsking: true }] : isIdle ? [] : [{ id: `run-${id}`, who: 'main session', tool: 'Bash', what: s.what.Bash ?? 'npm test', startedAt: t - 9000 }],
    focus: s.retry ? [{ key: 'check:test:auth', tag: 'failed', text: 'pytest tests/test_auth.py failed 4 times in a row', isUrgent: true }] : [],
    trace: traces[id],
  }
}

// Feeds the sessions in the background and screenshots as fast as the browser allows, each frame shown as long as it took.
async function recordGif() {
  const { default: gifenc } = await import('gifenc')
  const { PNG } = await import('pngjs')
  const timer = setInterval(() => { feed(); for (const id of Object.keys(sessions)) post(id).catch(() => {}) }, 1000)
  await page.waitForTimeout(4000) // the map settles and the points start running
  const frames = []
  const started = now()
  while (now() - started < seconds * 1000) frames.push({ shot: await page.screenshot(), at: now() })
  for (const f of frames) f.png = PNG.sync.read(f.shot)
  clearInterval(timer)
  const { width: W, height: H } = page.viewportSize()
  const { applyPalette, GIFEncoder, quantize } = gifenc
  // One palette for every frame, so colours hold still, plus one transparent entry: a pixel the frame before already shows is left
  // transparent, which keeps the file small, since only the map's points and the numbers move.
  const palette = quantize(new Uint8Array(frames.filter((_, i) => i % 6 === 0).flatMap(f => [...f.png.data])), 127)
  const clear = palette.length
  palette.push([0, 0, 0])
  const gif = GIFEncoder()
  let shown
  frames.forEach((f, i) => {
    const index = applyPalette(f.png.data, palette.slice(0, clear))
    const delay = (frames[i + 1]?.at ?? f.at + 100) - f.at
    if (!shown) {
      shown = index
      return gif.writeFrame(index, W, H, { palette, delay, repeat: 0 })
    }
    const diff = index.map((v, k) => (v === shown[k] ? clear : ((shown[k] = v), v)))
    gif.writeFrame(diff, W, H, { delay, transparent: true, transparentIndex: clear, dispose: 1 })
  })
  gif.finish()
  writeFileSync(out, gif.bytes())
  await browser.close()
  server.kill()
  console.log(`${out}: ${frames.length} frames, ${Math.round(gif.bytes().length / 1024)} KB`)
  process.exit(0)
}

async function post(id) {
  await fetch(`${base}/state/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(snapshotOf(id)) })
}

// Each second, calls arrive at each working session at its pace; a session that waits for you sends none.
function feed() {
  for (const [id, s] of Object.entries(sessions)) {
    if (s.idle || s.asking) continue
    const count = Math.floor(s.pace / 60 * (0.5 + Math.random() * 1.5) * 4) // a little faster than life, so a short run shows motion
    for (let i = 0; i < count; i += 1) traces[id].push(callOf(id, s, now()))
    traces[id] = traces[id].slice(-500)
    s.usd += s.pace * 0.0009 * Math.random()
  }
}

for (const id of Object.keys(sessions)) await post(id)
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: isGif ? { width: 1200, height: 860 } : { width: 1440, height: 900 }, colorScheme: 'dark' })
page.on('pageerror', e => console.error('page error:', e.message))
await page.goto(`${base}/#sessions`)
await page.waitForSelector('[data-testid=fleet-map]')
if (isGif) await recordGif()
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
