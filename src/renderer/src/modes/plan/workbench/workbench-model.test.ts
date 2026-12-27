// The Plan workbench model (v0.7 PW5): canvas views, pass rows and stepping, the dock tab of a
// finding's field, and the 3D focus (toolpath of a segment, its box grown to the least size).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw5
import { describe, expect, it } from 'vitest'
import { translation } from '../../../../../core/geometry/model'
import { uiSource } from '../../../../../core/commands/testing'
import { opsOf, planSetup } from '../../../../../core/plan/plan.fixture'
import type { PassDTO } from '../../../../../core/plan/plan.dto'
import {
  toolpathBounds,
  toolpathOfSegment,
  type ToolpathLines,
} from '../../../viewport/toolpath-lines'
import {
  addablePassTypes,
  canvasKey,
  canvasViewOf,
  canvasViewsOf,
  dockSlotOfField,
  dockTabOfField,
  finishPatternArgs,
  focusedToolpath,
  otherCanvasView,
  passOfField,
  passRows,
  roughClearingKeys,
  roughPassArgs,
  roughPassValues,
  shareChoices,
  shownPass,
  stepPass,
  TOOLPATH_FOCUS_MIN_MM,
  toolpathBox,
  type PassRow,
} from './workbench-model'

const row = (id: string, type: PassRow['type'] = 'clear'): PassRow => ({
  id,
  type,
  enabled: true,
  targets: 1,
  targetIds: [id],
  overridden: [],
  toggles: true,
  removable: true,
})

/** Two toolpaths: segments 0–1 (a 10 mm line in X, then up) and 2 (a point-sized move). */
const lines: ToolpathLines = {
  positions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 0, 0, 10, 0, 5, 50, 50, -2, 50, 50, -2]),
  kind: new Uint8Array(3),
  role: new Uint8Array(3),
  segments: 3,
  starts: Uint32Array.from([0, 2]),
}

describe('FP1: the finish pattern of a facing', () => {
  const plan = (cls: string) =>
    ({
      design: { part: { stock: 'stock1' } },
      snapshots: [{ id: 'stock1', kind: 'stock', values: { material: { class: cls } } }],
    }) as unknown as Parameters<typeof finishPatternArgs>[0]
  const floor = (mm?: number) =>
    ({
      id: 'p1',
      type: 'floor',
      params: mm === undefined ? {} : { floorAllowance: { canonical: mm } },
    }) as unknown as PassDTO

  it('adds or switches on the floor pass; a leave out of the pattern’s range is dropped', () => {
    expect(finishPatternArgs(plan('aluminum'), undefined, 'crosshatch')).toEqual([
      { type: 'floor', enabled: true, params: { floorPattern: 'crosshatch' } },
    ])
    expect(finishPatternArgs(plan('aluminum'), floor(0.1), 'crosshatch')).toEqual([
      { id: 'p1', enabled: true, params: { floorPattern: 'crosshatch' } },
    ])
    expect(finishPatternArgs(plan('aluminum'), floor(0.5), 'crosshatch')).toEqual([
      { id: 'p1', enabled: true, params: { floorPattern: 'crosshatch', floorAllowance: null } },
    ])
  })

  it('Lines: one way in metal, else the clearing’s rows', () => {
    expect(finishPatternArgs(plan('aluminum'), floor(), 'lines')).toEqual([
      { id: 'p1', params: { floorPattern: 'oneWay' } },
    ])
    expect(finishPatternArgs(plan('hardwood'), floor(), 'lines')).toEqual([
      { id: 'p1', params: { floorPattern: null } },
    ])
  })

  it('Offset: a pocket’s own rings again', () => {
    expect(finishPatternArgs(plan('aluminum'), floor(), 'offset')).toEqual([
      { id: 'p1', params: { floorPattern: null } },
    ])
  })

  it('a finding of the floor pass is shown at its own slot', () => {
    const feeds = new Set(['stepover'])
    expect(dockSlotOfField('passes.floor.floorPattern', feeds)).toBe('passes.floor.pattern')
    expect(dockSlotOfField('passes.floor.stepover', feeds)).toBe('passes.floor.stepover')
    expect(dockSlotOfField('passes.floor.angle2', feeds)).toBe('strategy.angle2')
  })
})

describe('canvas views', () => {
  it('defaults to the Drawing (PW9); W swaps; one key per size class', () => {
    expect(canvasViewOf(undefined)).toBe('drawing')
    expect(canvasViewOf('3d')).toBe('3d')
    expect(canvasViewOf('simulation', 'narrow')).toBe('simulation')
    expect(canvasViewOf('nope')).toBe('drawing')
    expect(otherCanvasView('3d')).toBe('drawing')
    expect(otherCanvasView('drawing')).toBe('3d')
    expect(otherCanvasView('simulation')).toBe('3d')
    expect(canvasKey('narrow')).toBe('plan.canvas.narrow')
  })

  it('offers the split only extra wide, and opens on it there (PW10)', () => {
    expect(canvasViewsOf('wide')).toEqual(['drawing', 'simulation', '3d'])
    expect(canvasViewsOf('xwide')).toEqual(['drawing', 'simulation', '3d', 'split'])
    expect(canvasViewOf('split', 'wide')).toBe('drawing')
    expect(canvasViewOf(undefined, 'xwide')).toBe('split')
    expect(canvasViewOf('split', 'xwide')).toBe('split')
    expect(otherCanvasView('3d', 'xwide')).toBe('split')
    expect(otherCanvasView('split', 'xwide')).toBe('3d')
  })
})

