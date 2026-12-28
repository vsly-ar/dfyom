// DF1604: how to turn the stock from one setup to the next, as someone at the front of the machine
// does it. The words of core's `setupTurn`, which the program's header is written from too.
// Doc: docs/modes/alignment.md#how-to-turn-the-stock-df1604
import type { SetupTurn } from '../../../core/plan/setup-header'

const OVER = {
  back: 'Turn it over: front edge to the back',
  front: 'Turn it over: back edge to the front',
  right: 'Turn it over: left edge to the right',
  left: 'Turn it over: right edge to the left',
} as const
const TIP = {
  front: 'Tip it back: front side up',
  back: 'Tip it forward: back side up',
  right: 'Tip it left: right side up',
  left: 'Tip it right: left side up',
} as const
const ROUND = {
  90: 'a quarter turn counter-clockwise',
  180: 'half a turn',
  270: 'a quarter turn clockwise',
} as const

/** The turn in words: "Turn it over: front edge to the back". */
function words(t: SetupTurn): string {
  const over =
    t.up === undefined ? undefined : t.up === 'bottom' ? OVER[t.over ?? 'back'] : TIP[t.up]
  const round = t.turn === undefined ? undefined : ROUND[t.turn]
  if (over === undefined) return round === undefined ? 'Stays as it lies' : `Give it ${round}`
  return round === undefined ? over : `${over}, then ${round}`
}

export const setupTurnMessages = {
  /** The row's label in Plan and in the setup change. */
  label: 'Turn the stock',
  hint: (from: number) =>
    `From how it lies in setup ${from}, seen as you stand at the front of the machine; clockwise as seen from above. The program’s header names the same turn from setup 1.`,
  words,
  /** The same inside a sentence: "turn it over: …". */
  inside: (t: SetupTurn): string => words(t).replace(/^./, (c) => c.toLowerCase()),
  front: 'front',
  picture: (words: string) => `Picture: ${words}`,
}
