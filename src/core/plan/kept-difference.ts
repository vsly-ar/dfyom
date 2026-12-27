/**
 * What is left of a region when another is taken from it, kept between two readings of a plan
 * (DF1512): the faces of a plan of many copies lose hundreds of cuts one after the other, and a
 * changed feed or stepdown changes none of them.
 *
 * Kept by content, but the face is not written as text at every step (its text is longer than the
 * boolean takes): each region has a number, the same for the same text, and an answer has its own.
 * A number is never given twice and no region is ever changed, so an answer is never stale; a
 * number that was forgotten only costs time.
 * Doc: docs/architecture/commands.md#kept-by-content
 *
 * Headless.
 */
import { Ok, type AppResult } from '../../shared/result'
import { boundsOverlap, chainBounds, type Bounds2, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { keepUnlessTrapped } from '../geometry/2d/traps'
import { keptByContent } from './kept-by-content'

interface Known {
  /** The same for the same text, never given twice. */
  readonly number: number
  readonly box: Bounds2 | undefined
  /** The port takes it (`checked`): it refuses a broken region however far away the other is. */
  readonly sound: boolean
}
const known = new WeakMap<Region, Known>()
let next = 0
/** The numbers of the regions that are no answer from here, by their text. */
const byText = keptByContent<number>({ entries: 4096, chars: 16 * 2 ** 20 })
/** The steps of a large plan and of its last edits. */
const kept = keptByContent<AppResult<Region>>({ entries: 4096, chars: 2 ** 20 })
const NOTHING: Region = { pieces: [] }

function knownOf(port: Region2dPort, r: Region, answer = false): Known {
  const had = known.get(r)
  if (had !== undefined) return had
  return keepUnlessTrapped(
    port,
    () => ({
      number: answer ? next++ : byText(JSON.stringify(r), () => next++),
      box: chainBounds(r.pieces.flatMap((p) => p.outer.elements)),
      sound: port.difference(NOTHING, r).isOk(),
    }),
    (k) => known.set(r, k),
  )
}

/** `port.difference`, its answers kept; two regions with boxes apart need none. */
export const keptDifference =
  (port: Region2dPort): Region2dPort['difference'] =>
  (a, b) => {
    const [ka, kb] = [knownOf(port, a), knownOf(port, b)]
    if (ka.sound && kb.sound && !(ka.box && kb.box && boundsOverlap(ka.box, kb.box))) {
      // as the port's answer: another object with the same pieces
      const same: Region = { pieces: a.pieces }
      known.set(same, ka)
      return Ok(same)
    }
    const left = kept(`${ka.number}-${kb.number}`, () => port.difference(a, b), port)
    if (left.isOk()) knownOf(port, left.unwrap(), true)
    return left
  }

/** Differences computed so far (tests count them). */
export const differencesComputed = (): number => kept.computed()
