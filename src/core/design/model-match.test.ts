// @module-tag heavy
// The match of a part with its reference model (DF1610, DF1611): what counts as a difference, which
// model counts, and that a dismissal holds for the places it was given for.
// Doc: docs/modes/reference-model.md#match-with-the-model
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { libraryInput } from '../library/library.fixture'
import type { DesignSetup } from './design.fixture'
import type { DfmWarning } from '../geometry/model'
import type { PlanWarning } from '../plan/checks'
import { modelDiffersKey } from '../plan/finding-key'
import { board, plate, plateModel } from './model-match.testing'
import { compareSetup, importAt, SOURCES } from './reference-compare.testing'
import type { RecognisedOperation } from './reference-operations'
import { importStep, stepSetup } from './reference-step.testing'
import { recreateOperations } from './reference-suggest'
import { binaryStl, boxSoup } from './stl.testing'

const ui = { kind: 'ui', id: 'w' } as const

/** The part's differences, once measured. */
async function differences(s: DesignSetup): Promise<DfmWarning[]> {
  const { jobId } = (await s.run('design.part.evaluate', { partId: s.partId })) as { jobId: string }
  const r = expectOk(await s.d.job(jobId).unwrap().result) as { warnings: DfmWarning[] }
  return r.warnings.filter((w) => w.code === 'dfm.modelDiffers')
}

interface Listed {
  warnings: DfmWarning[]
  dismissed?: DfmWarning[]
  modelMatch?: string
}
const list = (s: DesignSetup) => {
  const r = expectOk(s.d.query('design.warning.list', { partId: s.partId }, ui)).value as Listed
  return { ...r, warnings: r.warnings.filter((w) => w.code === 'dfm.modelDiffers') }
}

/** A round plate (Ø60) with a hole (Ø30), its curves in `n` flats. */
function coarseRing(n: number, height: number): Uint8Array {
  const p = (r: number, k: number, z: number) => [
    60 + r * Math.cos((2 * Math.PI * k) / n),
    40 + r * Math.sin((2 * Math.PI * k) / n),
    z,
  ]
  const soup: number[] = []
  const quad = (a: number[], b: number[], c: number[], d: number[]) =>
    soup.push(...a, ...b, ...c, ...a, ...c, ...d)
  for (let k = 0; k < n; k++) {
    const [o0, o1, i0, i1] = [p(30, k, 0), p(30, k + 1, 0), p(15, k, 0), p(15, k + 1, 0)]
    const up = (q: number[]) => [q[0]!, q[1]!, height]
    quad(up(i0), up(o0), up(o1), up(i1))
    quad(o0, i0, i1, o1)
    quad(o0, o1, up(o1), up(o0))
    quad(i1, i0, up(i0), up(i1))
  }
  return binaryStl(soup)
}

async function machinePlan(s: DesignSetup): Promise<string> {
  const machine = (await s.run('library.machine.add', {
    values: libraryInput({
      name: '3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '12000' },
      rigidity: 'extrusion',
      programUnits: 'mm',
      toolChanger: 'none',
    }),
  })) as { id: string }
  const r = (await s.run('plan.create', {
    partId: s.partId,
    machineLibraryItemId: machine.id,
  })) as { planId: string }
  return r.planId
}

/** Plan's findings about the model, once the part's compare is in. */
function planned(s: DesignSetup, planId: string) {
  const r = expectOk(s.d.query('plan.warning.list', { planId }, ui)).value as {
    warnings: PlanWarning[]
    dismissed: PlanWarning[]
  }
  const mine = (all: PlanWarning[]) => all.filter((w) => w.code === 'plan.modelDiffers')
  return { warnings: mine(r.warnings), dismissed: mine(r.dismissed) }
}

