// Test-only: a 100 × 60 × 30 block with planes on its top face, planned, generated and exported.
// Doc: docs/modes/z-reference.md#a-tilted-setup-df1562
import { expect } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createDispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeIds, uiSource } from '../commands/testing'
import { testStock } from '../design/design.fixture'
import { region2d } from '../design/edge-break.fixture'
import { qty } from '../library/library.fixture'
import { overcutApp } from '../plan/overcut.fixture'
import { loadPlan } from '../plan/plan'
import type { SetupDTO } from '../plan/plan.dto'
import { planSetup } from '../plan/plan.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { replayZeros, type ZeroedTool } from './zero-replay.fixture'

export type Run = (name: string, args: object) => Promise<unknown>
export type PlannedSetup = Pick<SetupDTO, 'id' | 'plane' | 'operations'>
interface Plane {
  readonly hinge: 'uMin' | 'uMax' | 'vMin' | 'vMax'
  readonly angle: number
}

const ui = uiSource()

/** A 100 × 60 × 30 block with the planes `plane1`, `plane2` on its top face, planned. */
export async function planned(
  planes: readonly Plane[],
  design: (run: Run, partId: string) => Promise<void>,
  before?: (run: Run, planId: string, setups: readonly PlannedSetup[]) => Promise<void>,
) {
  const s = await planSetup({ part: false, stock: testStock('30') })
  const doc = s.d.doc
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc: {
      ...doc,
      parts: {
        ...doc.parts,
        [s.partId]: {
          ...doc.parts[s.partId]!,
          planes: planes.map((p, i) => ({
            id: `plane${i + 1}`,
            name: `Plane ${i + 1}`,
            face: '+z' as const,
            hinge: p.hinge,
            angle: qty('angle', `${p.angle}°`),
          })),
        },
      },
    },
    ids: fakeIds(),
    services: {
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
      region2d,
      library: s.library,
      toolpaths: createToolpathCache(),
    },
  })
  const run: Run = async (n, a) => expectOk(await d.dispatch(n, a, ui)).value
  await design(run, s.partId)
  await run('project.apply', {})
  const { planId } = (await run('plan.create', {
    partId: s.partId,
    machineLibraryItemId: s.machineId,
  })) as { planId: string }
  const setups = () => expectOk(loadPlan(d.doc, planId, 'test')).setups
  await before?.(run, planId, setups())
  const app = overcutApp(d.doc, s.library!, planId)
  await app.evaluate()
  expect((await app.generate()).failed).toEqual([])
  const file = async (setupId: string) => {
    const r = await app.d.dispatch('plan.export', { planId, setupId, target: '/out/a.nc' }, ui)
    return r.map(() => app.written.at(-1)!)
  }
  /** Every setup exported and replayed. */
  const replay = async () => {
    const texts = new Map<string, string>()
    for (const x of setups()) texts.set(x.id, expectOk(await file(x.id)))
    const r = replayZeros(app.d, planId, texts)
    const of = (plane: string | undefined) => {
      const id = setups().find((x) => x.plane === plane)!.id
      return { text: texts.get(id)!, tools: r.tools.get(id) ?? ([] as readonly ZeroedTool[]) }
    }
    return { texts, of, deeper: r.deeper, all: [...r.tools.values()].flat() }
  }
  return {
    app,
    planId,
    setups,
    file,
    replay,
    run: async (n: string, a: object) => app.d.dispatch(n, a, ui),
  }
}

export const rect = (x: string, y: string, a: string) => ({
  kind: 'rectangle',
  center: [x, y],
  length: a,
  width: a,
  cornerRadius: '4',
})

export const facedTop = (run: Run, partId: string) =>
  run('design.facing.add', { partId, depth: '1' })
export const onPlane = (run: Run, partId: string, on = 'plane1', x = '20') =>
  run('design.pocket.add', { partId, on, shape: rect(x, '30', '15'), depth: '4' })
export const drill = (run: Run, partId: string, on?: string, x = '40') =>
  run('design.drilling.add', {
    partId,
    ...(on === undefined ? {} : { on }),
    center: [x, '50'],
    diameter: '6',
    bottom: 'flat',
    depth: '5',
  })
