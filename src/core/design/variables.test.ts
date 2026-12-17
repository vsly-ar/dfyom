// Project variables (FR7): the acceptance (`wall` 3 → 4 mm updates a pocket, a hole feature and a
// shape in one undo step; a rename leaves every plan up to date), changing a variable equals
// typing its value everywhere, rename round trip, cycles and unknown names, delete while used,
// name rules, a value that breaks a field, tolerances (FR1: not written in the field), plain
// numbers, plans' own copy, and every place that builds a design resolver passes the variables.
// Spec: docs/modes/variables.md, docs/plans/proposal-fits-and-repeats.md#4-project-variables
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { designChanged, planStale } from '../plan/snapshot'
import type { PlanDTO } from '../plan/plan.dto'
import { Quantity } from '../quantity/quantity'
import { writtenTolerance } from './cut-size'
import { designSetup, type DesignSetup } from './design.fixture'
import type { ShapeDTO } from './shape.dto'
import { nameRefusal, renameInSource } from './variables'

const region2d = nodeRegion2d()
const ui = uiSource()
const setup = (units: 'mm' | 'inch' = 'mm') => designSetup({ services: { region2d }, units })

const exact = (q: unknown) => {
  const e = (q as { exact: { num: string; den: string } }).exact
  return Number(e.num) / Number(e.den)
}
const field = (s: DesignSetup, id: string, path: string): unknown => {
  let v: unknown = s.op(id)
  for (const k of path.split('.')) v = (v as Record<string, unknown>)[k]
  return v
}
const feature = (s: DesignSetup, id: string) =>
  s.part().features!.find((f) => f.id === id) as Record<string, unknown>
const shapeItem = (s: DesignSetup) =>
  (s.part().shapes as ShapeDTO[])[0]!.items[0] as unknown as Record<string, unknown>
const setVar = (s: DesignSetup, args: object) => s.run('project.variable.set', args)
const list = (s: DesignSetup) =>
  expectOk(s.d.query('project.variable.list', {}, ui)).value as {
    variables: { name: string; value: string; kind: string; exact: number; uses: string[] }[]
  }

/** A pocket, a blind counterbore hole and a named shape whose sizes come from `wall`. */
async function enclosure(s: DesignSetup, wall: (f: string) => string) {
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center: ['30', '30'], length: '30', width: '20' },
    depth: wall('wall'),
  })
  // a second pocket on the first one's floor, deeper by `wall`: depends through a surface too
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'pocket1.floor',
    shape: { kind: 'rectangle', center: ['30', '30'], length: '10', width: '10' },
    depth: wall('wall / 2'),
  })
  await s.run('design.hole.add', {
    partId: s.partId,
    center: ['80', '30'],
    fastener: 'M3',
    type: 'counterbore',
    bottom: 'flat',
    depth: wall('wall * 3'),
  })
  await s.run('design.shape.add', {
    partId: s.partId,
    items: [{ kind: 'rectangle', center: ['0', '0'], length: '40', width: wall('20 + wall') }],
  })
}

