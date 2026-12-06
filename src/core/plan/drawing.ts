/**
 * The operation drawing's dimension positions (Plan workbench PW9): merging a
 * `plan.operation.update { drawing }` edit into a plan operation's stored map. Layout only, so it
 * is no plan input (pending.ts ignores it) and no toolpath reads it.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw9
 */
import type { Issue } from '../../shared/errors/app-error'
import { Err, Ok, type Result } from '../../shared/result'
import {
  DRAWING_ENTRIES_MAX,
  DRAWING_OFFSET_MAX_MM,
  DrawingKeySchema,
  type DrawingOffsetsDTO,
} from './plan.dto'

/** Rounded to 1 µm: a drag never stores more digits than a millimetre drawing needs. */
const round = (v: number): number => Math.round(v * 1000) / 1000

/**
 * `current` with `edits` applied (an offset sets, `null` removes); undefined when nothing is left
 * (an empty map is not stored). Err: the issues (a key not `<pass id>.<dimension key>`, an offset not finite or past
 * ±10 m, too many entries), with paths under `drawing`.
 */
export function mergeDrawing(
  current: DrawingOffsetsDTO | undefined,
  edits: Readonly<Record<string, readonly [number, number] | null>>,
): Result<DrawingOffsetsDTO | undefined, Issue[]> {
  const issues: Issue[] = []
  const next: Record<string, [number, number]> = { ...current }
  for (const [key, value] of Object.entries(edits)) {
    if (!DrawingKeySchema.safeParse(key).success) {
      issues.push({
        path: ['drawing', key],
        rule: 'drawingKey',
        message: '<pass id>.<dimension key>, as the drawing names it',
      })
      continue
    }
    if (value === null) {
      delete next[key]
      continue
    }
    const bad = value.findIndex((v) => !Number.isFinite(v) || Math.abs(v) > DRAWING_OFFSET_MAX_MM)
    if (bad >= 0) {
      issues.push({
        path: ['drawing', key, bad],
        rule: 'offsetRange',
        message: `must be a finite offset within ±${DRAWING_OFFSET_MAX_MM} mm`,
        params: { max: DRAWING_OFFSET_MAX_MM },
      })
      continue
    }
    next[key] = [round(value[0]), round(value[1])]
  }
  if (Object.keys(next).length > DRAWING_ENTRIES_MAX)
    issues.push({
      path: ['drawing'],
      rule: 'tooMany',
      message: `at most ${DRAWING_ENTRIES_MAX} dimension positions per operation`,
      params: { max: DRAWING_ENTRIES_MAX },
    })
  if (issues.length > 0) return Err(issues)
  return Ok(Object.keys(next).length === 0 ? undefined : next)
}
