import type { BaseDrift } from './git'
import { overlap } from './git'
import { PROMPT_CHURN_EDITS } from './bench'
import { shortPath } from './format'
import type { Strings } from './i18n'

// How far the turn made a choice the person should own, as the reviewing model saw it.
export type Person = 'none' | 'low' | 'some' | 'high'
export type Attention = { score: number; why: string[] }

// At or above this a turn needs the person.
export const ATTENTION_AT = 60
const WIDE_FILES = 10
const STREAK = 3
const PERSON = { none: 0, low: 0.1, some: 0.35, high: 0.6 }

// `gaps` are the gate's open lines, in the session's language; `isUnchecked` when no check passed after the last code edit.
export type AttentionFacts = { gaps: readonly string[]; isReviewDue: boolean; isUnchecked: boolean; shell: number; delegated: number; hasGreenRun: boolean; edits: ReadonlyMap<string, number>; edited: readonly string[]; streak: number; base?: BaseDrift; person?: Person; isCodeEdited: boolean }

// The share of the turn the mod could not vouch for, 0 to 100: each fact that fired takes its weight off what is left, so they add up and none reaches 100 alone.
// shortcut: the weights are first guesses, tune them from the bench data once turns with scores exist.
export function attentionOf(t: Strings, f: AttentionFacts): Attention {
  const churn = [...f.edits].sort((a, b) => b[1] - a[1])[0]
  const both = f.base && f.base.behind > 0 ? overlap(f.base.files, f.edited) : []
  const fired: [number, string][] = [
    ...f.gaps.map((gap, i): [number, string] => [i === 0 ? 0.5 : 0.2, gap]),
    [f.isReviewDue ? 0.5 : 0, t.att.review],
    // A gap already says what was not verified.
    [f.isUnchecked && f.gaps.length === 0 ? 0.4 : 0, t.att.unchecked],
    [f.person ? PERSON[f.person] : 0, f.person && f.person !== 'none' ? t.att.person[f.person] : ''],
    [f.shell > 0 ? 0.3 : 0, t.att.shell(f.shell)],
    [both.length > 0 && f.base ? 0.3 : 0, f.base ? t.ins.baseOverlap(f.base.base, f.base.behind, both.map(shortPath).join(', ')) : ''],
    [f.delegated > 0 && !f.hasGreenRun ? 0.25 : 0, t.att.delegated],
    [churn && churn[1] >= PROMPT_CHURN_EDITS ? 0.2 : 0, churn ? t.ins.churn(shortPath(churn[0]), churn[1]) : ''],
    [f.edited.length > WIDE_FILES ? 0.2 : 0, t.att.wide(f.edited.length)],
    [f.streak >= STREAK ? 0.15 : 0, t.errorsInRow(f.streak)],
    [f.person === undefined && f.isCodeEdited ? 0.1 : 0, t.att.unjudged],
  ]
  const hit = fired.filter(([w]) => w > 0).sort((a, b) => b[0] - a[0])
  return { score: Math.round(100 * (1 - hit.reduce((left, [w]) => left * (1 - w), 1))), why: hit.slice(0, 3).map(([, text]) => text) }
}