describe('project.variable.set (FR7 acceptance)', () => {
  it('wall 3 → 4 mm updates a pocket, a hole feature and a shape in one undo step', async () => {
    const s = await setup()
    await setVar(s, { name: 'wall', value: '3 mm' })
    await enclosure(s, (f) => f)
    expect(exact(field(s, 'pocket1', 'depth'))).toBe(3)
    expect(exact(feature(s, 'hole1')['depth'])).toBe(9)
    const drill = exact(field(s, 'hole1_drill', 'depth'))
    const before = s.d.doc
    const out = (await setVar(s, { name: 'wall', value: '4 mm' })) as { uses: number }
    expect(out.uses).toBe(4)
    expect(field(s, 'pocket1', 'depth')).toMatchObject({ source: 'wall' })
    expect(exact(field(s, 'pocket1', 'depth'))).toBe(4)
    expect(exact(field(s, 'pocket2', 'depth'))).toBe(2)
    expect(exact(feature(s, 'hole1')['depth'])).toBe(12)
    // the owned operations follow their feature (expanded again)
    expect(exact(field(s, 'hole1_drill', 'depth'))).toBeCloseTo(drill + 3, 9)
    expect(exact(shapeItem(s)['width'])).toBe(24)
    // one undo step takes all of it back
    await s.undo()
    expect(s.d.doc).toEqual(before)
    expect(exact(shapeItem(s)['width'])).toBe(23)
  })

  it('changing a variable equals typing its value in every field', async () => {
    const a = await setup()
    await setVar(a, { name: 'wall', value: '3 mm' })
    await enclosure(a, (f) => f)
    await setVar(a, { name: 'wall', value: '4.5 mm' })
    const b = await setup()
    // the same formulas with the value typed in
    await enclosure(b, (f) => f.replaceAll('wall', '(4.5 mm)'))
    const values = (s: DesignSetup) => ({
      p1: Quantity.fromDTO(field(s, 'pocket1', 'depth') as never).unwrap(),
      p2: Quantity.fromDTO(field(s, 'pocket2', 'depth') as never).unwrap(),
      hole: Quantity.fromDTO(feature(s, 'hole1')['depth'] as never).unwrap(),
      drill: Quantity.fromDTO(field(s, 'hole1_drill', 'depth') as never).unwrap(),
      shape: Quantity.fromDTO(shapeItem(s)['width'] as never).unwrap(),
    })
    const va = values(a)
    const vb = values(b)
    for (const k of Object.keys(va) as (keyof typeof va)[])
      expect(va[k].equals(vb[k]), `${k}: ${va[k].canonical} vs ${vb[k].canonical}`).toBe(true)
  })

  it('a rename rewrites every formula, keeps every value and leaves plans up to date', async () => {
    const s = await setup()
    await setVar(s, { name: 'wall', value: '3 mm' })
    await setVar(s, { name: 'lid_gap', value: 'wall / 10' })
    await enclosure(s, (f) => f)
    const { planId } = (await s.run('plan.create', { partId: s.partId })) as { planId: string }
    const plan = () => s.d.doc.plans[planId] as PlanDTO
    expect(plan().design.variables?.map((v) => v.name)).toEqual(['wall', 'lid_gap'])
    const before = s.d.doc
    await setVar(s, { name: 'wall', rename: 'wall_t' })
    expect(field(s, 'pocket1', 'depth')).toMatchObject({ source: 'wall_t' })
    expect(field(s, 'pocket2', 'depth')).toMatchObject({ source: 'wall_t / 2' })
    expect(feature(s, 'hole1')['depth']).toMatchObject({ source: 'wall_t * 3' })
    expect(shapeItem(s)['width']).toMatchObject({ source: '20 + wall_t' })
    expect(s.d.doc.variables?.find((v) => v.name === 'lid_gap')?.value.source).toBe('wall_t / 10')
    expect(exact(field(s, 'pocket1', 'depth'))).toBe(3)
    // the plan keeps its own copy and is not out of date
    expect(designChanged(plan(), s.d.doc)).toBe(false)
    expect(planStale(plan(), s.d.doc, undefined).operations).toEqual([])
    expect(plan().design.variables?.map((v) => v.name)).toEqual(['wall', 'lid_gap'])
    // round trip
    await setVar(s, { name: 'wall_t', rename: 'wall' })
    expect(s.part()).toEqual(before.parts[s.partId])
    await s.undo()
    await s.undo()
    expect(s.d.doc).toEqual(before)
  })

  it('a value that breaks a field changes nothing and names the field', async () => {
    const s = await setup() // stock 20 thick
    await setVar(s, { name: 'wall', value: '3 mm' })
    await enclosure(s, (f) => f)
    const before = s.d.doc
    const e = await s.fail('project.variable.set', { name: 'wall', value: '-2' }, 'model.invariant')
    // the first field it breaks, named with its part (the hole's depth, then the pocket's)
    expect(e.issues[0]?.path.slice(0, 4)).toEqual(['parts', s.partId, 'features', 'hole1'])
    expect(e.message).toMatch(/hole1/)
    expect(s.d.doc).toBe(before)
  })
})