describe('passes', () => {
  it('a pocket lists Clearing then Walls; the only cutting pass is locked, Walls toggles', async () => {
    const s = await planSetup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const plan = s.plan(planId)
    const pocket = opsOf(plan).find((o) => o.designOperationIds[0] === 'pocket1')!
    const rows = passRows(plan, pocket)
    expect(rows.map((r) => [r.type, r.toggles, r.removable])).toEqual([
      ['clear', false, false],
      ['walls', true, true],
    ])
    expect(passOfField(rows, 'pocket', 'strategy.finishAllowance')).toBe(rows[1]!.id)
    expect(passOfField(rows, 'pocket', 'feedRate')).toBeUndefined()
  })

  it('DF1359: a surface finish has its one pass, locked; a facing is offered no perlée', async () => {
    const s = await planSetup()
    await s.run('design.facing.add', { partId: s.partId, depth: '0.5 mm' })
    await s.run('design.surfaceFinish.add', { partId: s.partId, on: 'facing1.floor' })
    await s.run('project.apply', {})
    const plan = s.plan(await s.create({ machineLibraryItemId: s.machineId }))
    const of = (id: string) => opsOf(plan).find((o) => o.designOperationIds[0] === id)!
    expect(passRows(plan, of('finish1')).map((r) => [r.type, r.toggles, r.removable])).toEqual([
      ['perlee', false, false],
    ])
    expect(addablePassTypes(plan, of('finish1'))).toEqual([])
    const facing = addablePassTypes(plan, of('facing1'))
    expect(facing).toContain('raster')
    expect(facing).not.toContain('perlee')
  })

  it('UXP4: Share with offers no pass whose place the order rules refuse', async () => {
    const s = await planSetup()
    // a second pocket of the first one's size: the same tool, one setup
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '20',
        width: '12',
        cornerRadius: '4',
      },
      depth: '3',
      floorRadius: '2',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const plan = s.plan(planId)
    let offered = 0
    let refused = 0
    for (const op of opsOf(plan))
      for (const row of passRows(plan, op)) {
        if (row.targets > 1) continue
        const choices = new Set(shareChoices(plan, op, row).map((c) => c.passId))
        const others = plan.setups
          .find((x) => x.operations.some((o) => o.id === op.id))!
          .passes.filter((p) => p.type === row.type && p.id !== row.id)
        for (const p of others) {
          // the command itself is the judge of every offer
          const args = { planId, planOperationId: op.id, passes: [{ id: row.id, join: p.id }] }
          const ok = (await s.d.dispatch('plan.operation.update', args, uiSource())).isOk()
          expect([row.id, p.id, choices.has(p.id)]).toEqual([row.id, p.id, ok])
          if (ok) await s.undo()
          if (ok) offered++
          else refused++
        }
      }
    expect(offered).toBeGreaterThan(0)
    expect(refused).toBeGreaterThan(0)
  })

  it('shows the chosen pass while listed, else the first; [ and ] stop at the ends', () => {
    const rows = [row('a'), row('b', 'walls'), row('c', 'chamfer')]
    expect(shownPass(rows, 'b')?.id).toBe('b')
    expect(shownPass(rows, 'gone')?.id).toBe('a')
    expect(shownPass([], 'a')).toBeUndefined()
    expect(stepPass(rows, 'a', 1)).toBe('b')
    expect(stepPass(rows, 'c', 1)).toBe('c')
    expect(stepPass(rows, 'a', -1)).toBe('a')
    expect(stepPass(rows, undefined, 1)).toBe('a')
    expect(stepPass([], 'a', 1)).toBeUndefined()
  })

  it('a finding field shows the Passes, Feeds or Presets tab; the inspector keeps the rest', () => {
    const feeds = new Set(['feedRate', 'spindleSpeed'])
    expect(dockTabOfField('strategy.stepover', feeds)).toBe('passes')
    expect(dockTabOfField('feedRate', feeds)).toBe('feeds')
    expect(dockTabOfField('presetName', feeds)).toBe('presets')
    expect(dockTabOfField('tool', feeds)).toBeUndefined()
  })

  it('DF880: an own-tool pass’s field opens its pass: feeds on Feeds, tool and params on Passes', () => {
    const feeds = new Set(['feedRate', 'spindleSpeed'])
    expect(dockTabOfField('passes.slope.spindleSpeed', feeds)).toBe('feeds')
    expect(dockTabOfField('passes.rough.tool', feeds)).toBe('passes')
    expect(dockTabOfField('passes.crosshatch.depthMax', feeds)).toBe('passes')
    const rows = [row('cut'), row('slope-1', 'slope')]
    expect(passOfField(rows, 'pocket', 'passes.slope.feedRate')).toBe('slope-1')
    expect(passOfField(rows, 'pocket', 'passes.rough.feedRate')).toBeUndefined()
    // the slot in the pass's own groups (DecorFeeds' Feeds group, DecorPass's params)
    expect(dockSlotOfField('passes.slope.spindleSpeed', feeds)).toBe('spindleSpeed')
    expect(dockSlotOfField('passes.crosshatch.depthMax', feeds)).toBe('strategy.depthMax')
    // DF959: a pass's tool, apart from the operation's own (`tool`)
    expect(dockSlotOfField('passes.rough.tool', feeds)).toBe('passes.rough.tool')
    expect(dockSlotOfField('strategy.stepover', feeds)).toBe('strategy.stepover')
  })
})

