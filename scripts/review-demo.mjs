import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { makeGithub, readIndex, readReview } from '../server/review.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const server = join(root, 'server')
const out = process.argv[2] ?? join(root, 'docs', 'review')

// The first 16 hex digits of the public URL's SHA-256 keep the story and links the same across checkouts.
const repo = { id: '6b014878de37d138', name: 'agentmon-live', url: 'https://github.com/codenotary/agentmon-live' }
const index = await readIndex({ ...repo, root })
if (!index?.entries.length) throw new Error('No git history for the Review demo')
index.repo = repo
// Only publish the story kept with this script. A local review can contain private session details.
const { story, notes } = readReview(join(root, 'scripts', 'review-demo'), index)
if (!story?.chapters.length || notes.length) throw new Error('Check the demo story against a full checkout of main')
// Branch names and the titles of PRs that never merged stay out of the demo.
const prs = (await makeGithub()(index, root))?.map(({ branch, title, ...pr }) => pr)

// Keep slash commands in commit titles, but leave out local paths, handles and session IDs.
const privateText = /Merge pull request .* from |@|\\|(?:^|[\s"'(])\/(?!(?:model|clear|agentmon)\b(?!\/))|[a-z]:\/|[0-9a-f]{8}-[0-9a-f-]{27}/i
for (const entry of index.entries) {
  if (privateText.test(entry.title)) entry.title = entry.sha.slice(0, 7)
}
const detail = JSON.stringify({ ...index, work: [], prs, story })
if (/Users|[a-z]:[\\\/](?!\/)|\\\\|@/i.test(detail) || detail.includes(root.replaceAll('\\', '/'))) {
  throw new Error('Check the demo data for private details')
}

mkdirSync(join(out, 'review'), { recursive: true })
const html = readFileSync(join(server, 'app.html'), 'utf8')
writeFileSync(join(out, 'index.html'), html.replace('<head>', '<head>\n<link rel="icon" href="./favicon.ico">').replace('<html ', '<html data-review-demo '))
for (const asset of ['app.js', 'vendor.js', 'app.css', 'fonts', 'favicon.ico', 'third-party-licenses.txt']) {
  cpSync(join(server, asset), join(out, asset), { recursive: true })
}
writeFileSync(join(out, 'reviews'), JSON.stringify({ repos: [{ id: repo.id, name: repo.name, sessions: [] }] }))
writeFileSync(join(out, 'review', repo.id), detail)