describe('refusals', () => {
  it('a cycle is refused with its chain', async () => {
    const s = await setup()
    await setVar(s, { name: 'a', value: '2 mm' })
    await setVar(s, { name: 'b', value: 'a + 1 mm' })
    const e = await s.fail(
      'project.variable.set',
      { name: 'a', value: 'b * 2' },
      'expression.cycle',
    )
    expect(e.message).toContain('→')
    expect(e.issues[0]?.params?.['cycle']).toEqual(expect.arrayContaining(['a', 'b']))
    const self = await s.fail(
      'project.variable.set',
      { name: 'c', value: 'c + 1' },
      'expression.reference',
    )
    expect(self.issues[0]).toMatchObject({ path: ['value'], rule: 'unknownReference' })
  })

  it('unknown names are refused in fields and values', async () => {
    const s = await setup()
    const e = await s.fail(
      'design.pocket.add',
      {
        partId: s.partId,
        shape: { kind: 'rectangle', center: ['30', '30'], length: '10', width: '10' },
        depth: 'wal',
      },
      'expression.reference',
    )
    expect(e.issues[0]).toMatchObject({ rule: 'unknownReference', params: { name: 'wal' } })
    const v = await s.fail(
      'project.variable.set',
      { name: 'x', value: 'y + 1' },
      'expression.reference',
    )
    expect(v.issues[0]).toMatchObject({ path: ['value'], rule: 'unknownReference' })
    // a variable sees no surface
    const surf = await s.fail(
      'project.variable.set',
      { name: 'x', value: 'stock.top.z - 1' },
      'expression.reference',
    )
    expect(surf.issues[0]).toMatchObject({ rule: 'variableSurface' })
  })

  it('names: letter first, ≤ 32, not a unit or reserved word, unique ignoring case', async () => {
    expect(nameRefusal('wall_2')).toBeUndefined()
    expect(nameRefusal('2wall')?.rule).toBe('variableName')
    expect(nameRefusal('_x')?.rule).toBe('variableName')
    expect(nameRefusal('a'.repeat(33))?.rule).toBe('length')
    expect(nameRefusal('MM')?.rule).toBe('unitName')
    expect(nameRefusal('inch')?.rule).toBe('unitName')
    expect(nameRefusal('Stock')?.rule).toBe('reservedName')
    const s = await setup()
    await setVar(s, { name: 'wall', value: '3' })
    // a name finds its variable ignoring case
    await setVar(s, { name: 'WALL', value: '4' })
    expect(s.d.doc.variables).toMatchObject([{ name: 'wall', value: { source: '4' } }])
    const none = await s.fail('project.variable.set', { name: 'x', rename: 'y' }, 'input.malformed')
    expect(none.issues[0]?.rule).toBe('unknownVariable')
    await setVar(s, { name: 'gap', value: '1' })
    const clash = await s.fail(
      'project.variable.set',
      { name: 'gap', rename: 'Wall' },
      'input.malformed',
    )
    expect(clash.issues[0]).toMatchObject({ path: ['rename'], rule: 'duplicateName' })
  })

  it('a delete is refused while used, with the users', async () => {
    const s = await setup()
    await setVar(s, { name: 'wall', value: '3 mm' })
    await setVar(s, { name: 'gap', value: 'wall / 10' })
    await enclosure(s, (f) => f)
    const e = await s.fail(
      'project.variable.set',
      { name: 'wall', value: null },
      'design.referenced',
    )
    const users = e.issues[0]?.params?.['users'] as string[]
    expect(users).toEqual(
      expect.arrayContaining([
        `parts.${s.partId}.operations.pocket1.depth`,
        `parts.${s.partId}.features.hole1.depth`,
        `parts.${s.partId}.shapes.shape1.items.0.width`,
        'variables.gap',
      ]),
    )
    expect(list(s).variables.find((v) => v.name === 'wall')?.uses).toHaveLength(5)
    await setVar(s, { name: 'gap', value: null })
    expect(s.d.doc.variables?.map((v) => v.name)).toEqual(['wall'])
  })

  it('a rename that makes another variable’s formula too long is refused, nothing changes', async () => {
    const s = await setup()
    await setVar(s, { name: 'a', value: '1' })
    const long = Array.from({ length: 128 }, () => 'a').join('+')
    await setVar(s, { name: 'b', value: long })
    const before = s.d.doc.variables
    const e = await s.fail('project.variable.set', { name: 'a', rename: 'abc' }, 'model.invariant')
    expect(e.issues[0]).toMatchObject({ path: ['variables', 'b', 'value'], rule: 'maxLength' })
    expect(s.d.doc.variables).toEqual(before)
  })
})

