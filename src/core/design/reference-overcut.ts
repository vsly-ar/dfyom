/**
 * What suggested operations would cut out of the reference body itself: each cut a stack of prisms
 * in the face frame, intersected with the whole mesh, so a slope, a cone or a tunnel between two
 * levels counts, not only a band's mid section. Runs in the geometry worker
 * (`reference.overcuts`); pure and headless.
 * Doc: docs/modes/import.md#cuts-into-the-model
 */
import { z } from 'zod'
import { Err, Ok, type AppResult } from '../../shared/result'
import type { Vec2 } from '../geometry/model'
import { prismMesh, type PrismLabels, type Ring } from '../geometry/prism'
import type { Solid, SolidKernel, SolidPort } from '../geometry/solid-port'
import type { Steps } from '../workers/steps'
import { flipped, isClosed, meshVolume, transformSoup, weldSoup } from './reference-compare'

const point = z.tuple([z.number(), z.number()]).readonly()
const rings = z.array(z.array(point).readonly()).readonly()

/** A prism of a cut: closed rings (outer counter-clockwise, holes clockwise), depths below the face. */
export const CutPrismSchema = z.object({ rings, a: z.number(), b: z.number() }).readonly()
export type CutPrism = z.output<typeof CutPrismSchema>

/**
 * One suggestion's cut as prisms, already smaller by the limit at its walls and floors: a film
 * between a fitted wall and the mesh's facets is no cut.
 */
export const SuggestedCutSchema = z.array(CutPrismSchema).readonly()
export type SuggestedCut = z.output<typeof SuggestedCutSchema>

export const CutIntoSchema = z
  .object({
    /** mm³ of the body. */
    volume: z.number(),
    /** Where, in the face frame. */
    bounds: z.tuple([point, point]).readonly(),
  })
  .readonly()
export type CutInto = z.output<typeof CutIntoSchema>

/** Per cut what it takes of the body, null for nothing; `open`: the mesh is no solid. */
export const OvercutsSchema = z.union([
  z.object({ kind: z.literal('open') }),
  z.object({ kind: z.literal('solid'), cuts: z.array(CutIntoSchema.nullable()).readonly() }),
])
export type Overcuts = z.output<typeof OvercutsSchema>

/** Less than this (mm³) is measuring noise. */
export const CUT_INTO_MIN_MM3 = 0.1

const LABELS: PrismLabels = { wall: () => 0, top: 0, bottom: 0 }

/** `positions` as read from the STL, `matrix` to the face frame (the face at w = 0). */
export function overcutsOf(
  kernel: SolidKernel,
  positions: Float32Array,
  matrix: readonly number[],
  cuts: readonly SuggestedCut[],
  steps: Steps,
): AppResult<Overcuts> {
  const welded = weldSoup(transformSoup(positions, matrix))
  if (!isClosed(welded)) return Ok({ kind: 'open' })
  const mesh = meshVolume(welded) < 0 ? flipped(welded) : welded
  return kernel.withSolids((solids): AppResult<Overcuts> => {
    const body = solids.reserveOriginalId().andThen((id) => solids.fromMesh(mesh, id))
    if (body.isErr()) return Err(body.unwrapErr())
    const out: (CutInto | null)[] = []
    for (const [i, cut] of cuts.entries()) {
      const step = steps.step({ done: i, total: cuts.length, label: 'Checking the suggestions' })
      if (step.isErr()) return step
      const r = solids.scope((s) =>
        meets(s, body.unwrap(), cut).map((x) =>
          x === null || x.volume < CUT_INTO_MIN_MM3 ? null : x,
        ),
      )
      if (r.isErr()) return Err(r.unwrapErr())
      out.push(r.unwrap())
    }
    return Ok({ kind: 'solid', cuts: out })
  })
}

/** The body's volume within the prisms and its bounds; null when they meet nothing of it. */
function meets(s: SolidPort, body: Solid, prisms: readonly CutPrism[]): AppResult<CutInto | null> {
  let volume = 0
  const min: [number, number] = [Infinity, Infinity]
  const max: [number, number] = [-Infinity, -Infinity]
  for (const p of prisms) {
    const used = p.rings
      .filter((r) => r.length >= 3)
      .map((r): Ring => ({ points: r as readonly Vec2[], element: r.map(() => 0) }))
    if (used.length === 0 || p.b - p.a <= 1e-6) continue
    const common = prismMesh(used, -p.a, -p.b, LABELS, (x) => s.triangulate(x))
      .andThen((m) => s.reserveOriginalId().andThen((id) => s.fromMesh(m, id)))
      .andThen((prism) => s.intersect(body, prism))
    if (common.isErr()) return Err(common.unwrapErr())
    const v = s.volume(common.unwrap())
    if (v.isErr()) return Err(v.unwrapErr())
    if (v.unwrap() <= 0) continue
    volume += v.unwrap()
    const m = s.toMesh(common.unwrap())
    if (m.isErr()) return Err(m.unwrapErr())
    const at = m.unwrap().positions
    for (let i = 0; i < at.length; i += 3)
      for (const k of [0, 1] as const) {
        min[k] = Math.min(min[k], at[i + k]!)
        max[k] = Math.max(max[k], at[i + k]!)
      }
  }
  return Ok(volume > 0 ? { volume, bounds: [min, max] } : null)
}
