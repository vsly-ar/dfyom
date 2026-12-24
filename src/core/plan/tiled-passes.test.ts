// @module-tag heavy
// DF1373: every pass kind on a tiled setup, read off the exported programs. A pass that adds an
// operation of its own (roughing, decorations, …) was cut in tile 1 alone; where the depth was
// within one stepdown nothing said so. Each kind of `PASS_TYPES` is here with what a tiled setup
// makes of it: cut in every tile, or a finding that names it. A new kind fails until it is added.
// Doc: docs/modes/tiling.md#model
import { describe, expect, it } from 'vitest'
import { len, libraryInput, machineValues } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import type { ToolpathCache } from '../toolpath/cache'
import { laserHead } from './laser-marks.fixture'
import { PASS_TYPES, type PassType } from './passes/model'
import { machiningDTO } from './passes/roughing'
import { Field, motions, rect, skinSheet, type SkinSheet } from './skin.fixture'
import { addVBit, zeroOf } from './tiling-oracle.testing'

const XS = [20, 100, 180]
const add = (s: SkinSheet, kind: string, args: object = {}) =>
  s.run(`design.${kind}.add`, { partId: s.partId, ...args })
const wide = (length = 160, width = 40) => ({
  ...rect([100, 60], length, width),
  cornerRadius: '6.5 mm',
})
const pocket = (s: SkinSheet, more: object = {}) =>
  add(s, 'pocket', { shape: wide(), depth: '2 mm', ...more })
const sloped = async (s: SkinSheet) => {
  await s.run('design.plane.set', { partId: s.partId, hinge: 'vMin', angle: '1°' })
  await pocket(s, { depth: '1 mm', slope: 'plane1' })
}
const outline = (s: SkinSheet, more: object = {}) =>
  s.outline([100, 60], 160, 80, { skin: undefined, ...more })
const holes = async (s: SkinSheet, args: object) => {
  for (const x of XS)
    await add(s, 'drilling', { center: [`${x} mm`, '60 mm'], depth: '4 mm', ...args })
}
const line = (s: SkinSheet) =>
  add(s, 'line', {
    paths: [{ segment: { start: ['20 mm', '60 mm'], end: ['180 mm', '60 mm'] } }],
    depth: '0.5 mm',
  })

interface Case {
  readonly name: string
  readonly design: (s: SkinSheet) => Promise<unknown>
  /** Pass entries of the operation of `of` (its design operation; default the first). */
  readonly passes?: readonly object[]
  readonly of?: string
  /** `Big 12` cuts the first entry. */
  readonly big?: boolean
  /** The far side of its slot lies in waste past the tiles’ reach: said, and left (x < 14, > 186). */
  readonly beyond?: boolean
  /** What a tiled setup says instead of cutting it. */
  readonly said?: { readonly rule: string; readonly refused: boolean }
}
const decor = (type: PassType): Case[] => [
  { name: 'a pocket’s floor', design: pocket, passes: [{ type }] },
]
const rough = { passes: [{ type: 'rough' }], big: true }
const swept = (finish: object): Case[] => [
  {
    name: 'a pocket’s floor',
    design: async (s) => {
      await pocket(s)
      await add(s, 'surfaceFinish', { on: 'pocket1.floor', ...finish })
    },
  },
]
const LASERED = { rule: 'tiled', refused: true }

