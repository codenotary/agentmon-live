// `node review-check.mjs index [dir]`: the project's history as the Review page reads it, and where its review file goes.
// `node review-check.mjs check [dir]`: what the page will leave out of that file. For Claude, through the agentmon-review skill.
import { join } from 'node:path'

import { readIndex, readReview, repoOf, reviewsDir } from './review.mjs'

const [mode, dir = process.cwd()] = process.argv.slice(2)
if (mode !== 'index' && mode !== 'check') {
  console.error('usage: node review-check.mjs index|check [dir]')
  process.exit(2)
}
const repo = await repoOf(dir)
const index = repo && (await readIndex(repo))
if (!index) {
  console.error(`not a git project with commits, or its .git/config has settings AgentMon does not know to be harmless: ${dir}`)
  process.exit(2)
}
const file = join(reviewsDir(), `${index.repo.id}.json`)
if (mode === 'index') {
  // Short ids, as a review cites them; the routine ones stay listed, so a chapter may still name one.
  const entries = index.entries.map(e => ({ ...e, sha: e.sha.slice(0, 10) }))
  console.log(JSON.stringify({ file, ...index, entries }, null, 1))
  process.exit(0)
}
const { story, notes = [] } = readReview(reviewsDir(), index)
if (!story && notes.length === 0) {
  console.error(`no review file yet: ${file}`)
  process.exit(2)
}
for (const n of notes) console.log(`${n.at || 'file'}: ${n.kind}${n.detail ? ` ${n.detail}` : ''}`)
if (notes.length === 0) console.log(`ok: ${story.chapters.length} chapters`)
process.exit(notes.length ? 1 : 0)
