import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { MAX_SNAPSHOT } from './spool.mjs'

// shortcut: a few sessions and no way to dismiss one for good, keep more and add a delete from the page if people use this as an archive.
export const KEEP_ENDED = 5
const NAME = /^([\w-]{1,80})\.json$/

// `[id, { json, at }]` of the sessions that ended, oldest first; `at` is when each last reported. A file that cannot be read is left out.
export function readEnded(dir) {
  let names = []
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const found = []
  for (const name of names) {
    const id = NAME.exec(name)?.[1]
    if (!id) continue
    try {
      const stat = statSync(join(dir, name))
      if (!stat.isFile() || stat.size > MAX_SNAPSHOT) continue
      const value = JSON.parse(readFileSync(join(dir, name), 'utf8'))
      if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
      found.push([id, { json: JSON.stringify(value), at: stat.mtimeMs }])
    } catch {}
  }
  return found.sort((a, b) => a[1].at - b[1].at)
}

// Keeps a session's last snapshot for the account alone and drops all but the newest few. Returns what is kept, as `readEnded` does.
export function saveEnded(dir, id, json, at) {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    const path = join(dir, `${id}.json`)
    writeFileSync(path, json, { mode: 0o600 })
    utimesSync(path, at / 1000, at / 1000)
    const kept = readEnded(dir)
    for (const [old] of kept.splice(0, Math.max(0, kept.length - KEEP_ENDED))) rmSync(join(dir, `${old}.json`), { force: true })
    return kept
  } catch {
    return readEnded(dir)
  }
}
