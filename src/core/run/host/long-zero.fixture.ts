/**
 * A posted program whose tools touch off on surfaces with names too long for the "Z0 for tool" line
 * (docs/modes/z-reference.md#a-long-surface-name-df1552).
 */
import { expectOk } from '../../../shared/testing/result'
import { postGrblLines } from '../../post/grbl/post'
import type { Block } from '../../post/program'

/** 61 bytes: with it not a digit of the depth had room. */
export const LONG = 'Pocket for the bearing seat 6202 on the left side, 35 mm floor'

/** Each tool `levels[i]` mm below the stock top (0: on it), touching off at X `at[0]` Y `at[1]`. */
export function longZeroLines(
  levels: readonly number[],
  at: readonly [number, number],
): readonly string[] {
  const blocks = levels.flatMap((level, i): Block[] => [
    {
      kind: 'toolChange',
      number: i + 1,
      tool: { name: `Flat ${i + 1}`, diameter: 6, type: 'flatEndMill' },
      zRef: { label: level === 0 ? 'the top face' : LONG, level, at, top: level === 0 },
    },
    { kind: 'rapid', to: [at[0], at[1], 10], role: 'traverse', op: 0 },
    { kind: 'rapid', to: [at[0], at[1], 5], role: 'approach', op: 0 },
  ])
  return expectOk(
    postGrblLines(
      { name: 'P', setupName: 'S', units: 'mm', spindleControl: 'gcode', clearanceZ: 10, blocks },
      { generator: 'T' },
    ),
  )
}
