// Test-only: the 3+2 plan of stock model SM-10c/SM-10d (a 30 × 16 r4 pocket 6 mm deep on a 15°
// plane over the front edge of the top face of a 100 × 60 × 30 block, beside a Ø14 pocket 3 mm
// deep on the top), planned on the test machine, with its exports collected. SM-10h's variants:
// `cover`, a 40 × 30 top pocket 8 mm deep over the plane pocket (cut first, in the axis setup);
// `inner`, a 16 × 10 r4 pocket 10 mm deep on the plane inside the plane pocket (a second tilted
// operation of the same tool: a link between them). Not app code.
// Doc: docs/architecture/stock-model.md#sm-10c-implemented, #sm-10d-implemented, #sm-10h-implemented
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createDispatcher, type Dispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeIds, uiSource } from '../commands/testing'
import { testStock } from '../design/design.fixture'
import type { UserPlaneDTO } from '../design/part.dto'
import { qty } from '../library/library.fixture'
import type { ExportFiles } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { planSetup } from './plan.fixture'

export const TILTED_STOCK = { length: 100, width: 60, thickness: 30 }

export const TILTED_PLANE: UserPlaneDTO = {
  id: 'plane1',
  name: 'Bevel',
  face: '+z',
  hinge: 'vMin',
  angle: qty('angle', '15°'),
}

/** A plan on the 100 × 60 × 30 block: a pocket on the 15° plane and a pocket on the top face. */
export async function tiltedPlan(
  opts: { readonly cover?: boolean; readonly inner?: boolean } = {},
) {
  const ui = uiSource()
  const s = await planSetup({ part: false, stock: testStock('30') })
  const doc = s.d.doc
  const written: string[] = []
  const files: ExportFiles = {
    write(target, text) {
      written.push(text)
      return Promise.resolve(Ok({ filePath: target }))
    },
  }
  const toolpaths = createToolpathCache()
  const d: Dispatcher = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc: {
      ...doc,
      parts: { ...doc.parts, [s.partId]: { ...doc.parts[s.partId]!, planes: [TILTED_PLANE] } },
    },
    ids: fakeIds(),
    services: {
      workers: createInProcessWorkers(),
      library: s.library,
      toolpaths,
      exportFiles: files,
    },
  })
  const run = async (name: string, args: object) => expectOk(await d.dispatch(name, args, ui)).value
  const partId = s.partId
  // the axis pocket first in design order would not matter: the tilted setup comes last
  await run('design.pocket.add', {
    partId,
    on: 'plane1',
    shape: {
      kind: 'rectangle',
      center: ['50', '20'],
      length: '30',
      width: '16',
      cornerRadius: '4',
    },
    depth: '6',
  })
  await run('design.pocket.add', {
    partId,
    shape: { kind: 'circle', center: ['20', '48'], diameter: '14' },
    depth: '3',
  })
  if (opts.cover === true)
    await run('design.pocket.add', {
      partId,
      shape: { kind: 'rectangle', center: ['50', '20'], length: '40', width: '30' },
      depth: '8',
    })
  if (opts.inner === true)
    await run('design.pocket.add', {
      partId,
      on: 'plane1',
      shape: {
        kind: 'rectangle',
        center: ['50', '20'],
        length: '16',
        width: '10',
        cornerRadius: '4',
      },
      depth: '10',
    })
  await run('project.apply', {})
  const { planId } = (await run('plan.create', { partId, machineLibraryItemId: s.machineId })) as {
    planId: string
  }
  return { d, run, planId, written, ui, toolpaths }
}
