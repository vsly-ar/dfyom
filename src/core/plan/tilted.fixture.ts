// Test-only: the 3+2 plan of stock model SM-10c/SM-10d (a 30 × 16 r4 pocket 6 mm deep on a 15°
// plane over the front edge of the top face of a 100 × 60 × 30 block, beside a Ø14 pocket 3 mm
// deep on the top), planned on the test machine, with its exports collected. SM-10h's variants:
// `cover`, a 40 × 30 top pocket 8 mm deep over the plane pocket (cut first, in the axis setup);
// `inner`, a 16 × 10 r4 pocket 10 mm deep on the plane inside the plane pocket (a second tilted
// operation of the same tool: a link between them); `small`, the inner pocket 12 × 8 r2 (a Ø4
// tool, the auto choice takes a library tool snapshot), `innerOn: 'top'` puts it on the top face,
// `innerRadius` another corner radius; `holder`, a machine with that holder; `profile`, a through
// outside profile (the part's outline, the tilted cut extent); `side` (DF291), a pocket on the front
// face (a side setup); `extra`, more design commands (DF406–DF408's features on the plane). Not
// app code.
// Doc: docs/architecture/stock-model.md#sm-10c-implemented, #sm-10d-implemented, #sm-10h-implemented
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createDispatcher, type Dispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { createAppRegistry } from '../commands/registry'
import { fakeIds, uiSource } from '../commands/testing'
import { testStock } from '../design/design.fixture'
import type { UserPlaneDTO } from '../design/part.dto'
import { libraryInput, machineValues, qty } from '../library/library.fixture'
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
  opts: {
    readonly cover?: boolean
    readonly inner?: boolean
    readonly small?: boolean
    readonly innerOn?: 'plane' | 'top'
    readonly innerRadius?: string
    /** A machine with this holder (`{ preset: 'er11' }`); absent = the test machine, none. */
    readonly holder?: object
    /** A machine with this laser head (DF832). */
    readonly laser?: object
    /** A through outside profile 84 × 44 about the top's centre (the part's outline). */
    readonly profile?: boolean
    /** Hardening DF291: a Ø8 pocket 3 mm deep on the front face (a side setup before the tilt). */
    readonly side?: boolean
    /**
     * DF406–DF408: more design commands after the fixture's (features on the plane), before the
     * plan is created; `run` dispatches one.
     */
    readonly extra?: (
      run: (name: string, args: object) => Promise<unknown>,
      partId: string,
    ) => Promise<void>
  } = {},
) {
  const ui = uiSource()
  const s = await planSetup({ part: false, stock: testStock('30') })
  const { kind: _, ...m } = machineValues()
  const machineId =
    opts.holder === undefined && opts.laser === undefined
      ? s.machineId
      : (
          (await s.run('library.machine.add', {
            values: {
              ...libraryInput({
                ...m,
                name: 'ER11 router',
                ...(opts.laser === undefined ? {} : { laser: opts.laser }),
              }),
              ...(opts.holder === undefined ? {} : { holder: opts.holder }),
            },
          })) as { id: string }
        ).id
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
      // DF407: the 2D port (lazy) for region generators (a blind profile on a plane)
      workers: createInProcessWorkers({ region2d: () => Ok(nodeRegion2d()) }),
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
      ...(opts.innerOn === 'top' ? {} : { on: 'plane1' }),
      shape: {
        kind: 'rectangle',
        center: ['50', '20'],
        length: opts.small === true ? '12' : '16',
        width: opts.small === true ? '8' : '10',
        cornerRadius: opts.small === true ? (opts.innerRadius ?? '2') : '4',
      },
      depth: '10',
    })
  if (opts.side === true)
    await run('design.pocket.add', {
      partId,
      on: 'stock.side[0]',
      shape: { kind: 'circle', center: ['25', '15'], diameter: '8' },
      depth: '3',
    })
  if (opts.profile === true)
    await run('design.profile.add', {
      partId,
      shape: { kind: 'rectangle', center: ['50', '30'], length: '84', width: '44' },
      side: 'outside',
      tabs: { count: '0' },
    })
  if (opts.extra !== undefined) await opts.extra(run, partId)
  await run('project.apply', {})
  const { planId } = (await run('plan.create', { partId, machineLibraryItemId: machineId })) as {
    planId: string
  }
  return { d, run, planId, written, ui, toolpaths }
}