describe('3D focus', () => {
  it('finds the toolpath of a segment and the selected operation’s index', () => {
    expect([0, 1, 2].map((i) => toolpathOfSegment(lines, i))).toEqual([0, 0, 1])
    expect(focusedToolpath(['a', 'b'], 'b')).toBe(1)
    expect(focusedToolpath(['a', 'b'], 'c')).toBe(-1)
    expect(focusedToolpath(['a', 'b'], null)).toBe(-1)
  })

  it('boxes a toolpath’s segments, grown to the least size about its centre', () => {
    expect(toolpathBounds(lines, 0)).toEqual({ min: [0, 0, 0], max: [10, 0, 5] })
    expect(toolpathBounds(lines, 2)).toBeUndefined()
    // measured once per lines (DF1501), and other lines on their own
    expect(toolpathBounds(lines, 0)).toBe(toolpathBounds(lines, 0))
    expect(toolpathBounds({ ...lines, positions: lines.positions.map((v) => v + 1) }, 0)).toEqual({
      min: [1, 1, 1],
      max: [11, 1, 6],
    })
    const box = toolpathBox(lines, 1)!
    for (let k = 0; k < 3; k++) expect(box.max[k]! - box.min[k]!).toBeCloseTo(TOOLPATH_FOCUS_MIN_MM)
    expect(box.min[0]! + box.max[0]!).toBeCloseTo(100)
    // a frame moves the box into the part frame
    const moved = toolpathBox(lines, 0, translation([100, 0, 0]))!
    expect(moved.min[0]).toBeGreaterThan(80)
    // an operation with a pass of its own tool is several toolpaths (DF1374)
    const [a, b] = [toolpathBounds(lines, 0)!, toolpathBounds(lines, 1)!]
    const both = toolpathBox(lines, [0, 1])!
    expect(both.min[0]! + both.max[0]!).toBeCloseTo(
      Math.min(a.min[0], b.min[0]) + Math.max(a.max[0], b.max[0]),
    )
    expect(both.max[0]).toBeGreaterThanOrEqual(b.max[0])
    expect(toolpathBox(lines, [])).toBeUndefined()
  })
})

describe('Roughing pass clearing fields (PW8)', () => {
  const pass = (targets: string[]): PassDTO =>
    ({
      id: 'r',
      type: 'rough',
      enabled: true,
      targets: targets.map((op) =>
        op === 'b' ? { op, overrides: { direction: 'conventional' } } : { op },
      ),
      params: { direction: 'climb', entry: 'ramp' },
    }) as unknown as PassDTO

  it('are the Clearing pass’s keys, the stock to leave apart', () => {
    expect(roughClearingKeys('pocket')).toEqual([
      'direction',
      'entry',
      'helixDiameter',
      'rampAngle',
      // PW13
      'helixAngle',
      'order',
      'cornerRadius',
      'clearing',
      'bothWays',
      'breakthrough',
    ])
    expect(roughClearingKeys('profile')).not.toContain('stockRadial')
  })

  it('read the pass’s values and the target’s own overrides', () => {
    expect(roughPassValues(pass(['a', 'b']), 'b')).toEqual({
      direction: 'conventional',
      entry: 'ramp',
    })
    expect(roughPassValues(pass(['a', 'b']), 'a')).toEqual({ direction: 'climb', entry: 'ramp' })
  })

  it('edit the pass’s params, or the target’s override on a shared pass', () => {
    expect(roughPassArgs(pass(['a']), 'a', { direction: 'conventional' })).toEqual([
      { id: 'r', params: { direction: 'conventional' } },
    ])
    // shared: overridable keys are the target's own, the corner radius pass-wide
    expect(roughPassArgs(pass(['a', 'b']), 'a', { entry: 'plunge', cornerRadius: '1' })).toEqual([
      { id: 'r', params: { cornerRadius: '1' }, override: { entry: 'plunge' } },
    ])
    // resetting an override the target has, nothing for one it hasn't
    expect(roughPassArgs(pass(['a', 'b']), 'b', { direction: null })).toEqual([
      { id: 'r', override: { direction: null } },
    ])
    expect(roughPassArgs(pass(['a', 'b']), 'a', { direction: null })).toEqual([])
  })
})
