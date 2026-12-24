/**
 * The checks of one setup's new toolpaths as one run over plain data (hardening DF1261, KE5): its
 * links, the material and holder checks over the linked program, and the workholding check over the
 * generated one. The task `plan.check` runs it on the toolpath lane; lane-check.ts makes the request
 * and keeps the answers for the queries. Each part is the function the synchronous path runs.
 * Doc: docs/architecture/workers.md#the-checks-of-new-toolpaths-ke5
 *
 * Pure, headless; it imports nothing that reaches the plan, the design or the task registry.
 */
import { toDataWire, type ResultWire } from '../../shared/result'
import {
  planningLinks,
  programToolpaths,
  type LinkOperation,
  type LinkSettings,
  type SetupLinks,
} from '../toolpath/links'
import type { FieldBelow, FieldClaim, MaterialCheck } from '../toolpath/material-check'
import type { Toolpath } from '../toolpath/model'
import type { TravelSeed } from '../toolpath/travel'
import type { Stepped } from '../workers/steps'
import { sweepingHolder, type HolderRequest, type HolderStockResult } from './holder-sweep'
import { checkingSetup, type MaterialRequest } from './material-run'
import type { CheckInput, CheckOperation } from './workholding/check'
import { checkingMoves, movesInSetup, type MoveCheck } from './workholding/kept-check'
import { workholdingObstacles, type Prism } from './workholding/obstacles'

/** `planLinks`' arguments; the obstacles are rebuilt of their data. */
export interface LinksRequest {
  readonly ops: readonly LinkOperation[]
  readonly settings: Omit<LinkSettings, 'obstacles'>
  readonly obstacles?: { readonly prisms: readonly Prism[]; readonly margin: number }
  readonly seed: readonly TravelSeed[]
  readonly claims: readonly FieldClaim[]
  readonly below?: FieldBelow
}

/** The move check's input, each operation's moves as its toolpath and the work zero (DF78). */
export interface MovesRequest extends Omit<CheckInput, 'operations'> {
  readonly operations: readonly (Omit<CheckOperation, 'moves'> & { readonly toolpath: Toolpath })[]
  readonly zero: readonly [number, number]
}

/** What is still to check of a setup; an absent part is kept already or has nothing to check. */
export interface SetupCheckRequest {
  /**
   * With it `material` and `holder` hold the generated toolpaths and are checked with the links
   * planned here; without it they hold the program's.
   */
  readonly links?: LinksRequest
  /** `program`: per operation, whether it is in the program (its links count). */
  readonly material?: MaterialRequest & { readonly program: readonly boolean[] }
  readonly holder?: HolderRequest
  readonly moves?: MovesRequest
}

export interface SetupCheckResult {
  readonly links?: Omit<SetupLinks, 'toolpaths'>
  /** An error is an answer too: a removal region too large to check (DF251). */
  readonly material?: ResultWire<MaterialCheck>
  readonly holder?: HolderStockResult
  readonly moves?: MoveCheck
}

/** `links` with the toolpaths they make of the generated ones, as `planLinks` gives them. */
export const withToolpaths = (
  links: Omit<SetupLinks, 'toolpaths'>,
  generated: readonly Toolpath[],
): SetupLinks => ({
  ...links,
  toolpaths: programToolpaths(
    generated,
    links.links.flatMap((l) =>
      l.edit === undefined ? [] : [{ index: l.index, from: l.from, ...l.edit }],
    ),
    links.raised,
  ),
})

export function* checkingNewToolpaths(r: SetupCheckRequest): Stepped<SetupCheckResult> {
  let links: SetupLinks | undefined
  if (r.links !== undefined) {
    const { ops, settings, obstacles, seed, claims, below } = r.links
    links = yield* planningLinks(
      ops,
      obstacles === undefined
        ? settings
        : { ...settings, obstacles: workholdingObstacles(obstacles.prisms, obstacles.margin) },
      seed,
      claims,
      below,
    )
  }
  const out: { -readonly [K in keyof SetupCheckResult]: SetupCheckResult[K] } = {}
  if (links !== undefined) {
    const { toolpaths: _, ...rest } = links
    out.links = rest
  }
  if (r.material !== undefined) {
    const { program, ...material } = r.material
    const ops = material.ops.map((o, i) =>
      program[i] === true ? { ...o, toolpath: links?.toolpaths[i] ?? o.toolpath } : o,
    )
    out.material = toDataWire(yield* checkingSetup({ ...material, ops }))
  }
  if (r.holder !== undefined) {
    // the setup's own operations are the last entries, in the links' order
    const first = r.holder.entries.length - (links?.toolpaths.length ?? 0)
    const entries = r.holder.entries.map((e, i) =>
      e.check ? { ...e, toolpath: links?.toolpaths[i - first] ?? e.toolpath } : e,
    )
    out.holder = yield* sweepingHolder({ ...r.holder, entries })
  }
  if (r.moves !== undefined) {
    const { zero, operations, ...input } = r.moves
    out.moves = yield* checkingMoves({
      ...input,
      operations: operations.map(({ toolpath, ...o }) => ({
        ...o,
        moves: movesInSetup(toolpath, zero),
      })),
    })
  }
  return out
}
