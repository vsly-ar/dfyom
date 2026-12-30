// Where a gCode program may cut first. Pure, headless.
// Doc: docs/modes/run-operations.md#a-run-that-cut-nothing-df1644
/** A feed move, or a canned cycle (`G1`, `G01`, `G1.0`; not `G10`, `G38.2`). */
const CUTTING_WORD = /G0*(?:[123]|7[36]|8[1-9])(?:\.0*)?(?![\d.])/i
/** A rapid: from here on a line without a motion word is one too. */
const RAPID_WORD = /G0+(?:\.0*)?(?![\d.])/i
/** Axis words that are no move by themselves: `G10`, `G28`, `G30`, `G38.x`, `G92`. */
const NO_MODAL_MOVE = /G(?:10|28|30|38|92)(?!\d)/i

/**
 * DF1644: the program's first line (1-based) that may cut; undefined: none does. A move before any
 * motion word counts: it runs in the mode the last program left, and `M30` leaves `G1`.
 */
export function firstCutLine(lines: readonly string[]): number | undefined {
  let rapid = false
  const i = lines.findIndex((l) => {
    const code = l.replace(/\([^)]*\)|;.*|\s/g, '')
    if (CUTTING_WORD.test(code)) return true
    if (RAPID_WORD.test(code)) rapid = true
    return !rapid && /[XYZ]/i.test(code) && !NO_MODAL_MOVE.test(code)
  })
  return i < 0 ? undefined : i + 1
}
