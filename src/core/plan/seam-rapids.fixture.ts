// Tiled plans whose exported programs are replayed at the tool's full radius (DF1346): where a
// rapid meets stock. Doc: docs/modes/tiling.md#re-entry-ramp-and-retrace
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { len, libraryInput } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { Vec3 } from '../toolpath/model'
import { Heightmap, samples, steps } from '../toolpath/testing/oracles'
import { chamferMill } from '../toolpath/testing/fixtures'
import { programCuts } from '../toolpath/testing/stock-oracle'
import { flat6, planSetup } from './plan.fixture'
import { addMachine, addVBit, region2d, setCutting, zeroOf } from './tiling-oracle.testing'

/** A rapid that goes down into stock: where it ends (setup frame) and how deep it is in (mm). */
export interface RapidIn {
  readonly tile: number
  readonly to: Vec3
  readonly depth: number
}

export interface SeamCase {
  /** `design.<kind>.add` calls; a `shape` one is drawn first and is `named` by the others. */
  readonly features: readonly (readonly [string, object])[]
  /** The axis the stock (100 × 60 × 20) is pushed along. */
  readonly axis?: 'x' | 'y'
  readonly travel?: string
  readonly overlap?: string
  readonly params?: object
  /** The design operations with a Roughing pass, a 10 mm end mill's. */
  readonly rough?: readonly string[]
  /** The end mill's diameter (mm; default 6). */
  readonly diameter?: string
}

/** The programs of a tiled setup, one per tile. */
export async function tiledPrograms(c: SeamCase) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc })
  await s.run('library.tool.add', {
    values: libraryInput({
      ...flat6(),
      ...(c.diameter === undefined ? {} : { diameter: len(c.diameter) }),
      presets: [],
    }),
  })
  await addVBit(s)
  for (const [kind, args] of c.features) {
    const { shape } = args as { shape?: { kind: string } }
    const named =
      shape?.kind === 'named' ? { shape: { ...shape, shapeId: s.part().shapes!.at(-1)!.id } } : {}
    await s.run(`design.${kind}.add`, { partId: s.partId, ...args, ...named })
  }
  await s.run('project.apply', {})
  const travel = c.travel ?? '70'
  const planId = await s.create({
    machineLibraryItemId: await addMachine(
      s,
      c.axis === 'y' ? { x: '300', y: travel } : { x: travel, y: '300' },
    ),
  })
  if (c.params !== undefined)
    for (const o of s.plan(planId).setups[0]!.operations)
      await s.run('plan.operation.update', {
        planId,
        planOperationId: o.id,
        passes: [{ id: `${o.id}.clear`, params: c.params }],
      })
  if (c.rough !== undefined) {
    const { id: tool } = (await s.run('library.tool.add', {
      values: libraryInput({ ...flat6(), name: 'Big 10', diameter: len('10'), presets: [] }),
    })) as { id: string }
    for (const o of s.plan(planId).setups[0]!.operations)
      if (o.designOperationIds.some((id) => c.rough!.includes(id)))
        await s.run('plan.operation.update', {
          planId,
          planOperationId: o.id,
          passes: [{ type: 'rough', tool }],
        })
  }
  const setupId = s.plan(planId).setups[0]!.id
  await s.run('plan.setup.update', { planId, setupId, tiling: { overlap: c.overlap ?? '30' } })
  await setCutting(s, [planId])
  const plan = s.plan(planId)
  const programs: {
    zero: readonly [number, number]
    text: string
    /** The export's own warnings of rapids into stock at the tool's edge (DF1388). */
    rims: { readonly depth: number; readonly moves: number }[]
    gap: string | undefined
  }[] = []
  for (const setup of plan.setups) {
    const program = await exportPlan(s.d.doc, planId, svc as never, { setupId: setup.id })
    // a tile with nothing to cut
    if (program.isErr() && /nothing to export/.test(program.unwrapErr().message)) continue
    const { text, warnings, rimGap } = expectOk(program)
    programs.push({
      zero: zeroOf(plan, setup),
      text,
      rims: warnings.flatMap((w) =>
        w.rule === 'rapidIntoRim'
          ? [{ depth: Number(w.params?.['depth']), moves: Number(w.params?.['moves']) }]
          : [],
      ),
      gap: rimGap,
    })
  }
  return programs
}

/**
 * The rapids of the tiles' programs, cut one after the other, that touch stock anywhere under the
 * tool: read to `inset` inside its radius (a wall it passes at its radius is not under it).
 */
export function rapidsIn(
  programs: Awaited<ReturnType<typeof tiledPrograms>>,
  cell = 0.1,
  inset = 0.01,
): RapidIn[] {
  const hm = new Heightmap(100, 60, cell)
  const out: RapidIn[] = []
  programs.forEach(({ zero, text }, tile) => {
    const here = (p: Vec3): Vec3 => [p[0] + zero[0], p[1] + zero[1], p[2]]
    for (const { tool, tp } of programCuts(text, { 'V-bit 90': chamferMill(6, 90, 0) }))
      for (const st of steps(tp)) {
        // straight up: out of its own cut
        if (st.move.kind === 'rapid' && st.move.to[2] > st.from[2]) continue
        for (const p of samples(st, cell / 2).map(here))
          if (st.move.kind !== 'rapid') hm.stamp(tool, p)
          else {
            const depth = hm.probeFlat(tool.diameter / 2 - inset, p)
            const last = out.at(-1)
            const to = here(st.move.to)
            if (depth <= 0.01) continue
            if (last?.to.every((v, k) => v === to[k]) === true)
              out[out.length - 1] = { ...last, depth: Math.max(last.depth, depth) }
            else out.push({ tile, to, depth })
          }
      }
  })
  return out
}
