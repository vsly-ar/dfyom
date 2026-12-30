// Hardening DF1665: what the windows that start a run say beside Start: always exactly one of busy,
// a question, a refusal, ready, starting. What is none of the others is busy, so a Start that is off
// without a status can't be expressed. Pure.
// Doc: docs/modes/run.md#the-status-beside-start-df1665
import type { ReasonTone } from './machine-state'

/** The sections of the windows that ask something; each has its few words (`preflight.asks`). */
export type StartAsk =
  | 'resume'
  | 'line'
  | 'changed'
  | 'align'
  | 'zero'
  | 'z'
  | 'lift'
  | 'piece'
  | 'uncut'
  | 'marked'
  | 'overcut'
  | 'laser'

export interface StartQuestion {
  readonly ask: StartAsk
  /** What waits, as a sentence: Start's description. */
  readonly text: string
}

/** The reason in a few words; its sentence and the way out are in the window. */
export interface StartRefusal {
  readonly label: string
  readonly tone: ReasonTone
}

export type StartStatus =
  | { readonly kind: 'busy'; readonly what: string }
  | { readonly kind: 'question'; readonly question: StartQuestion }
  | { readonly kind: 'refusal'; readonly refusal: StartRefusal }
  | { readonly kind: 'ready' }
  | { readonly kind: 'starting' }

/** The first question that is open: `[ask, gate]` in the window's order. */
export function firstQuestion(
  gates: readonly (readonly [StartAsk, string | null])[],
): StartQuestion | null {
  for (const [ask, text] of gates) if (text !== null) return { ask, text }
  return null
}

export function startStatus(s: {
  readonly starting: boolean
  readonly refusal: StartRefusal | null
  readonly question: StartQuestion | null
  /** The check of exactly what would start has passed. */
  readonly passed: boolean
  /** What the check looks at. */
  readonly checking: string
}): StartStatus {
  if (s.starting) return { kind: 'starting' }
  if (s.refusal !== null) return { kind: 'refusal', refusal: s.refusal }
  if (s.question !== null) return { kind: 'question', question: s.question }
  if (s.passed) return { kind: 'ready' }
  return { kind: 'busy', what: s.checking }
}
