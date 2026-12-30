import type { EngineInterface } from 'claude-code'

import { mask } from './format'
import { cfg } from './state'

const QUIET_MS = 30_000
let lastAt = -QUIET_MS

// Slack's hooks, and Discord's under `/slack`, take JSON; ntfy and the like take the text as the body.
export const notifyRequest = (url: string, text: string) => (/^https:\/\/hooks\.slack\.com\/|\/slack$/.test(url) ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) } : { headers: { 'content-type': 'text/plain' }, body: text })

// Tells the person's own webhook that the session needs them. Never throws and never waits for the answer's meaning.
// `isQuietable`: one of many in a row, such as an approval, dropped when one went out a moment ago. A turn's end always goes out.
export async function notify($: EngineInterface, text: string, isQuietable = false): Promise<void> {
  if (!cfg.notifyUrl) return
  const now = await $.clock.now()
  if (isQuietable && now - lastAt < QUIET_MS) return
  if (isQuietable) lastAt = now
  await $.http.fetch(cfg.notifyUrl, { method: 'POST', ...notifyRequest(cfg.notifyUrl, mask(`AgentMon · ${text}`)) }).catch(() => undefined)
}
