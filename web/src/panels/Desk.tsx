import { Bot, Camera, Check, CloudUpload, Code, FileText, GitPullRequest, Globe, Keyboard, MousePointerClick, Plug, SquareTerminal, X } from 'lucide-react'
import type { CSSProperties } from 'react'

import type { WebSnapshot } from '../../../types/index'
import { deskAt, type Place } from '../desk.ts'
import { agentNames, callTime, countWord, dur } from '../format.ts'
import type { Labels } from '../labels.ts'
import type { ReplayData, Result, Stop } from '../replay.ts'
import type { replayLabels } from '../replayLabels.ts'

const FILE_ROW = 60
const AGENT_TOP = 166
const AGENT_ROOM = 156
const PAPERS = 6
const SCREEN_FILES = 6
const nameOf = (path: string) => path.split('/').pop()

// Two subagents have a card as tall as before; more of them share the same room, a line each.
const agentRow = (rows: number) => (rows > 2 ? AGENT_ROOM / rows : 74)

function spotOf(place: Place, rows: number): { left: string; top: number } {
  if (place.kind === 'home') return { left: '42%', top: 120 }
  if (place.kind === 'screen') return { left: '49.5%', top: 76 }
  return { left: '34.5%', top: place.kind === 'file' ? 50 + place.row * FILE_ROW : Math.min(250, AGENT_TOP + (rows > 2 ? agentRow(rows) / 2 : 52) + place.row * agentRow(rows)) }
}

// What a browser tool does, by its name.
const ACTIONS = [[/click|hover|drag|select/, MousePointerClick], [/type|fill|press|key|form/, Keyboard], [/screenshot|snapshot|read|find/, Camera], [/evaluate|run|script/, Code]] as const
const actionIcon = (tool: string) => ACTIONS.find(([re]) => re.test(tool))?.[1] ?? Globe

const papers = (n: number) => Array.from({ length: Math.min(n, PAPERS) }, (_, i) => <i key={i} style={{ '--i': i, '--tilt': `${((i * 5) % 7) - 3}deg` } as CSSProperties} />)

