// The hash finish.mjs writes into the built page and the test recomputes, so a page older than its source fails the check.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

// What a build places beside `server/app.html`, and the list `server/web.mjs` serves.
export const BUILT = ['vendor.js', 'app.js', 'app.css']
// Built with them and not served: the view rules `server/view-check.mjs` runs.
export const CHECK = 'view-shape.mjs'
// The model prices of the mod, for `server/spend.mjs`.
export const PRICES = 'price.mjs'
export const PRICES_SOURCE = join(HERE, '../hooks/price.ts')

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
}

export function sourceHash() {
  // Paths with `/` on every system, sorted as such, so a page built on Windows matches the hash CI computes on Linux.
  const files = [...walk(join(HERE, 'src')), join(HERE, 'index.html'), join(HERE, 'package-lock.json'), join(HERE, 'vite.config.ts'), join(HERE, 'finish.mjs'), PRICES_SOURCE].map(f => ({ f, name: relative(HERE, f).split(sep).join('/') })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const hash = createHash('sha256')
  // Line ends as git stores them: a Windows checkout turns them into CRLF, which would change the hash there alone.
  for (const { f, name } of files) hash.update(name).update('\0').update(readFileSync(f, 'utf8').replace(/\r\n/g, '\n')).update('\0')
  return hash.digest('hex')
}

// So a test tells when these files are not the set one build made: a merge can take each from another branch.
export function builtHash() {
  const hash = createHash('sha256')
  for (const f of [...BUILT, CHECK, PRICES]) hash.update(f).update('\0').update(readFileSync(join(HERE, '../server', f))).update('\0')
  return hash.digest('hex')
}
