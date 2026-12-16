import { Bot, FileText, SquareTerminal } from 'lucide-react'
import type { CSSProperties } from 'react'

import type { WebSnapshot } from '../../../types/index'
import { deskAt, type Place } from '../desk.ts'
import { agentNames, callTime, countWord, dur } from '../format.ts'
import type { Labels } from '../labels.ts'
import type { ReplayData, Result, Stop } from '../replay.ts'
import type { replayLabels } from '../replayLabels.ts'

const FILE_ROW = 60
const AGENT_TOP = 166
const AGENT_ROW = 74
const SCREEN_FILES = 6
const nameOf = (path: string) => path.split('/').pop()

function spotOf(place: Place): CSSProperties {
  if (place.kind === 'home') return { left: '42%', top: 120 }
  if (place.kind === 'screen') return { left: '49.5%', top: 76 }
  return { left: '34.5%', top: place.kind === 'file' ? 50 + place.row * FILE_ROW : AGENT_TOP + 52 + place.row * AGENT_ROW }
}

// The turn as a scene. Hidden from screen readers: the headline, its detail and the evidence list say the same in words.
export function Desk({ s, data, stops, at, position, speed, l, t, state }: {
  s: WebSnapshot; data: ReplayData; stops: Stop[]; at: number; position: number; speed: number; l: Labels; t: ReturnType<typeof replayLabels>; state: (result: Result) => string
}) {
  const p = l.page
  const d = deskAt(data, stops, s.agents, at, position)
  const names = agentNames(s.agents)
  const { screen, gate } = d
  return <div className="desk" aria-hidden="true" style={{ '--pace': `${Math.round(450 / speed)}ms` } as CSSProperties}>
    <div className="desk-head" style={{ top: 0 }}>{p.files}{d.fileCount > 0 && ` · ${d.fileCount}`}</div>
    {d.files.length === 0 && <div className="desk-empty">{t.noFile}{d.isShellUnseen && ' ' + t.noShell}</div>}
    {d.files.map((f, i) => <div key={f.path} className="desk-card desk-file" data-live={f.isLive} data-tone={f.edits > 0 ? 'ok' : undefined} style={{ top: 22 + i * FILE_ROW }}>
      <FileText size={18} />
      <div><b>{nameOf(f.path)}</b><span>{f.path.split('/').slice(-3, -1).join('/')}</span></div>
      <em key={f.edits}>{f.edits > 0 ? `${t.edits} ${f.edits}` : f.isRead && 'Read'}</em>
    </div>)}
    {d.hasAgents && <div className="desk-head" style={{ top: AGENT_TOP - 22 }}>{p.subagents}{d.agentCount > 0 && ` · ${d.agentCount}`}</div>}
    {d.agents.map((a, i) => <div key={a.id} className="desk-card desk-agent" data-live={a.since !== undefined} style={{ top: AGENT_TOP + i * AGENT_ROW }}>
      <i data-new={a.isNew}><Bot size={20} /></i>
      <div><b>{names.get(a.id)?.short ?? a.id}</b><span>{a.text}</span>
        <small>{a.calls > 0 && countWord(a.calls, p)}{a.since !== undefined && ` · ${l.result.running ?? 'running'} ${dur(at - a.since)}`}</small></div>
    </div>)}
    <div className="desk-screen" key={screen?.result === 'failed' ? screen.call.id : 'screen'} data-tone={screen?.result}>
      <div><SquareTerminal size={15} />{screen?.call.tool}</div>
      {screen && <pre>
        <code>{screen.call.what.slice(0, Math.ceil(screen.call.what.length * screen.typed))}{screen.result === 'running' && <i />}</code>
        <b>{[state(screen.result), callTime(screen.result === 'running' ? screen.for : screen.call.ms)].filter(Boolean).join(' · ')}</b>
        {screen.files.length > 0 && <span className="desk-changed">{t.edits}: {screen.files.slice(0, SCREEN_FILES).map(nameOf).join(', ')}{screen.files.length > SCREEN_FILES && ` +${screen.files.length - SCREEN_FILES}`}</span>}
        {screen.result === 'ok' ? screen.files.length === 0 && <span>{t.noOutput}</span> : screen.result !== 'running' && screen.call.error?.split('\n').slice(0, 5).map((line, i) => <span key={i}>{line}</span>)}
      </pre>}
    </div>
    <div className="desk-box" style={{ left: '56%' }} data-tone={d.test?.result}>
      <i />
      <div><span>{l.check.test ?? 'tests'}</span><b>{d.test ? state(d.test.result) : t.noTest}{d.test?.result === 'ok' && d.test.ran !== undefined && ` · ${d.test.ran}`}</b></div>
    </div>
    <div className="desk-box" style={{ left: '78.5%' }} data-tone={gate && (gate.ok ? 'ok' : 'failed')}>
      {gate ? <div><strong>{gate.ok ? p.gatePassed : gate.isSent ? p.gateSent : p.gateOpen}</strong>{gate.score !== undefined && <span>{p.attention} {gate.score}/100</span>}</div> : <span>{t.noGate}</span>}
    </div>
    <div className="desk-claude" data-live={d.doing !== undefined} data-tone={d.test?.result === 'failed' ? 'failed' : undefined} style={spotOf(d.place)}>
      {d.isGrumbling && <q>uggr</q>}
      <i><Bot size={36} /></i>
      <b>{d.doing ? d.doing.tool : d.passed > 0 ? countWord(d.passed, p) : t.idle}</b><span>{d.doing ? callTime(d.doing.for) : dur(d.idle)}</span>
    </div>
  </div>
}
