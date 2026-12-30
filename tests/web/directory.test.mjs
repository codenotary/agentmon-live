// The tree the plugin directory reads must hold all the mod runs and all its README shows.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { exportTo, LINK } from '../../scripts/directory-export.mjs'

const out = mkdtempSync(join(tmpdir(), 'agentmon-directory-'))
exportTo(out)

const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))

test('holds only what the directory should read', () => {
  assert.deepEqual(readdirSync(out).sort(), ['.claude-plugin', 'LICENSE', 'NOTICE', 'README.md', 'docs', 'hooks', 'server', 'skills', 'tests', 'types'])
  assert.deepEqual(walk(join(out, 'tests')), [join(out, 'tests', 'fixtures', 'snapshot.json')])
  for (const file of walk(join(out, 'docs'))) assert.match(file, /\.(png|gif|jpe?g|webp)$/)
})

test("every local link in the README is in the tree, and the rest point at the repository", () => {
  const readme = readFileSync(join(out, 'README.md'), 'utf8')
  const paths = [...readme.matchAll(LINK)].map(m => m[2])
  const local = paths.filter(p => !/^[a-z]+:/i.test(p))
  assert.ok(local.length > 10)
  for (const p of local) assert.ok(existsSync(join(out, p)), p)
  assert.ok(paths.includes('https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md'))
})

test('every relative import of the mod and the server is in the tree', () => {
  const ends = ['', '.ts', '.tsx', '.mjs', '.js', '.d.ts', '/index.ts', '/index.d.ts']
  // The built page's bundles import nothing from the repo.
  const sources = [...walk(join(out, 'hooks')), ...walk(join(out, 'server'))].filter(f => /\.(tsx?|mjs)$/.test(f))
  assert.ok(sources.length > 40)
  for (const file of sources) {
    for (const m of readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const to = join(dirname(file), m[1])
      assert.ok(ends.some(end => existsSync(to + end)), `${file} imports ${m[1]}`)
    }
  }
})
