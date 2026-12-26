// DF1294: a drilling's `spot` bottom: its size, angle, tool and refusals.
// Spec: docs/modes/design.md#spot-df1294
import { describe, expect, it } from 'vitest'
import type { DfmWarning } from '../geometry/model'
import { designSetup, type DesignSetup } from './design.fixture'
import { spotDepth, spotDiameter } from './spot'

const vBit = (angle: number, more: object = {}) => ({
  name: `V ${angle}`,
  type: 'chamferMill',
  diameter: '6',
  angle: String(angle),
  overallLength: '60',
  fluteCount: '2',
  fluteLength: '20',
  toolMaterial: 'carbide',
  ...more,
})

const library = async (s: DesignSetup, values: object) =>
  ((await s.run('library.tool.add', { values })) as { id: string }).id

type Added = { operationId: string; warnings: DfmWarning[] }
const spot = async (s: DesignSetup, args: object = {}) =>
  (await s.run('design.drilling.add', {
    partId: s.partId,
    center: ['20', '20'],
    bottom: 'spot',
    ...args,
  })) as Added
const setTool = (s: DesignSetup, operationId: string, toolLibraryItemId: string) =>
  s.run('design.operation.tool.set', {
    partId: s.partId,
    operationId,
    tool: { kind: 'specific', toolLibraryItemId },
  }) as Promise<{ warnings: DfmWarning[] }>
const drilling = (s: DesignSetup, id = 'drill1') => {
  const op = s.op(id)
  if (op.kind !== 'drilling') throw new Error('not a drilling')
  return op
}
const mm = (q: { exact: { num: string; den: string } } | undefined) =>
  q === undefined ? undefined : Number(q.exact.num) / Number(q.exact.den)

describe('the size of a spot', () => {
  it('converts depth and diameter both ways, with a flat tip too', () => {
    expect(spotDiameter(1, 90)).toBeCloseTo(2, 9)
    expect(spotDiameter(1, 60)).toBeCloseTo(1.1547, 4)
    expect(spotDiameter(1, 90, 0.2)).toBeCloseTo(2.2, 9)
    expect(spotDepth(2.2, 90, 0.2)).toBeCloseTo(1, 9)
  })

  it('is its diameter; a depth is converted once with the V-bit', async () => {
    const s = await designSetup()
    const id = await library(s, vBit(90, { tipDiameter: '0.2' }))
    await spot(s, { depth: '1', tool: { kind: 'specific', toolLibraryItemId: id } })
    expect(drilling(s)).toMatchObject({ bottom: 'spot', diameter: { source: '2.2 mm' } })
    expect(drilling(s)).not.toHaveProperty('depth')
    // another depth later, by update
    await s.run('design.drilling.update', {
      partId: s.partId,
      operationId: 'drill1',
      depth: '0.5',
    })
    expect(mm(drilling(s).diameter)).toBeCloseTo(1.2, 9)
  })

  it('refuses both sizes, none, and a depth written as a formula', async () => {
    const s = await designSetup()
    const at = { partId: s.partId, center: ['20', '20'], bottom: 'spot' }
    const rule = async (args: object) =>
      (await s.fail('design.drilling.add', { ...at, ...args }, 'input.malformed')).issues?.map(
        (i) => i.rule,
      )
    expect(await rule({ diameter: '2', depth: '1' })).toContain('oneOf')
    expect(await rule({})).toContain('required')
    await s.run('project.variable.set', { name: 'deep', value: '1 mm' })
    expect(await rule({ depth: 'deep' })).toContain('spotDepthFormula')
    // a hole still needs its diameter
    expect(
      (
        await s.fail(
          'design.drilling.add',
          { partId: s.partId, center: ['20', '20'] },
          'input.malformed',
        )
      ).issues?.map((i) => i.rule),
    ).toContain('required')
  })

  it("takes the library's V-bit nearest 90° and follows one chosen by hand", async () => {
    const s = await designSetup()
    await library(s, vBit(60))
    const v100 = await library(s, vBit(100))
    const v60 = await library(s, vBit(60, { name: 'V 60 b' }))
    await spot(s, { diameter: '2' })
    expect(mm(drilling(s).pointAngle)).toBe(100)
    await s.run('project.apply', {})
    const own = drilling(s).tool
    expect(own?.kind === 'specific' && s.d.doc.snapshots[own.snapshotId]!.libraryItemId).toBe(v100)
    await setTool(s, 'drill1', v60)
    expect(mm(drilling(s).pointAngle)).toBe(60)
    expect(drilling(s).diameter.source).toBe('2')
  })

  it('is 90° without a V-bit, and Apply takes a standard one', async () => {
    const s = await designSetup()
    await spot(s, { diameter: '2' })
    expect(mm(drilling(s).pointAngle)).toBe(90)
    await s.run('project.apply', {})
    expect(drilling(s).tool).toMatchObject({ kind: 'generalized', type: 'chamferMill' })
  })

  it('stays above the bottom of the stock', async () => {
    const s = await designSetup({ thickness: '3' })
    const e = await s.fail(
      'design.drilling.add',
      { partId: s.partId, center: ['20', '20'], bottom: 'spot', diameter: '6' },
      'model.invariant',
    )
    expect(e.issues?.map((i) => i.rule)).toContain('aboveStockBottom')
  })

  it('has no edge for a chamfer', async () => {
    const s = await designSetup()
    await spot(s, { diameter: '2' })
    const e = await s.fail(
      'design.chamfer.add',
      { partId: s.partId, edgeOf: 'drill1', width: '0.5' },
      'model.invariant',
    )
    expect(e.issues?.map((i) => i.rule)).toContain('chamferEdge')
  })
})

