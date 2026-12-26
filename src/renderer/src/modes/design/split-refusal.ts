// A refused split (core split/refusals.ts) in the window's words: its title and sentence, by rule.
// Doc: docs/modes/split-parts.md#what-cannot-be-split-yet
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { designMessages } from '../../messages/design'

interface Words {
  readonly title: string
  readonly description: string
  readonly editDescription?: string
}

/** `ErrorMessage`'s title and message for a split refused; undefined: another error. */
export function refusalWords(
  error: AppErrorData,
): { readonly title: string; readonly message: string } | undefined {
  const { piecesMove, ...parts } = designMessages.split.refused
  const all: Partial<Record<string, Words>> = parts
  for (const { rule, params } of error.issues) {
    if (rule === 'piecesMove') {
      const names = (v: unknown) => (Array.isArray(v) ? v.join(', ') : '')
      const message = piecesMove.description(names(params?.['plans']), names(params?.['pieces']))
      return { title: piecesMove.title, message }
    }
    const words = all[rule]
    if (words === undefined) continue
    // an edit of a part that is split already: the way out is another one
    const text = params?.['split'] === true ? words.editDescription : undefined
    return { title: words.title, message: text ?? words.description }
  }
  return undefined
}
