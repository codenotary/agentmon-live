import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const json = path => JSON.parse(readFileSync(join(ROOT, path), 'utf8'))

test('the VS Code extension names files that exist, carries the plugin version and has its text in all six languages', () => {
  const ext = json('vscode/package.json')
  assert.equal(ext.version, json('.claude-plugin/plugin.json').version)
  assert.ok(existsSync(join(ROOT, 'vscode', ext.main)), ext.main)
  const source = readFileSync(join(ROOT, 'vscode', ext.main), 'utf8')
  for (const { command } of ext.contributes.commands) assert.ok(source.includes(`'${command}'`), command)
  const files = readdirSync(join(ROOT, 'vscode')).filter(f => f.startsWith('package.nls')).sort()
  assert.deepEqual(files, ['package.nls.de.json', 'package.nls.es.json', 'package.nls.fr.json', 'package.nls.ja.json', 'package.nls.json', 'package.nls.zh-cn.json'])
  const keys = [...JSON.stringify(ext).matchAll(/%([\w.]+)%/g)].map(m => m[1]).sort()
  for (const f of files) assert.deepEqual(Object.keys(json(`vscode/${f}`)).sort(), keys, f)
})

test('the command starts a server and frames its page, and a second run sets the frame again on the same tab', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmon-vscode-'))
  mkdirSync(join(dir, 'node_modules/vscode'), { recursive: true })
  writeFileSync(join(dir, 'node_modules/vscode/index.js'), `const made = []
module.exports = { made, ViewColumn: {}, commands: { registerCommand() {} }, window: { createWebviewPanel: (...a) => made.push({ options: a[3], webview: {}, reveals: 0, onDidDispose() {}, reveal() { this.reveals += 1 } }) && made.at(-1) } }`)
  const script = `const ext = require(${JSON.stringify(join(ROOT, 'vscode/extension.js'))})
ext.open('27495').then(() => { const first = require('vscode').made[0].webview.html; return ext.open('27495').then(() => first) }).then(async first => {
  const [tab, ...more] = require('vscode').made
  const src = tab.webview.html.match(/<iframe src="([^"]+)"/)[1]
  console.log(JSON.stringify({ src, more: more.length, reveals: tab.reveals, isNew: first !== tab.webview.html, options: tab.options, status: (await fetch(src)).status }))
})`
  const none = join(dir, 'none')
  const token = join(dir, 'web.token')
  writeFileSync(token, 'c'.repeat(64))
  const r = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, NODE_PATH: join(dir, 'node_modules'), AGENTMON_WEB_TOKEN_FILE: token, AGENTMON_KIRO_FILE: none, KIROCREW_HOME: none, CODEX_HOME: none, AGENTMON_WEB_IDLE_MS: '3000', AGENTMON_WEB_SWEEP_MS: '100' }, encoding: 'utf8', timeout: 20000 })
  assert.equal(r.status, 0, r.stderr)
  const seen = JSON.parse(r.stdout)
  assert.match(seen.src, /^http:\/\/localhost:27495\/(\?c=[0-9a-f]{32})?$/)
  assert.deepEqual(seen.options.portMapping, [{ webviewPort: 27495, extensionHostPort: 27495 }])
  assert.deepEqual([seen.status, seen.more, seen.reveals, seen.isNew], [200, 0, 1, true])
})
