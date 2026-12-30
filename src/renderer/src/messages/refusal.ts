// The sentence of a refused command that no call site has words of its own for.
// Doc: docs/conventions/ui.md#errors
import { withoutOperationIds } from '../../../core/plan/labels'
import type { AppErrorData } from '../../../shared/errors/app-error'
import { ERROR_CODES } from '../../../shared/errors/codes'

/** Sentence case of a core message (the core writes them lower case: "no tool assigned"). */
export function sentence(text: string): string {
  const t = text.trim()
  if (t.length === 0) return t
  const s = t[0]!.toUpperCase() + t.slice(1)
  return /[.!?]$/.test(s) ? s : `${s}.`
}

/** A command named for agents in brackets: " (plan_operation_update)", " (plan.cutMarks.clear)". */
const AGENT_HINT = / \((?:[a-z]+_[a-z_]+|[a-z]+\.[a-zA-Z]+\.[a-zA-Z]+)[^()]*\)/g

/**
 * What an error says when its call site has no words for it: the code's `userMessage`. DF1647:
 * `plan.check` stands for some hundred different refusals (no tool, a clamp in the way, everything
 * already cut), so the check's own message says it, without operation ids and agents' commands.
 */
export function errorSentence(error: Pick<AppErrorData, 'code' | 'message' | 'issues'>): string {
  if (error.code !== 'plan.check' || error.message.trim() === '')
    return ERROR_CODES[error.code]?.userMessage ?? error.message
  const ids = error.issues.flatMap((i) => (typeof i.path[0] === 'string' ? [i.path[0]] : []))
  return sentence(withoutOperationIds(error.message, ids).replace(AGENT_HINT, ''))
}
