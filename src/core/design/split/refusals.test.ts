// What cannot be split yet: refused with its reason, at the split and at an edit of a split part;
// a project from before the refusal still opens and can be edited.
// Spec: docs/modes/split-parts.md#what-cannot-be-split-yet
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { createDispatcher } from '../../commands/dispatcher'
import { inProcessWorkers } from '../../commands/jobs'
import { createAppRegistry } from '../../commands/registry'
import { fakeClock, fakeIds, uiSource } from '../../commands/testing'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import type { ProjectDoc } from '../../project/document'
import { docToFiles, loadProjectFiles } from '../../project/layout'
import { designSetup, type DesignSetup } from '../design.fixture'
import { loadPart } from '../load'
import type { PartDTO } from '../part.dto'
import { splitWarnings } from './findings'
import { PANEL_LINE, PANEL_STOCK, panelCommands } from './split.fixture'

const region2d = nodeRegion2d()
const split = { lines: [PANEL_LINE] }

async function panel(): Promise<DesignSetup> {
  const s = await designSetup({ stock: PANEL_STOCK, services: { region2d } })
  for (const [name, args] of panelCommands(s.partId)) await s.run(name, args)
  return s
}

const pieces = (doc: ProjectDoc): PartDTO[] =>
  Object.values(doc.parts).filter((p) => p.derivedFrom !== undefined)

/** A project as an earlier build saved it, opened again. */
function reopened(doc: ProjectDoc) {
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc: expectOk(loadProjectFiles(expectOk(docToFiles(doc)))),
    ids: fakeIds(),
    clock: fakeClock(Date.UTC(2026, 11, 26, 10)),
    services: { workers: inProcessWorkers, region2d },
  })
  const call = (name: string, args: object) => d.dispatch(name, args, uiSource())
  return { d, call }
}

const mm = (v: number) => ({
  kind: 'length' as const,
  source: `${v} mm`,
  defaultUnit: 'mm' as const,
  exact: { num: String(v), den: '1' },
})

describe('a part smaller than its stock (SP1, SP3)', () => {
  const frame = { size: ['600', '400'] }

  it('is not split: the reason and the way out, and the way out works', async () => {
    const s = await panel()
    await s.run('design.part.update', { partId: s.partId, frame })
    const e = await s.fail('design.split.set', { partId: s.partId, split }, 'model.invariant')
    expect(e.issues).toMatchObject([{ path: ['split'], rule: 'splitFramed' }])
    expect(e.issues[0]!.message).toMatch(/set its length and width to the stock's/)
    expect(pieces(s.d.doc)).toEqual([])
    await s.run('design.part.update', { partId: s.partId, frame: null })
    await s.run('design.split.set', { partId: s.partId, split })
    expect(pieces(s.d.doc)).toHaveLength(2)
  })

  it('a frame that is the whole stock changes nothing', async () => {
    const s = await panel()
    await s.run('design.part.update', { partId: s.partId, frame: { size: ['610', '410'] } })
    await s.run('design.split.set', { partId: s.partId, split })
    expect(pieces(s.d.doc)).toHaveLength(2)
  })

  it('a split part does not become one', async () => {
    const s = await panel()
    await s.run('design.split.set', { partId: s.partId, split })
    const before = s.d.doc
    const e = await s.fail('design.part.update', { partId: s.partId, frame }, 'model.invariant')
    expect(e.issues).toMatchObject([{ rule: 'splitFramed', params: { split: true } }])
    expect(s.d.doc).toBe(before)
    // other edits of it go on
    await s.run('design.part.update', { partId: s.partId, name: 'Panel' })
  })

  it('a project split before the refusal opens, says so and stays editable', async () => {
    const s = await panel()
    await s.run('design.split.set', { partId: s.partId, split })
    const old = structuredClone(s.d.doc) as ProjectDoc
    ;(old.parts[s.partId] as { frame?: unknown }).frame = { size: [mm(600), mm(400)] }
    const { d, call } = reopened(old)
    const { partId } = s
    const findings = splitWarnings(d.doc, expectOk(loadPart(d.doc, partId, 'test')), { region2d })
    expect(findings.map((w) => w.params['rule'])).toContain('splitFramed')
    expectOk(await call('design.part.update', { partId, name: 'Panel' }))
    expect(pieces(d.doc)).toHaveLength(2)
    expectErrCode(
      await call('design.split.set', { partId, split: { ...split, margin: '6' } }),
      'model.invariant',
    )
    expectOk(await call('design.split.set', { partId, split: null }))
    expect(pieces(d.doc)).toHaveLength(0)
  })
})

describe('a part with cuts on a slope (SL4, SP13)', () => {
  const plane = { hinge: 'uMin', angle: '1°' }
  const pocket = {
    shape: {
      kind: 'rectangle',
      center: ['450', '205'],
      length: '60',
      width: '40',
      cornerRadius: '5',
    },
    depth: '4',
  }

  async function sloped(cut: object): Promise<DesignSetup> {
    const s = await panel()
    await s.run('design.plane.set', { partId: s.partId, ...plane })
    // the plane alone is no cut
    await s.run('design.split.set', { partId: s.partId, split })
    await s.run('design.split.set', { partId: s.partId, split: null })
    await s.run('design.pocket.add', { partId: s.partId, ...pocket, ...cut })
    return s
  }

  it.each([
    ['a sloped floor', { slope: 'plane1' }],
    ['a pocket on the plane', { on: 'plane1' }],
  ])('%s is not split; disabled it is', async (_name, cut) => {
    const s = await sloped(cut)
    const e = await s.fail('design.split.set', { partId: s.partId, split }, 'model.invariant')
    expect(e.issues).toMatchObject([
      { path: ['split'], rule: 'splitSlope', params: { operationIds: ['pocket2'] } },
    ])
    await s.run('design.part.update', { partId: s.partId, disabled: ['pocket2'] })
    await s.run('design.split.set', { partId: s.partId, split })
    expect(pieces(s.d.doc)).toHaveLength(2)
    // switching it on again would leave it out of the pieces: refused too
    const on = await s.fail(
      'design.part.update',
      { partId: s.partId, disabled: [] },
      'model.invariant',
    )
    expect(on.issues).toMatchObject([{ rule: 'splitSlope', params: { split: true } }])
  })

  it('a split part takes no slope', async () => {
    const s = await panel()
    await s.run('design.plane.set', { partId: s.partId, ...plane })
    await s.run('design.split.set', { partId: s.partId, split })
    const before = s.d.doc
    const e = await s.fail(
      'design.pocket.add',
      { partId: s.partId, ...pocket, slope: 'plane1' },
      'model.invariant',
    )
    expect(e.issues).toMatchObject([{ rule: 'splitSlope', params: { split: true } }])
    expect(s.d.doc).toBe(before)
  })
})