// The turn as a scene. Hidden from screen readers: the headline, its detail and the evidence list say the same in words.
export function Desk({ s, data, stops, at, position, positionOf, speed, l, t, state }: {
  s: WebSnapshot; data: ReplayData; stops: Stop[]; at: number; position: number; positionOf: (value: number) => number; speed: number; l: Labels; t: ReturnType<typeof replayLabels>; state: (result: Result) => string
}) {
  const p = l.page
  const d = deskAt(data, stops, s.agents, at, position, positionOf)
  const names = agentNames(s.agents)
  const { screen, gate, git } = d
  const row = agentRow(d.agentRows)
  const spot = spotOf(d.place, d.agentRows)
  const isWeb = screen?.server?.url !== undefined
  const ActionIcon = actionIcon(screen?.server?.tool ?? '')
  return <div className="desk" aria-hidden="true" style={{ '--pace': `${Math.round(450 / speed)}ms` } as CSSProperties}>
    <div className="desk-head" style={{ top: 0 }}>{p.files}{d.fileCount > 0 && ` · ${d.fileCount}`}</div>
    {d.files.length === 0 && <div className="desk-empty">{t.noFile}{d.isShellUnseen && ' ' + t.noShell}</div>}
    {d.files.map((f, i) => <div key={f.path} className="desk-card desk-file" data-live={f.isLive} data-tone={f.edits > 0 ? 'ok' : undefined} style={{ top: 22 + i * FILE_ROW }}>
      <FileText size={18} />
      <div><b>{nameOf(f.path)}</b><span>{f.path.split('/').slice(-3, -1).join('/')}</span></div>
      <em key={f.edits}>{f.edits > 0 ? `${t.edits} ${f.edits}` : f.isRead && 'Read'}</em>
    </div>)}
    {d.agentCount > 0 && <div className="desk-head" style={{ top: AGENT_TOP - 22 }}>{p.subagents} · {d.agentCount}</div>}
    {d.agents.map((a, i) => <div key={a.id} className="desk-card desk-agent" data-live={a.since !== undefined} data-tone={a.end} data-rows={d.agentRows} style={{ top: AGENT_TOP + i * row, height: row - (d.agentRows > 2 ? 4 : 8) }}>
      <i data-new={a.isNew}>{a.end === 'ok' ? <Check size={20} /> : a.end === 'failed' ? <X size={20} /> : <Bot size={20} />}</i>
      <div><b>{names.get(a.id)?.short ?? a.id}</b><span>{a.text}</span>
        <small>{[d.agentRows < 3 && a.calls > 0 && countWord(a.calls, p), a.end && state(a.end), a.since !== undefined ? `${l.result.running ?? 'running'} ${dur(at - a.since)}` : a.isLeft && (l.result.running ?? 'running')].filter(Boolean).join(' · ')}</small></div>
    </div>)}
    <div className="desk-screen" key={screen?.result === 'failed' ? screen.call.id : 'screen'} data-tone={screen?.result}>
      {isWeb ? <div className="desk-address"><i /><i /><i /><span><Globe size={12} />{screen!.server!.url!.replace(/^https?:\/\//, '')}</span></div>
        : <div>{screen?.server ? <Plug size={15} /> : <SquareTerminal size={15} />}{screen?.server?.name ?? screen?.call.tool}</div>}
      {screen && <pre>
        <code>{screen.text.slice(0, Math.ceil(screen.text.length * screen.typed))}{screen.result === 'running' && <i />}</code>
        <b>{[state(screen.result), callTime(screen.result === 'running' ? screen.for : screen.call.ms)].filter(Boolean).join(' · ')}</b>
        {screen.files.length > 0 && <span className="desk-changed">{t.edits}: {screen.files.slice(0, SCREEN_FILES).map(nameOf).join(', ')}{screen.files.length > SCREEN_FILES && ` +${screen.files.length - SCREEN_FILES}`}</span>}
        {screen.result === 'ok' ? screen.files.length === 0 && <span>{t.noOutput}</span> : screen.result !== 'running' && screen.call.error?.split('\n').slice(0, 5).map((line, i) => <span key={i}>{line}</span>)}
      </pre>}
      {isWeb && <b key={screen!.call.id} className="desk-action"><ActionIcon size={34} /></b>}
    </div>
    {screen?.server && !isWeb && <div className="desk-socket" />}
    {d.isPlugged && !isWeb && <div key={screen!.call.id} className="desk-plug" data-tone={screen!.result} />}
    {git && <div className="desk-git">
      {papers(git.pile)}
      {git.isLeaving && <div key={git.pushes} className="desk-leaving">{papers(git.lot)}</div>}
      {git.pile === 0 && git.pushes > 0 && <CloudUpload key={`push${git.pushes}`} size={30} />}
      {git.hasPr && <strong><GitPullRequest size={13} />{t.newPr}</strong>}
      <span>{git.pile > 0 ? `git commit · ${git.pile}` : git.pushed > 0 ? `git push · ${git.pushed}` : git.pushes > 0 && 'git push'}</span>
    </div>}
    <div className="desk-box" style={{ left: '56%' }} data-tone={d.test?.result}>
      <i />
      <div><span>{l.check.test ?? 'tests'}</span><b>{d.test ? state(d.test.result) : t.noTest}{d.test?.result === 'ok' && d.test.ran !== undefined && ` · ${d.test.ran}`}</b></div>
    </div>
    <div className="desk-box" style={{ left: '78.5%' }} data-tone={gate && (gate.ok ? 'ok' : 'failed')}>
      {gate ? <div><strong>{gate.ok ? p.gatePassed : gate.isSent ? p.gateSent : p.gateOpen}</strong>{gate.score !== undefined && <span>{p.attention} {gate.score}/100</span>}</div> : <span>{t.noGate}</span>}
    </div>
    {d.back.map(a => <i key={a.id} className="desk-back" data-tone={a.end} style={{ '--y': `${AGENT_TOP + (a.row < 0 ? -14 : (a.row + 0.5) * row)}px`, '--to-x': spot.left, '--to-y': `${spot.top}px` } as CSSProperties}><Bot size={18} /></i>)}
    <div className="desk-claude" data-live={d.doing !== undefined} data-tone={d.test?.result === 'failed' ? 'failed' : undefined} style={spot}>
      {d.isGrumbling && <q>uggr</q>}
      <i><Bot size={36} /></i>
      <b>{d.doing ? d.doing.tool : d.passed > 0 ? countWord(d.passed, p) : t.idle}</b><span>{d.doing ? callTime(d.doing.for) : dur(d.idle)}</span>
    </div>
  </div>
}