describe('the tool of a spot', () => {
  const unfit = (w: readonly DfmWarning[]) =>
    w.filter((x) => x.code === 'dfm.toolUnfit').map((x) => x.params['rule'])

  it.each([
    ['a spot wider than the cutting edge', { diameter: '6.5' }, vBit(90), 'diameter'],
    ['a spot no wider than the flat tip', { diameter: '1' }, vBit(90, { tipDiameter: '1' }), 'tip'],
    [
      'a cone longer than the flutes',
      { diameter: '5.8' },
      vBit(30, { fluteLength: '5' }),
      'flutes',
    ],
  ])('refuses %s', async (_, args, values, rule) => {
    const s = await designSetup()
    await spot(s, args)
    expect(unfit((await setTool(s, 'drill1', await library(s, values))).warnings)).toEqual([rule])
  })

  it('takes a V-bit up to its cutting diameter without a finding', async () => {
    const s = await designSetup()
    await spot(s, { diameter: '6' })
    expect((await setTool(s, 'drill1', await library(s, vBit(90)))).warnings).toEqual([])
  })

  it('refuses a drill on a spot, and a V-bit on every other hole with what works', async () => {
    const s = await designSetup()
    const v = await library(s, vBit(90))
    const drill = await library(s, {
      name: 'Drill 6',
      type: 'drill',
      diameter: '6',
      pointAngle: '118',
      overallLength: '90',
      fluteCount: '2',
      fluteLength: '50',
    })
    await spot(s, { diameter: '6' })
    const [onSpot] = (await setTool(s, 'drill1', drill)).warnings
    expect(onSpot).toMatchObject({ code: 'dfm.toolUnfit', params: { needs: 'spotVBit' } })
    for (const [i, more] of [{}, { bottom: 'flat', depth: '3' }].entries()) {
      await s.run('design.drilling.add', {
        partId: s.partId,
        center: ['50', '20'],
        diameter: '6',
        ...more,
      })
      const id = `drill${i + 2}`
      const found = (await setTool(s, id, v)).warnings.filter((w) => w.operation === id)
      expect(found).toMatchObject([{ code: 'dfm.toolUnfit', params: { needs: 'drillOrSpot' } }])
      expect(found[0]!.message).toContain('use a drill or a flat end mill, or make it a spot')
    }
  })

  it("keeps the V-bit's whole shape off the wall beside a spot on a pocket floor", async () => {
    const s = await designSetup()
    const v = await library(s, vBit(90))
    await s.run('design.pocket.add', {
      partId: s.partId,
      depth: '5',
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '40',
        width: '30',
        cornerRadius: '3',
      },
    })
    const beside = async (x: string, id: string) => {
      await spot(s, { center: [x, '30'], on: 'pocket1.floor', diameter: '1' })
      return unfit((await setTool(s, id, v)).warnings.filter((w) => w.operation === id))
    }
    // the wall is at x 30, the body 3 mm wide from its axis
    expect(await beside('32', 'drill1')).toEqual(['recess'])
    expect(await beside('33.1', 'drill2')).toEqual([])
  })

  it('is chosen afresh when a hole becomes a spot', async () => {
    const s = await designSetup()
    await library(s, vBit(90))
    await s.run('design.drilling.add', { partId: s.partId, center: ['20', '20'], diameter: '6' })
    await s.run('project.apply', {})
    await s.run('design.drilling.update', {
      partId: s.partId,
      operationId: 'drill1',
      bottom: 'spot',
      diameter: '2',
    })
    expect(drilling(s)).not.toHaveProperty('tool')
    expect(mm(drilling(s).pointAngle)).toBe(90)
    // and back: a hole's size needs no angle
    await s.run('design.drilling.update', {
      partId: s.partId,
      operationId: 'drill1',
      bottom: 'through',
    })
    expect(drilling(s)).not.toHaveProperty('pointAngle')
  })
})
