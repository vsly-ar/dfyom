/**
 * Notes on operations, features, passes and setups (DF1533): Markdown texts by id beside the
 * records of a part or a plan, never in them, so that a note changes no toolpath input, cut mark
 * or stale check. Doc: docs/modes/notes.md#what-is-stored
 */
import { z } from 'zod'
import { fail, Ok, type AppResult } from '../../shared/result'
import { NOTES_MAX } from '../library/item'

/** As stored: the Markdown source by id; absent = no notes. */
export const NotesDtoSchema = z.record(z.string().min(1), z.string().min(1).max(NOTES_MAX))
export type NotesDTO = z.output<typeof NotesDtoSchema>

/** As an argument: only the ids given change; null or an empty text removes one. */
export const NotesArg = z.record(z.string().min(1), z.string().max(NOTES_MAX).nullable())

/** `NotesArg` in `tools/list` (its size budget): what it holds is checked on the call. */
export const listedNotes = z.looseObject({}).describe('Markdown by id; null removes')

/** `notes` with `changes`; undefined = none left. Refused: an id not in `known`. */
export function changedNotes(
  notes: NotesDTO | undefined,
  changes: z.output<typeof NotesArg>,
  known: ReadonlySet<string>,
  where: string,
): AppResult<NotesDTO | undefined> {
  const unknown = Object.keys(changes).filter((id) => !known.has(id))
  if (unknown.length > 0)
    return fail('input.malformed', `no item ${unknown.join(', ')} to note`, {
      issues: unknown.map((id) => ({
        path: ['notes', id],
        rule: 'unknownItem',
        message: `${id} does not exist`,
      })),
      where,
    })
  const out = { ...notes }
  for (const [id, text] of Object.entries(changes)) {
    const kept = text?.trim() ?? ''
    if (kept === '') delete out[id]
    else out[id] = kept
  }
  return Ok(Object.keys(out).length === 0 ? undefined : out)
}

/** The notes of items that are gone, to delete: a later item may use the id again. */
export const lostNotes = (notes: NotesDTO | undefined, ids: ReadonlySet<string>): string[] =>
  Object.keys(notes ?? {}).filter((id) => !ids.has(id))

/** Deletes the notes of the items not in `ids` from a draft `record`. */
export function pruneNotes(
  record: { notes?: NotesDTO | undefined },
  ids: ReadonlySet<string>,
): void {
  const notes = record.notes
  if (notes === undefined) return
  const lost = lostNotes(notes, ids)
  if (lost.length === 0) return
  if (lost.length === Object.keys(notes).length) delete record.notes
  else for (const id of lost) delete notes[id]
}