const KINDS: { readonly [K in PassType]: readonly Case[] } = {
  rough: [
    // within one stepdown the export's material check has nothing to say
    { name: 'a shallow pocket', design: (s) => pocket(s, { depth: '1 mm' }), ...rough },
    { name: 'a deep pocket', design: (s) => pocket(s, { depth: '4 mm' }), ...rough },
    { name: 'a sloped pocket', design: sloped, ...rough },
    {
      name: 'an outside profile',
      design: (s) => outline(s, { slotWidth: '16 mm' }),
      beyond: true,
      ...rough,
    },
    {
      name: 'an inside profile',
      design: (s) => outline(s, { slotWidth: '16 mm', side: 'inside' }),
      ...rough,
    },
    {
      name: 'a wide bevel',
      design: async (s) => {
        await pocket(s, { depth: '4 mm' })
        await add(s, 'chamfer', { edgeOf: 'pocket1', width: '3 mm' })
      },
      of: 'chamfer1',
      ...rough,
    },
    {
      name: 'hex recesses',
      design: async (s) => {
        for (const x of XS)
          await add(s, 'hole', { center: [`${x} mm`, '60 mm'], fastener: 'M5', type: 'hexRecess' })
      },
    },
  ],
  clear: [{ name: 'a pocket', design: pocket }],
  walls: [
    { name: 'a pocket', design: pocket, passes: [{ type: 'walls', params: { springPass: 'on' } }] },
    {
      name: 'bores',
      design: (s) => holes(s, { diameter: '10 mm', bottom: 'flat' }),
      passes: [{ type: 'walls' }],
    },
  ],
  floor: [
    { name: 'a pocket', design: pocket, passes: [{ type: 'floor' }] },
    {
      name: 'a facing',
      design: (s) => add(s, 'facing', { depth: '1 mm' }),
      passes: [{ type: 'floor' }],
    },
    {
      name: 'a facing, with a tool of its own',
      design: (s) => add(s, 'facing', { depth: '1 mm' }),
      passes: [{ type: 'floor' }],
      big: true,
      said: { rule: 'floorTool', refused: true },
    },
  ],
  profile: [
    {
      name: 'with tabs',
      design: (s) => outline(s, { tabs: { count: '6', width: '6 mm', thickness: '2 mm' } }),
    },
  ],
  drill: [
    {
      name: 'holes',
      design: (s) => holes(s, { diameter: '5 mm', bottom: 'drillPoint' }),
      passes: [
        { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
      ],
    },
  ],
  chamfer: [
    {
      name: 'a pocket’s edge',
      design: async (s) => {
        await pocket(s)
        await add(s, 'chamfer', { edgeOf: 'pocket1', width: '1 mm' })
      },
    },
  ],
  engrave: [{ name: 'a line', design: line }],
  // (a tile's own aid: it belongs to the tile that cuts it, the last one has none)
  mark: [],
  texture: decor('texture'),
  raster: decor('raster'),
  crosshatch: decor('crosshatch'),
  spiral: decor('spiral'),
  radial: decor('radial'),
  flute: decor('flute'),
  perlee: swept({}),
  brush: swept({ finish: { kind: 'brushed' } }),
  slope: [{ name: 'a sloped pocket', design: sloped, passes: [{ type: 'slope' }] }],
  skin: [
    {
      name: 'a profile',
      design: (s) => s.outline([100, 60], 160, 80),
      said: { rule: 'skinByHand', refused: false },
    },
  ],
  // refused by name as every laser pass is (`laser-marks.ts`)
  laserMark: [],
  laserLine: [
    {
      name: 'a line',
      design: line,
      passes: [{ type: 'laserLine', params: { laserPreset: 'Marks' } }],
      said: LASERED,
    },
  ],
  laserFill: [
    {
      name: 'beside a cut',
      design: pocket,
      passes: [{ type: 'laserFill', params: { laserPreset: 'Marks', lineInterval: '4' } }],
      said: LASERED,
    },
  ],
}

/** The case planned as one setup on a machine of `travel` (mm in X). */
async function sheet(c: Case, travel = '120') {
  const s = await skinSheet()
  await addVBit(s)
  const tool = async (name: string, type: string, diameter: string, more: object = {}) =>
    (
      (await s.run('library.tool.add', {
        values: {
          name,
          type,
          diameter: `${diameter} mm`,
          fluteLength: '20 mm',
          overallLength: '60 mm',
          ...(type === 'brush' ? {} : { fluteCount: '2', toolMaterial: 'carbide' }),
          ...more,
        },
      })) as { id: string }
    ).id
  await tool('Ball 6', 'ballEndMill', '6')
  await tool('Drill 5', 'drill', '5', { pointAngle: '118°' })
  await tool('Brush 12', 'brush', '12', {
    shankDiameter: '6 mm',
    maxSpeed: '4000 rpm',
    wire: 'stainless',
    wireDiameter: '0.1 mm',
  })
  const big = c.big === true ? await tool('Big 12', 'flatEndMill', '12') : undefined
  await c.design(s)
  const { kind: _k, ...machine } = machineValues()
  const { id } = (await s.run('library.machine.add', {
    values: libraryInput({
      ...machine,
      travel: { x: len(travel), y: len('300'), z: len('100') },
      laser: laserHead(),
    }),
  })) as { id: string }
  await s.planIt({ machineLibraryItemId: id })
  const setup = s.plan(s.planId).setups[0]!
  const of = setup.operations.find(
    (o) => c.of === undefined || o.designOperationIds.includes(c.of),
  )!
  if (c.passes !== undefined)
    await s.run('plan.operation.update', {
      planId: s.planId,
      planOperationId: of.id,
      stickout: '30 mm',
      passes: c.passes.map((p, i) => (i === 0 && big !== undefined ? { ...p, tool: big } : p)),
    })
  return s
}
const tile = (s: SkinSheet) =>
  s.run('plan.setup.update', {
    planId: s.planId,
    setupId: s.plan(s.planId).setups[0]!.id,
    tiling: { overlap: '50 mm' },
  })
const exported = (s: SkinSheet, setupId: string) =>
  exportPlan(s.d.doc, s.planId, s.services as never, { setupId })

/** The machining view's operations cut in each setup: the stored one's id and the passes under it. */
function cutIn(s: SkinSheet): string[][] {
  const cache = (s.services as { toolpaths: ToolpathCache }).toolpaths
  return machiningDTO(s.plan(s.planId)).setups.map((setup) =>
    setup.operations.flatMap((o) => {
      const tp = o.source === 'aid' ? undefined : cache.last(s.planId, o.id)
      const cuts = tp?.toolpath.passes.some((p) => p.moves.some((m) => m.kind !== 'rapid'))
      return cuts === true ? [o.tileOf ?? o.id] : []
    }),
  )
}
/** The sheet after every setup's program, each tool a flat one of its Ø (a V-bit its point). */
async function left(s: SkinSheet): Promise<Field> {
  const field = new Field()
  const plan = s.plan(s.planId)
  for (const setup of plan.setups) {
    const { lines } = await s.program({ setupId: setup.id })
    const [zx, zy] = zeroOf(plan, setup)
    let radius = 0
    let from = 0
    for (const m of motions(lines)) {
      for (; from <= m.line; from++) {
        const t = /^\(DFYOM TOOL CHANGE \d+: (.*?), ([\d.]+) mm /.exec(lines[from]!)
        if (t !== null) radius = /^(V-bit|Ball)/.test(t[1]!) ? 0.5 : Number(t[2]) / 2
      }
      if (!m.rapid)
        for (const [x, y, z] of m.points)
          field.under(x + zx, y + zy, radius, (k) => {
            field.z[k] = Math.min(field.z[k]!, z)
          })
    }
  }
  return field
}

const cases = PASS_TYPES.flatMap((type) =>
  (KINDS[type] ?? []).map((c) => [type, c.name, c] as const),
)

describe('every pass kind on a tiled setup (DF1373)', () => {
  it('none is missing here', () => {
    expect(Object.keys(KINDS).sort()).toEqual([...PASS_TYPES].sort())
  })

  it.each(cases.filter(([, , c]) => c.said === undefined))(
    '%s, %s: cut in every tile, as in one setup',
    async (_, __, c) => {
      const large = await sheet(c, '300')
      const one = await left(large)
      const [whole] = cutIn(large)
      const s = await sheet(c)
      await tile(s)
      const setups = s.plan(s.planId).setups
      expect(setups.length).toBeGreaterThan(1)
      const tiled = await left(s)
      const cut = cutIn(s)
      // hex recesses are an operation each: together the tiles cut what the one setup does
      expect([...new Set(cut.flat())].sort()).toEqual([...whole!].sort())
      if (c.name !== 'hex recesses')
        for (const ops of cut) expect([...ops].sort()).toEqual([...whole!].sort())
      // and what is left is the same: no part of a floor, wall or bevel stands
      let higher = 0
      for (const [k, z] of tiled.z.entries()) {
        const x = (k % tiled.nx) * tiled.cell
        if (c.beyond === true && (x < 14 || x > 186)) continue
        if (z > one.z[k]! + 0.05) higher++
      }
      if (c.beyond === true) expect(s.findings().map((f) => f.rule)).toContain('unreached')
      expect(higher).toBeLessThan(40)
    },
  )

  it.each(cases.flatMap(([t, n, c]) => (c.said === undefined ? [] : [[t, n, c, c.said] as const])))(
    '%s, %s: said by name',
    async (_, __, c, said) => {
      const s = await sheet(c)
      await tile(s)
      expect(s.findings().map((f) => f.rule)).toContain(said.rule)
      for (const { id } of s.plan(s.planId).setups)
        expect((await exported(s, id)).isErr()).toBe(said.refused)
    },
  )
})
