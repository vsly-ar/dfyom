/**
 * The move check of a setup's program and its clamp terms, kept by content (hardening DF1258): it
 * walks every move against every item, and most edits (a name, a setup's note, an undo) change
 * neither. The key is the whole `CheckInput`, each operation's moves by their identity: a list of
 * moves is never changed in place, and a regenerated toolpath is a new one.
 *
 * For the plan's findings only (`moveFindings`); the search for a free placement (arrange.ts) asks
 * about many placements once each and calls `checkWorkholding` itself.
 * Doc: docs/architecture/commands.md#kept-by-content
 */
import type { Move, Toolpath } from '../../toolpath/model'
import { turnToolpath } from '../../toolpath/wcs'
import { keptAnswers, keptByContent } from '../kept-by-content'
import { finish, type Stepped } from '../../workers/steps'
import { checkingWorkholding, type CheckInput, type WorkholdingCheck } from './check'
import { findingClampTerms, type ClampTerm } from './stickout'

export interface MoveCheck {
  readonly check: WorkholdingCheck
  /** H3's clamp term per operation (`clampTerms`). */
  readonly terms: ReadonlyMap<string, ClampTerm>
}

const ids = new WeakMap<readonly Move[], number>()
let lastId = 0
const idOf = (moves: readonly Move[]): number => {
  let id = ids.get(moves)
  if (id === undefined) ids.set(moves, (id = ++lastId))
  return id
}

const kept = keptByContent<MoveCheck>({ entries: 32, chars: 4 * 2 ** 20 })

/** How many programs were checked move by move so far (tests count them). */
export const moveChecks = (): number => kept.computed()

/** What a check is kept under: its whole input, each operation's moves by their identity. */
export function moveCheckKey(input: CheckInput): string {
  const operations = input.operations.map((o) => ({ ...o, moves: idOf(o.moves) }))
  return JSON.stringify({ ...input, operations })
}

export const keptMoveCheck = (input: CheckInput): MoveCheck =>
  kept(moveCheckKey(input), () => finish(checkingMoves(input)))

/** Both checks in pieces (`Stepped`), for the toolpath lane. */
export function* checkingMoves(input: CheckInput): Stepped<MoveCheck> {
  return {
    check: yield* checkingWorkholding(input),
    terms: yield* findingClampTerms(input),
  }
}

/** Whether the check of `key` (`moveCheckKey`) is kept, and a lane's result for it. */
export const isMoveCheckKept = (key: string): boolean => kept.get(key) !== undefined
export const keepMoveCheck = (key: string, check: MoveCheck): void => kept.set(key, check)

interface SetupMoves {
  readonly x: number
  readonly y: number
  readonly moves: readonly Move[]
}
const setupMoves = new WeakMap<Toolpath, SetupMoves>()

/**
 * A toolpath's moves in the setup frame of the items, the work `zero` added back (DF78). The same
 * list while neither changes (the last zero per toolpath is kept).
 */
export function movesInSetup(tp: Toolpath, [x, y]: readonly [number, number]): readonly Move[] {
  const last = keptAnswers.on ? setupMoves.get(tp) : undefined
  if (last !== undefined && last.x === x && last.y === y) return last.moves
  const back =
    x === 0 && y === 0 ? tp : turnToolpath(tp, { rotation: 0, size: [0, 0], zero: [-x, -y] })
  const moves = back.passes.flatMap((p) => p.moves)
  if (keptAnswers.on) setupMoves.set(tp, { x, y, moves })
  return moves
}
