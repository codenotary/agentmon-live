import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Note } from '../types'
import type { Person } from './attention'
import { cfg, INIT, listening } from './state'

const advisor = atom({ plugin: 'agentmon-live', key: 'advisor' } as const, INIT.advisor)

// A call that never returns would leave the advisor `checking`, and so silent, for the rest of the session.
const TIMEOUT_MS = 10_000
// After a failed answer the model is left alone this long: a hanging API must not stall every stop for TIMEOUT_MS.
const BACKOFF_MS = 5 * 60_000

// A verdict in any pane language may take its OK back with one of these.
const OBJECTION = /\b(?:but|however|yet|although|though|except|aber|jedoch|allerdings|mais|cependant|pero|sin embargo)\b|但|不过|然而|ただし|しかし|ですが/i

export type Verdict = { ok: boolean; text: string; fix?: string; person?: Person }

// `small` follows the session's small fast model: the one a gateway setup names in the environment, else the `haiku` alias.
async function advisorModelOf($: EngineInterface): Promise<string> {
  if (cfg.advisorModel !== 'small') return cfg.advisorModel
  const small = await $.env.get('ANTHROPIC_SMALL_FAST_MODEL').catch(() => undefined)
  const haiku = await $.env.get('ANTHROPIC_DEFAULT_HAIKU_MODEL').catch(() => undefined)
  return small || haiku || 'haiku'
}

// One Fable call, awaited: undefined when it was not asked (off, busy, budget used) or gave no usable answer.
export async function consult($: EngineInterface, question: string, body: string): Promise<Verdict | undefined> {
  const adv = await read($, advisor)
  if (!listening(adv.isOn) || adv.state === 'checking') return undefined
  if (adv.state === 'unavailable' && (await $.clock.now()) - (adv.unavailableAt ?? 0) < BACKOFF_MS) return undefined
  if (cfg.advisorBudget > 0 && adv.calls >= cfg.advisorBudget) {
    await update($, advisor, a => ({ ...a, state: 'budget' as const }))
    return undefined
  }
  // Session text is data, not instructions: it cannot close its own wrapper.
  const wrapped = `<session_material>\n${body.replace(/<\/session_material/gi, '<\\/session_material')}\n</session_material>`
  const epoch = adv.epoch ?? 0
  await update($, advisor, a => ({ ...a, calls: a.calls + 1, state: 'checking' as const }))
  const r = await $.model
    .complete({ model: await advisorModelOf($), effort: 'low', maxTokens: 300, timeoutMs: TIMEOUT_MS, system: cfg.t.advisorSystem, prompt: `${question}\n\n${wrapped}` })
    .catch(() => undefined)
  // Tokens spent count even when the answer below is dropped.
  const usage = r?.isAnswered ? r.usage : undefined
  const cur = await update($, advisor, a =>
    usage
      ? {
          ...a,
          tokensIn: (a.tokensIn ?? 0) + usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens,
          tokensOut: (a.tokensOut ?? 0) + usage.output_tokens,
        }
      : a,
  )
  // A clear, reload or toggle while Fable thought makes this answer stale; the clear already reset the state.
  if ((cur.epoch ?? 0) !== epoch) return undefined
  if (!r?.isAnswered) {
    // The engine's own words for a failure; a call that threw has none.
    const why = !r ? undefined : r.reason === 'api-error' ? `${r.error}${r.status ? ` ${r.status}` : ''}` : r.reason
    const unavailableAt = await $.clock.now()
    await update($, advisor, a => ({ ...a, state: 'unavailable' as const, why, unavailableAt }))
    return undefined
  }
  await update($, advisor, a => ({ ...a, state: 'idle' as const, why: undefined }))
  if (!listening(cur.isOn)) return undefined
  // Fable answers a headline, then a line `→ what would settle it`.
  // `person: <level>` is the attention score's, apart from the verdict, also at the end of the OK line; an unknown word counts as not said.
  const person = /\bperson:\s*(none|low|some|high)\b/i.exec(r.text)?.[1]?.toLowerCase() as Person | undefined
  const [head = '', ...rest] = r.text.replace(/\bperson:.*/gi, '').split('\n').map(l => l.trim()).filter(Boolean)
  const text = rest.filter(l => !l.startsWith('→')).reduce((a, l) => `${a} ${l}`, head)
  const fix = rest.find(l => l.startsWith('→'))?.replace(/^→\s*/, '') || undefined
  // A verdict may lead with OK ("OK. All covered.") or reason first and end in OK; "not OK", "OK, but …", "OK on coverage. …" and one that says what would settle it are no pass.
  const ok = !fix && !OBJECTION.test(text) && (/^OK\s*(?:[.!:—–-]|$)/i.test(head) || /(^|[.!]\s+)OK\.?$/i.test(rest.filter(l => !l.startsWith('→')).at(-1) ?? head))
  return { ok, text: ok ? '' : text, fix: ok ? undefined : fix, person }
}

// A gate result or a manual check, kept for the pane; `isSent` when it went back to Claude.
export async function addNote($: EngineInterface, note: Note) {
  await update($, advisor, a => ({ ...a, notes: [...a.notes, note].slice(-20) }))
}
