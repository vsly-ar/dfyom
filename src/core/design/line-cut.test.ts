// DF1198: Engrave | Cut on a Line (engraved-patterns.md § Line for cutting): `cut` stored, its
// geometry a flat slot, the automatic tool that follows the switch (a hand-picked one stays), what is
// refused, and the pass name Slot.
// Doc: docs/modes/engraved-patterns.md#line-for-cutting-df1198
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { LineGeometry } from '../geometry/model'
import { passName } from '../plan/passes/sections'
import { passVariant } from '../plan/labels'
import { designSetup, type DesignSetup } from './design.fixture'
import { partGeometryInput } from './load'

const region2d = nodeRegion2d()
const ACROSS = [{ segment: { start: ['0', '22'], end: ['100', '22'] } }]
const tool = (values: object) => ({
  overallLength: '60',
  fluteCount: '2',
  fluteLength: '20',
  ...values,
})
const V_BIT = tool({ name: 'V 60', type: 'chamferMill', diameter: '6', angle: '60' })
const flat = (d: string) => tool({ name: `Flat ${d}`, type: 'flatEndMill', diameter: d })

async function setup(...tools: object[]): Promise<DesignSetup & { ids: string[] }> {
  const s = await designSetup({ services: { region2d } })
  const ids: string[] = []
  for (const values of tools)
    ids.push(((await s.run('library.tool.add', { values })) as { id: string }).id)
  return Object.assign(s, { ids })
}
const lineOf = (s: DesignSetup) =>
  expectOk(partGeometryInput(s.d.doc, s.partId, region2d)).operations.find(
    (o) => o.id === 'line1',
  ) as LineGeometry & { cut?: true }
const add = (s: DesignSetup, args: object) =>
  s.run('design.line.add', { partId: s.partId, paths: ACROSS, depth: '2', ...args })
const update = (s: DesignSetup, args: object) =>
  s.run('design.line.update', { partId: s.partId, operationId: 'line1', ...args })

describe('Line: Engrave | Cut (DF1198)', () => {
  it('stores cut only when it is one; its geometry is a flat slot', async () => {
    const s = await setup()
    await add(s, {})
    expect(s.op('line1')).not.toHaveProperty('cut')
    expect(lineOf(s).cut).toBeUndefined()
    expect(lineOf(s).cutter.kind).toBe('vBit')
    await update(s, { cut: true })
    expect(s.op('line1')).toMatchObject({ cut: true })
    expect(lineOf(s)).toMatchObject({ cut: true, cutter: { kind: 'flat', diameter: 6 } })
    await update(s, { cut: false })
    expect(s.op('line1')).not.toHaveProperty('cut')
  })

  it('the automatic tool follows the switch both ways; the largest flat that fits', async () => {
    const s = await setup(V_BIT, flat('3'), flat('6'))
    const itemOf = () => {
      const t = (s.op('line1') as { tool?: { snapshotId?: string } }).tool
      return s.d.doc.snapshots[t!.snapshotId!]!.libraryItemId
    }
    await add(s, {})
    await s.run('project.apply', {})
    expect(itemOf()).toBe(s.ids[0])
    await update(s, { cut: true })
    await s.run('project.apply', {})
    expect(itemOf()).toBe(s.ids[2])
    // a flat end mill also fits an engraving: it is still chosen afresh
    await update(s, { cut: false })
    await s.run('project.apply', {})
    expect(itemOf()).toBe(s.ids[0])
  })

  it('takes a tool that turns the tightest arc before a larger one', async () => {
    const s = await setup(flat('3'), flat('12'))
    await s.run('design.line.add', {
      partId: s.partId,
      paths: [{ arc: { start: ['20', '20'], through: ['22', '22'], end: ['24', '20'] } }],
      depth: '1',
      cut: true,
    })
    await s.run('project.apply', {})
    expect(lineOf(s).cutter).toEqual({ kind: 'flat', diameter: 3 })
  })

  it('keeps a tool picked by hand; a V-bit on a Cut does not fit', async () => {
    const s = await setup(V_BIT, flat('6'))
    await add(s, {})
    await s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId: 'line1',
      tool: { kind: 'specific', toolLibraryItemId: s.ids[0] },
    })
    await update(s, { cut: true })
    await s.run('project.apply', {})
    const { warnings } = expectOk(
      s.d.query('design.warning.list', { partId: s.partId }, uiSource()),
    ).value as {
      warnings: { code: string; params?: object }[]
    }
    expect(warnings.find((w) => w.code === 'dfm.toolUnfit')?.params).toMatchObject({
      rule: 'type',
      needs: 'lineCutTool',
    })
  })

  it('through is always a Cut and stays one with a depth; what is refused', async () => {
    const s = await setup()
    await add(s, { depth: 'through' })
    expect(s.op('line1')).toMatchObject({ cut: true, depth: 'through' })
    // `cut` is written on the geometry of a depth only: a through Line's is what it was
    expect(lineOf(s)).toMatchObject({ through: true })
    expect(lineOf(s).cut).toBeUndefined()
    const refused = async (args: object, code: Parameters<typeof s.fail>[2]) =>
      (
        await s.fail(
          'design.line.update',
          { partId: s.partId, operationId: 'line1', ...args },
          code,
        )
      ).issues.map((i) => i.rule)
    expect(await refused({ cut: false }, 'input.malformed')).toContain('lineThroughCut')
    expect(await refused({ depth: { min: '1', max: '2' } }, 'model.invariant')).toContain(
      'lineCutLevels',
    )
    await update(s, { depth: '3' })
    expect(s.op('line1')).toMatchObject({ cut: true })
    await update(s, { depth: 'through' })
    await update(s, { depth: '1', cut: false })
    expect(s.op('line1')).not.toHaveProperty('cut')
  })

  it('its pass reads Slot, an engraving Engraving', async () => {
    const s = await setup()
    await add(s, {})
    expect(passName('engrave', 'line', passVariant(s.part(), ['line1']))).toBe('Engraving')
    await update(s, { cut: true })
    expect(passName('engrave', 'line', passVariant(s.part(), ['line1']))).toBe('Slot')
  })
})
