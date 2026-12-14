// Draws the README's Review page pictures from the static demo in docs/review: the moving picture docs/web/review.gif
// and the repository's social preview docs/social-preview.png, which shows the demo's share image.
// `node scripts/review-shots.mjs`, after `npm i --no-save playwright gifenc pngjs && npx playwright install chromium`.
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

import gifenc from 'gifenc'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'

const { applyPalette, GIFEncoder, quantize } = gifenc
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DOCS = join(ROOT, 'docs')
const W = 960
const H = 600
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.png': 'image/png' }

// The demo as GitHub Pages serves it: a folder's index.html, and files without an extension as JSON.
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '')
  let file = join(DOCS, path)
  if (!file.startsWith(DOCS)) return res.writeHead(403).end()
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html')
  if (!existsSync(file)) return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/json' })
  createReadStream(file).pipe(res)
}).listen(0, '127.0.0.1')
await new Promise(resolve => server.once('listening', resolve))
const url = `http://127.0.0.1:${server.address().port}/review/`

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: W, height: H }, colorScheme: 'dark', acceptDownloads: true })
// No star prompt in the pictures: it asks once per browser, after a share.
await page.addInitScript(() => localStorage.setItem('agentmon-live-star-asked', '1'))
await page.goto(url)
await page.getByTestId('review').waitFor()
await page.getByTestId('review-chapter').first().waitFor()
await page.evaluate(() => document.fonts.ready)

const frames = []
const shot = async (ms = 90) => frames.push({ png: PNG.sync.read(await page.screenshot()), ms })
const hold = ms => { frames.at(-1).ms += ms }
const topOf = id => page.evaluate(sel => document.querySelector(sel).getBoundingClientRect().top + scrollY, id)
async function glide(to, steps = 10) {
  const from = await page.evaluate(() => scrollY)
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    await page.evaluate(y => scrollTo(0, y), from + (to - from) * (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2))
    await shot(70)
  }
}

await shot(); hold(1800)
await glide((await topOf('[data-testid=review-tiles]')) - 60); hold(1800)
await glide((await topOf('[data-testid=review-chapter]')) - 40); hold(1600)
// A chapter's evidence, and one change in it down to its PR, commit and release.
const chapter = page.getByTestId('review-chapter').first()
await chapter.locator('summary').first().click(); await shot(); hold(900)
await chapter.getByTestId('review-change').first().click(); await shot(); hold(300)
await glide((await topOf('[data-testid=review-proof]')) - 200, 6); hold(3200)
await glide(0, 8)
await page.getByTestId('review-wrapped').first().click()
await page.waitForTimeout(400)
await shot(); hold(2600)

// One palette for every frame, so colours hold still; a frame that did not change only lengthens the one before.
const sample = new Uint8Array(frames.filter((_, i) => i % 3 === 0).flatMap(f => [...f.png.data]))
const palette = quantize(sample, 128)
const gif = GIFEncoder()
let last
for (const f of frames) {
  const key = f.png.data.toString('base64')
  if (key === last?.key) { last.ms += f.ms; continue }
  last = { key, f, ms: f.ms }
  f.last = last
}
for (const f of frames.filter(f => f.last)) gif.writeFrame(applyPalette(f.png.data, palette), W, H, { palette, delay: f.last.ms, repeat: 0 })
gif.finish()
writeFileSync(join(DOCS, 'web/review.gif'), gif.bytes())

// The share image the demo saves, set beside the name and the claim.
await page.getByTestId('review-share').click()
const download = await page.waitForEvent('download')
const card = readFileSync(await download.path()).toString('base64')
const icon = readFileSync(join(ROOT, '.claude-plugin/icon.png')).toString('base64')
const font = name => `url(data:font/woff2;base64,${readFileSync(join(ROOT, 'server/fonts', name)).toString('base64')})`
const social = await browser.newPage({ viewport: { width: 1280, height: 640 } })
await social.setContent(`<!doctype html><style>
@font-face { font-family: Manrope; src: ${font('manrope-latin-700-normal.woff2')}; font-weight: 700; }
@font-face { font-family: 'DM Sans'; src: ${font('dm-sans-latin-400-normal.woff2')}; font-weight: 400; }
body { margin: 0; width: 1280px; height: 640px; background: #0b0e14; color: #e8ecf4; font-family: 'DM Sans'; display: flex; align-items: center; gap: 48px; padding: 0 56px 0 64px; box-sizing: border-box; overflow: hidden; }
.text { flex: 0 0 470px; }
.name { display: flex; align-items: center; gap: 18px; font: 700 44px Manrope; letter-spacing: -.02em; }
.name img { width: 76px; height: 76px; border-radius: 18px; }
h1 { margin: 36px 0 18px; font: 700 38px/1.15 Manrope; letter-spacing: -.02em; }
p { margin: 0; color: #a3adc2; font-size: 22px; line-height: 1.45; }
.card { width: 660px; border-radius: 18px; box-shadow: 0 24px 60px rgb(0 0 0 / .55); border: 1px solid #2a3247; }
</style><div class="text"><div class="name"><img src="data:image/png;base64,${icon}">AgentMon Live</div>
<h1>Your agent said done. AgentMon checked.</h1>
<p>A done gate for Claude Code, a live view of every session, and a review of what you built, from your Git history.</p></div>
<img class="card" src="data:image/png;base64,${card}">`)
await social.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map(i => i.decode())]))
await social.screenshot({ path: join(DOCS, 'social-preview.png') })

await browser.close()
server.close()
console.log(`review.gif: ${frames.filter(f => f.last).length} frames`)
