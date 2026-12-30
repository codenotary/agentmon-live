// Writes the tree the plugin directory reads: only what the mod runs, the README and its pictures. `node scripts/directory-export.mjs <out dir>`; CI pushes it to the `directory` branch.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
// The fixture is what `server/view-check.mjs` checks a view against when it is given no snapshot.
export const KEEP = ['.claude-plugin', 'hooks', 'server', 'skills', 'types', 'README.md', 'LICENSE', 'NOTICE', 'tests/fixtures/snapshot.json']
const IMAGE = /\.(png|gif|jpe?g|webp)$/i
export const LINK = /(src="|href="|\]\()([^")#\s]+)(#[^")]*)?/g

export function exportTo(out) {
  const kept = new Set(execFileSync('git', ['ls-files', '-z', '--', ...KEEP], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean))
  const blob = `${JSON.parse(readFileSync(join(ROOT, '.claude-plugin/plugin.json'), 'utf8')).repository}/blob/main/`
  // A picture comes along; a link to anything else left behind points at the repository.
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8').replace(LINK, (all, lead, path, hash = '') => {
    if (/^[a-z]+:/i.test(path) || kept.has(path)) return all
    if (IMAGE.test(path)) return kept.add(path) && all
    return `${lead}${blob}${path}${hash}`
  })
  for (const file of kept) {
    mkdirSync(dirname(join(out, file)), { recursive: true })
    cpSync(join(ROOT, file), join(out, file))
  }
  writeFileSync(join(out, 'README.md'), readme)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) {
    console.error('usage: node scripts/directory-export.mjs <out dir>')
    process.exit(2)
  }
  exportTo(process.argv[2])
}
