import { atom, read } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { checkLines, factGaps, openTaskLines, projectRoot } from './done'
import type { Turn } from './done'
import { clockTime, mask } from './format'
import { CONTROL_OR_BIDI } from './label'
import { fenced } from './lang/fenced'
import { configDir, slug } from './learning'
import { relPath } from './sizeguard'
import { cfg, INIT } from './state'

const checks = atom({ plugin: 'agentmon-live', key: 'checks' } as const, INIT.checks)
const files = atom({ plugin: 'agentmon-live', key: 'files' } as const, INIT.files)
const tasks = atom({ plugin: 'agentmon-live', key: 'tasks' } as const, INIT.tasks)

const KEEP_FILES = 50
const KEEP_TEXT = 2000
const plain = (text: string) => text.replace(CONTROL_OR_BIDI, c => (c === '\n' ? c : ' '))

// What a new session needs to go on, as Markdown to paste: recorded facts only, no model call. `answer` is unset while a turn runs.
export async function handoffText($: EngineInterface, turn: Turn, answer: string | undefined): Promise<string | undefined> {
  if (!turn.prompt) return undefined
  const h = cfg.t.handoff
  const root = projectRoot(turn)
  const [checked, touched, planned, gaps, id, now, { conf }, head] = await Promise.all([
    read($, checks), read($, files), read($, tasks), factGaps($, turn, answer ?? '', []),
    $.session.id().catch(() => undefined), $.clock.now(), configDir($),
    $.process.run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root, timeoutMs: 3000 }).catch(() => undefined),
  ])
  const transcript = `${conf}/projects/${slug(root)}/${id}.jsonl`
  const hasTranscript = id !== undefined && (await $.fs.exists(transcript).catch(() => false))
  // The gate leaves out a failure this turn did not cause; for the next session it is open all the same.
  const open = new Set([...checked.filter(c => c.result === 'failed').map(c => cfg.t.gapFailed(cfg.t.check[c.kind], c.command)), ...gaps])
  const newest = [...touched.edited].reverse()
  // One line each: a line break in a task or a file name must not start a section of its own.
  const list = (lines: string[], none = '') => (lines.length > 0 ? lines.map(l => l.replace(/\s+/g, ' ')).join('\n') : none)
  return plain([
    `# ${h.title(`${new Date(now).toLocaleDateString(cfg.lang)} ${clockTime(now)}`)}`,
    h.about,
    list([`- ${h.folder}: ${root}`, ...(head?.exitCode === 0 ? [`- ${h.branch}: ${head.stdout.trim()}`] : []), ...(hasTranscript ? [`- ${h.transcript}: ${transcript}`] : [])]),
    `## ${h.request}\n${fenced(turn.prompt.slice(0, KEEP_TEXT))}`,
    ...(answer === undefined ? [h.running] : answer ? [`## ${h.answer}\n${fenced(mask(plain(answer.slice(-8000))).slice(-KEEP_TEXT))}`] : []),
    `## ${h.files(newest.length)}\n${list([...newest.slice(0, KEEP_FILES).map(p => `- ${relPath(p, root) ?? p}`), ...(newest.length > KEEP_FILES ? [`- … +${newest.length - KEEP_FILES}`] : [])], h.noFiles)}`,
    `## ${h.checks}\n${list(checkLines(checked, touched), h.noChecks)}`,
    `## ${h.open}\n${list([...openTaskLines(planned), ...[...open].map(g => `- ${g}`)], h.noOpen)}`,
  ].join('\n\n'))
}

// `/agentmon handoff`: copies the text and shows it too, since not every terminal takes a copy.
export async function handoffCommand($: EngineInterface, turn: Turn, answer: string | undefined): Promise<string> {
  const h = cfg.t.handoff
  const text = await handoffText($, turn, answer)
  if (text === undefined) return h.nothing
  const { isCopied } = await $.ui.copy({ text }).catch(() => ({ isCopied: false }))
  return `${isCopied ? h.copied : h.notCopied}\n\n${text}`
}
