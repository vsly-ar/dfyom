/**
 * A Clones source moves to another face as one (hardening DF685): after a command that set `on`,
 * a Clones whose source now stands on two faces, one of them its own `on`, has the items still on
 * that old face moved to the new one by their own update commands, on the same draft (one undo
 * step). Any other split is left to the follow, which refuses it (`clonesSourceFace`).
 * Doc: docs/modes/features.md#editing-the-source
 */
import type { Draft } from 'immer'
import { Err, Ok, type AppResult } from '../../../shared/result'
import type { CommandContext } from '../../commands/context'
import type { AnyCommand } from '../../commands/define'
import type { ProjectDoc } from '../../project/document'
import { ownerOf } from '../feature'
import { loadPart } from '../load'
import type { Clones } from './clones'
import { sourceOperations } from './clones'

/** A document command by name (the registry's), for the items' own update commands. */
export type CommandLookup = (name: string) => AnyCommand | undefined

const WHERE = 'design.clonesCarry'

const surfaceOwner = (on: string): string =>
  on.slice(0, on.indexOf('.') < 0 ? on.length : on.indexOf('.'))

/** One item to move: its update command and args. */
interface Move {
  readonly name: string
  readonly args: Readonly<Record<string, unknown>>
}

/** The moves that bring the source of `c` onto one face again, or none. */
function movesOf(
  c: Clones,
  partId: string,
  ops: Parameters<typeof sourceOperations>[1],
  kindOf: (featureId: string) => string | undefined,
): Move[] {
  const src = sourceOperations(c.source, ops)
  const ids = new Set(src.map((o) => o.id))
  const standing = src.filter((o) => !ids.has(surfaceOwner(o.on)))
  const faces = new Set(standing.map((o) => o.on))
  if (faces.size !== 2 || !faces.has(c.on)) return []
  const to = [...faces].find((f) => f !== c.on)!
  const moves: Move[] = []
  const seen = new Set<string>()
  for (const o of standing) {
    if (o.on !== c.on) continue
    const owner = ownerOf(o)
    const kind = owner === undefined ? o.kind : kindOf(owner)
    // a member Clones' instances follow its own source
    if (kind === undefined || kind === 'clones') continue
    const key = owner ?? o.id
    if (seen.has(key)) continue
    seen.add(key)
    moves.push(
      owner === undefined
        ? { name: `design.${kind}.update`, args: { partId, operationId: o.id, on: to } }
        : { name: `design.${kind}.update`, args: { partId, featureId: owner, on: to } },
    )
  }
  return moves
}

/**
 * Moves the rest of every split Clones source after `command` (only one that set `on`, never a
 * `design.clones.*` one, whose own checks refuse a source on two faces).
 */
export function carrySources(
  draft: Draft<ProjectDoc>,
  command: { readonly name: string; readonly args: unknown },
  ctx: CommandContext,
  lookup: CommandLookup,
): AppResult<void> {
  const args = command.args as { on?: unknown } | undefined
  if (command.name.startsWith('design.clones.') || typeof args?.on !== 'string')
    return Ok(undefined)
  for (const partId of Object.keys(draft.parts)) {
    if (!(draft.parts[partId]!.features ?? []).some((f) => f.kind === 'clones')) continue
    // a move changes the part: load it again for the next Clones; bounded by the Clones count
    for (let guard = 0; guard < 50; guard++) {
      const loaded = loadPart(draft as ProjectDoc, partId, WHERE, true)
      // a part the follow cannot load is the follow's to report
      if (loaded.isErr()) return Ok(undefined)
      const l = loaded.unwrap()
      const kindOf = (id: string) => l.features.find((f) => f.feature.id === id)?.feature.kind
      const moves = l.features
        .filter((f) => f.feature.kind === 'clones')
        .map((f) => movesOf(f.feature as Clones, partId, l.part.operations, kindOf))
        .find((m) => m.length > 0)
      if (moves === undefined) break
      for (const m of moves) {
        const def = lookup(m.name) ?? lookup(m.name.replace(/\.update$/, '.set'))
        // a kind without a plain update (one that prepares its input) stays: the follow refuses
        if (def === undefined || def.kind !== 'document' || def.prepare !== undefined)
          return Ok(undefined)
        const parsed = def.args.safeParse(m.args)
        if (!parsed.success) return Ok(undefined)
        const r = def.run(draft, parsed.data, ctx, undefined)
        if (r.isErr()) return Err(r.unwrapErr().withContext(WHERE, { command: m.name }))
      }
    }
  }
  return Ok(undefined)
}
