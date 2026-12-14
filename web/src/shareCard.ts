// The Review page's share image: one period of one project, or all of them, drawn on a canvas as a 1200×675 card (2× for sharp text), the size X and LinkedIn show whole.
// Drawn here rather than copied from the page, so it looks the same in either theme and at any window size.
import { wrapText, type Card } from './review.ts'

const W = 1200
const H = 675
const SCALE = 2
const PAD = 64
const INK = '#f4f4ff'
const DIM = '#b9bbe0'
const LINE = 'rgba(255,255,255,.14)'

const DISPLAY = 'Manrope, "DM Sans", system-ui, sans-serif'
const SANS = '"DM Sans", system-ui, "Segoe UI", sans-serif'
const MONO = '"JetBrains Mono", ui-monospace, Consolas, monospace'

// The page's own fonts, served with it; a font that does not load falls back to the system's.
async function loadFonts(): Promise<void> {
  if (!document.fonts) return
  await Promise.all(['700 56px Manrope', '600 22px "DM Sans"', '400 22px "DM Sans"', '400 16px "JetBrains Mono"'].map(f => document.fonts.load(f))).catch(() => undefined)
}

function rounded(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath()
  g.moveTo(x + r, y)
  g.arcTo(x + w, y, x + w, y + h, r)
  g.arcTo(x + w, y + h, x, y + h, r)
  g.arcTo(x, y + h, x, y, r)
  g.arcTo(x, y, x + w, y, r)
  g.closePath()
}

// The mod's mark: a check in a ring, in the accent.
function mark(g: CanvasRenderingContext2D, x: number, y: number, r: number, accent: string) {
  g.save()
  g.strokeStyle = accent
  g.lineWidth = 3
  g.lineCap = 'round'
  g.lineJoin = 'round'
  g.beginPath()
  g.arc(x, y, r, 0, Math.PI * 2)
  g.stroke()
  g.beginPath()
  g.moveTo(x - r * 0.42, y + r * 0.02)
  g.lineTo(x - r * 0.1, y + r * 0.34)
  g.lineTo(x + r * 0.46, y - r * 0.3)
  g.stroke()
  g.restore()
}

export function drawCard(canvas: HTMLCanvasElement, card: Card, look: { glow: string; pop: string }) {
  canvas.width = W * SCALE
  canvas.height = H * SCALE
  const g = canvas.getContext('2d')
  if (!g) return
  g.scale(SCALE, SCALE)
  const fit = (text: string, width: number, max: number) => wrapText(s => g.measureText(s).width, text, width, max)

  // The ground: the hero's dark violet, with the project's glow from the top right.
  g.fillStyle = '#16162e'
  g.fillRect(0, 0, W, H)
  const glow = g.createRadialGradient(W - 120, 40, 20, W - 120, 40, 620)
  glow.addColorStop(0, `${look.glow}cc`)
  glow.addColorStop(1, `${look.glow}00`)
  g.fillStyle = glow
  g.fillRect(0, 0, W, H)
  g.textBaseline = 'alphabetic'

  // The eyebrow: project / span.
  g.font = `400 17px ${MONO}`
  g.fillStyle = look.pop
  g.fillText(fit([card.project, card.span].filter(Boolean).join('  /  ').toUpperCase(), W - PAD * 2, 1)[0] ?? '', PAD, PAD + 14)

  // The headline, up to three lines.
  g.font = `700 52px ${DISPLAY}`
  g.fillStyle = INK
  const title = fit(card.title, W - PAD * 2 - 40, 3)
  title.forEach((l, i) => g.fillText(l, PAD, PAD + 84 + i * 62))

  // The lead, in the room the headline leaves above the tiles.
  if (card.lead) {
    g.font = `400 22px ${SANS}`
    g.fillStyle = DIM
    const room = Math.floor((H - PAD - 64 - 150 - 30 - (PAD + 84 + title.length * 62)) / 31)
    fit(card.lead, W - PAD * 2 - 120, Math.min(3, room)).forEach((l, i) => g.fillText(l, PAD, PAD + 84 + title.length * 62 + 12 + i * 31))
  }

  // The numbers: one row of up to six tiles above the footer.
  const tiles = card.tiles
  const gap = 14
  const tileH = 150
  const top = H - PAD - 64 - tileH
  const tileW = (W - PAD * 2 - gap * (tiles.length - 1)) / Math.max(1, tiles.length)
  tiles.forEach((t, i) => {
    const x = PAD + i * (tileW + gap)
    rounded(g, x, top, tileW, tileH, 18)
    g.fillStyle = 'rgba(255,255,255,.06)'
    g.fill()
    g.strokeStyle = LINE
    g.lineWidth = 1
    g.stroke()
    g.fillStyle = INK
    // The largest size the number fits at, so a long one such as "+125.8K −15.9K" stays whole.
    let size = 40
    for (; size > 18; size -= 2) {
      g.font = `700 ${size}px ${DISPLAY}`
      if (g.measureText(t.value).width <= tileW - 36) break
    }
    g.fillText(fit(t.value, tileW - 36, 1)[0] ?? '', x + 18, top + 64)
    g.fillStyle = DIM
    g.font = `400 17px ${SANS}`
    fit(t.label, tileW - 36, 2).forEach((l, j) => g.fillText(l, x + 18, top + 100 + j * 22))
  })

  // The footer: the mark and where it comes from.
  const foot = H - PAD + 6
  g.strokeStyle = LINE
  g.beginPath()
  g.moveTo(PAD, foot - 34)
  g.lineTo(W - PAD, foot - 34)
  g.stroke()
  mark(g, PAD + 11, foot - 6, 11, '#ff7a45')
  g.fillStyle = INK
  g.font = `600 19px ${SANS}`
  g.fillText(card.mark, PAD + 32, foot)
  g.fillStyle = DIM
  g.font = `400 16px ${MONO}`
  const repo = 'github.com/codenotary/agentmon-live'
  g.fillText(repo, W - PAD - g.measureText(repo).width, foot)
}

// Draws the card and saves it as a PNG named `file`; false when the browser cannot.
export async function saveCard(card: Card, look: { glow: string; pop: string }, file: string): Promise<boolean> {
  await loadFonts()
  const canvas = document.createElement('canvas')
  drawCard(canvas, card, look)
  const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/png'))
  if (!blob) return false
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = file
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return true
}