describe('values', () => {
  it('a plain number reads as typed: the field’s unit (mm or inch), counts too', async () => {
    const mm = await setup()
    await setVar(mm, { name: 'n', value: '3' })
    expect(list(mm).variables[0]).toMatchObject({ kind: 'scalar', exact: 3 })
    await mm.run('design.pocket.add', {
      partId: mm.partId,
      shape: { kind: 'rectangle', center: ['30', '30'], length: '10', width: '10' },
      depth: 'n',
    })
    expect(exact(field(mm, 'pocket1', 'depth'))).toBe(3)
    const inch = await setup('inch')
    await setVar(inch, { name: 'n', value: '1/4' })
    await inch.run('design.pocket.add', {
      partId: inch.partId,
      shape: { kind: 'rectangle', center: ['1', '1'], length: '1', width: '1' },
      depth: 'n',
    })
    expect(exact(field(inch, 'pocket1', 'depth'))).toBeCloseTo(6.35, 12)
    // a length variable stays a length in a count field: refused there
    await setVar(mm, { name: 'wt', value: '3 mm' })
    await mm.fail(
      'design.profile.add',
      {
        partId: mm.partId,
        shape: { kind: 'rectangle', center: ['50', '30'], length: '60', width: '40' },
        tabs: { count: 'wt' },
      },
      'expression.dimension',
    )
  })

  it('a tolerance spreads like any other but is not written in the field (FR1)', async () => {
    const s = await setup()
    await setVar(s, { name: 'bore', value: '22 +0.02/+0.01' })
    // a bare number with limits is a plain number: in a length field it reads as 22 mm
    expect(list(s).variables[0]).toMatchObject({ kind: 'scalar', exact: 22 })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'circle', center: ['30', '30'], diameter: 'bore' },
      depth: '5',
    })
    const d = Quantity.fromDTO(field(s, 'pocket1', 'shape.diameter') as never).unwrap()
    expect(d.tolerance.isSome()).toBe(true)
    expect(writtenTolerance(d)).toBeUndefined()
    // written in the field: a trailing tolerance is
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket1',
      shape: { kind: 'circle', center: ['30', '30'], diameter: 'bore +0.02/+0.01' },
    })
    const w = Quantity.fromDTO(field(s, 'pocket1', 'shape.diameter') as never).unwrap()
    expect(writtenTolerance(w)).toBeDefined()
  })

  it('a plan-only edit evaluates against the plan’s own copy', async () => {
    const s = await setup()
    await setVar(s, { name: 'wall', value: '3 mm' })
    await enclosure(s, (f) => f)
    const { planId } = (await s.run('plan.create', { partId: s.partId })) as { planId: string }
    await s.run('plan.status.set', { planId, status: 'settledDesign' })
    await setVar(s, { name: 'wall', value: '5 mm' })
    await s.run('plan.design.operation.update', {
      planId,
      operationId: 'pocket1',
      depth: 'wall + 1',
    })
    const part = (s.d.doc.plans[planId] as PlanDTO).design.part
    const depth = (id: string) =>
      exact((part.operations.find((o) => o.id === id) as unknown as { depth: unknown }).depth)
    expect(depth('pocket1')).toBe(4)
    expect(depth('pocket2')).toBe(1.5)
  })
})

describe('renameInSource', () => {
  it('renames whole references only', () => {
    const ctx = { kind: 'length' as const, defaultUnit: 'mm' as const }
    expect(renameInSource('wall + wall2 - wall/2', ctx, 'wall', 't')).toBe('t + wall2 - t/2')
    expect(renameInSource('pocket1.floor.z - wall', ctx, 'wall', 't')).toBe('pocket1.floor.z - t')
    expect(renameInSource('3 mm', ctx, 'wall', 't')).toBeUndefined()
  })
})

describe('every design resolver passes the variables (lint)', () => {
  interface NodeProcess {
    getBuiltinModule(id: 'node:fs'): {
      readdirSync(p: URL, o: { recursive: true }): string[]
      readFileSync(p: URL, e: 'utf8'): string
    }
  }
  const fs = (globalThis as unknown as { process: NodeProcess }).process.getBuiltinModule('node:fs')
  it('no `.resolver(<index>)` with one argument in src/core or the renderer', () => {
    const offenders: string[] = []
    for (const root of ['../', '../../renderer/src/']) {
      const dir = new URL(root, import.meta.url)
      for (const f of fs.readdirSync(dir, { recursive: true })) {
        if (!/\.tsx?$/.test(f) || f.endsWith('variables.test.ts')) continue
        const text = fs.readFileSync(new URL(f, dir), 'utf8')
        for (const m of text.matchAll(/\.resolver\(([^()]*(?:\([^()]*\))?[^()]*)\)/g))
          if (!m[1]!.includes(',')) offenders.push(`${f}: ${m[0]}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