describe('a part and the model it was made from', () => {
  it('says nothing while they match: tabs, the waste and a slightly thicker board are none', async () => {
    const { path, min } = await plateModel('same')
    for (const thickness of ['12', '12.4', '11.6']) {
      const s = await compareSetup(board(thickness))
      await plate(s)
      await importAt(s, path, min)
      expect(await differences(s), thickness).toEqual([])
    }
  }, 60_000)

  it('names the places after the model changed: a moved slot, larger holes', async () => {
    const { path, min } = await plateModel('v2', { slot: '43', hole: '6' })
    const s = await compareSetup(board('12'))
    await plate(s)
    await importAt(s, path, min)
    expect(list(s).modelMatch).toBe('pending')
    const [found, ...rest] = await differences(s)
    expect(rest).toEqual([])
    expect(found).toMatchObject({ severity: 'warning', operation: 'stock' })
    // the slot's two ends (one left, one cut), and material left round both holes
    expect(found!.params).toMatchObject({ reference: 'v2', missing: 1, extra: 3 })
    expect(found!.params['by']).toBeGreaterThan(2)
    expect(list(s)).toMatchObject({ warnings: [{ code: 'dfm.modelDiffers' }] })
    expect(list(s).modelMatch).toBeUndefined()
  }, 60_000)

  it('dismissed once for a hole made larger on purpose, and back with the next place', async () => {
    const { path, min } = await plateModel('own')
    const s = await compareSetup(board('12'))
    await plate(s, { hole: '6' })
    await importAt(s, path, min)
    const planId = await machinePlan(s)
    expect(planned(s, planId).warnings).toMatchObject([{ severity: 'info', rule: 'pending' }])
    const [found] = await differences(s)
    expect(planned(s, planId).warnings).toMatchObject([{ severity: 'warning', rule: 'differs' }])
    await s.run('plan.update', { planId, dismissed: [modelDiffersKey(found!.params)] })
    expect(planned(s, planId)).toMatchObject({ warnings: [], dismissed: [{ rule: 'differs' }] })
    expect(await differences(s)).toEqual([])
    expect(list(s)).toMatchObject({ warnings: [], dismissed: [{ code: 'dfm.modelDiffers' }] })
    // another plan of the part starts with it
    expect(planned(s, await machinePlan(s))).toMatchObject({
      warnings: [],
      dismissed: [{ rule: 'differs' }],
    })
    // an operation elsewhere that the model does not have
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'circle', diameter: '10', center: ['100', '40'] },
      depth: '3',
    })
    expect(await differences(s)).toHaveLength(1)
    expect(planned(s, planId).warnings).toMatchObject([{ rule: 'differs' }])
  }, 60_000)

  it('leaves out an engraving, which Recreate never makes', async () => {
    const { path, min } = await plateModel('engraved')
    const s = await compareSetup(board('12'))
    await plate(s)
    await importAt(s, path, min)
    const { shapeId } = (await s.run('design.shape.add', {
      partId: s.partId,
      items: [
        {
          kind: 'path',
          closed: false,
          start: ['0', '0'],
          segments: [{ kind: 'line', to: ['30', '0'] }],
        },
      ],
    })) as { shapeId: string }
    await s.run('design.line.add', {
      partId: s.partId,
      paths: [{ shapeId, center: ['45', '60'] }],
      depth: '1',
    })
    expect(await differences(s)).toEqual([])
  }, 60_000)

  it('takes the flats of a coarse mesh for the curve they stand for', async () => {
    SOURCES['/models/ring16.stl'] = coarseRing(16, 12)
    const s = await compareSetup(board('12'))
    const center = ['60', '40']
    const tabs = { count: '0', width: '6', thickness: '2' }
    const circle = (diameter: string) => ({ kind: 'circle', diameter, center })
    const add = (side: string, d: string) =>
      s.run('design.profile.add', { partId: s.partId, side, shape: circle(d), tabs })
    await add('inside', '30')
    await add('outside', '60')
    await importAt(s, '/models/ring16.stl', [30, 10, -12])
    expect(await differences(s)).toEqual([])
    // a hole of another size is no meshing
    const hole = s.d.doc.parts[s.partId]!.operations[0]!
    await s.run('design.profile.update', {
      partId: s.partId,
      operationId: hole.id,
      shape: circle('31'),
    })
    expect(await differences(s)).toHaveLength(1)
  }, 60_000)

  it('says nothing of a model that is only a guide', async () => {
    // a box that stands in the pocket of a holder: the part goes round it
    SOURCES['/models/box.stl'] = binaryStl(boxSoup(30, 20, 30))
    const s = await compareSetup(board('12'))
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        length: '30.5',
        width: '20.5',
        cornerRadius: '0',
        center: ['60', '40'],
      },
      depth: '6',
    })
    await importAt(s, '/models/box.stl', [45, 30, -6])
    expect(await differences(s)).toEqual([])
  }, 60_000)

  it('compares with the nearest of two versions that lie on each other', async () => {
    const old = await plateModel('version1')
    const now = await plateModel('version2', { slot: '43' })
    const s = await compareSetup(board('12'))
    await plate(s, { slot: '43' })
    await importAt(s, old.path, old.min)
    await importAt(s, now.path, now.min)
    expect(await differences(s)).toEqual([])
  }, 60_000)

  it('the recreated tray matches in its stock and in thicker stock, not in thinner (DF1610)', async () => {
    for (const [thickness, count] of [
      ['20', 0],
      ['22', 0],
      ['12', 1],
    ] as const) {
      const s = await stepSetup({
        match: true,
        stock: { ...board(thickness), length: '140', width: '120' },
      })
      const { referenceId } = await importStep(s, 'tray')
      const found = expectOk(
        await s.d.queryAsync(
          'design.reference.find',
          { partId: s.partId, referenceId, kind: 'operations' },
          ui,
        ),
      ).value as { operations: RecognisedOperation[] }
      expectOk(
        await recreateOperations(
          found.operations,
          new Set(found.operations.keys()),
          s.partId,
          async (c, a) => (await s.d.dispatch(c, a, ui)).map((o) => o.value),
        ),
      )
      const all = await differences(s)
      expect(all, thickness).toHaveLength(count)
      if (count > 0) expect(all[0]!.params).toMatchObject({ missing: 1, extra: 0, by: 8 })
    }
  }, 120_000)
})
