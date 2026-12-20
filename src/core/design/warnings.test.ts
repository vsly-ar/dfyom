import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createDispatcher } from '../commands/dispatcher'
import { inProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeClock, fakeIds, uiSource } from '../commands/testing'
import type { DfmWarning } from '../geometry/model'
import { Library } from '../library/library'
import { parseValues } from '../library/library-item'
import { deg, flatEndMillValues, len, libraryInput, stockValues } from '../library/library.fixture'
import { createMemoryLibraryStorage } from '../library/memory-storage'
import type { ToolType } from '../library/tool.dto'
import { designSetup, type DesignSetup } from './design.fixture'
import { DfmWarningSchema, framelessOffcuts, libraryTools, namedMessages } from './warnings'

const ui = uiSource()

/** Tool values for `library.tool.add` (no presets). */
function toolValues(type: ToolType, diameter: string, extra: object = {}) {
  const { kind: _kind, presets: _presets, ...base } = flatEndMillValues()
  return {
    ...base,
    name: `${type} ${diameter}`,
    type,
    diameter: len(diameter),
    ...(type === 'drill' && { pointAngle: deg('118') }),
    ...extra,
  }
}

const addTool = (s: DesignSetup, type: ToolType, diameter: string, extra: object = {}) =>
  s.run('library.tool.add', { values: libraryInput(toolValues(type, diameter, extra)) })

const warningList = (s: DesignSetup, partId = s.partId) =>
  expectOk(s.d.query('design.warning.list', { partId }, ui)).value as { warnings: DfmWarning[] }

const codes = (ws: readonly DfmWarning[]) => ws.map((w) => `${w.operation} ${w.code}`)

const sharpPocket = {
  shape: { kind: 'rectangle', center: ['50', '30'], length: '40', width: '20', cornerRadius: '0' },
  depth: '5',
}

describe('libraryTools: library items → DfmTool (mm)', () => {
  it('converts every readable tool to mm, keeps the bull-nose radius, skips other kinds', async () => {
    const lib = expectOk(
      await Library.open(
        createMemoryLibraryStorage([
          { kind: 'tool', id: 'broken', content: { id: 'broken', revision: 1, kind: 'tool' } },
        ]),
      ),
    )
    const add = async (values: object, id: string) =>
      expectOk(
        await lib.add(expectOk(parseValues(values, 'test')), {
          id,
          updatedAt: '2026-11-17T10:00:00.000Z',
        }),
      )
    const tool = (...a: Parameters<typeof toolValues>) => ({ kind: 'tool', ...toolValues(...a) })
    await add(tool('flatEndMill', '1/4 in'), 'flat')
    await add(tool('bullNoseEndMill', '10', { cornerRadius: len('1') }), 'bull')
    await add(tool('ballEndMill', '6'), 'ball')
    await add(tool('drill', '5'), 'drill')
    await add(stockValues(), 'stock')
    expect(lib.list('tool').errors.map((e) => e.id)).toEqual(['broken'])
    expect(libraryTools(lib)).toEqual([
      // reach: the max stickout, 50 mm overall less 3 × Ø (DF945)
      { type: 'flatEndMill', diameter: 6.35, reach: expect.closeTo(30.95, 9), fluteLength: 20 },
      { type: 'bullNoseEndMill', diameter: 10, cornerRadius: 1, reach: 20, fluteLength: 20 },
      { type: 'ballEndMill', diameter: 6, reach: 32, fluteLength: 20 },
      { type: 'drill', diameter: 5, reach: 35, fluteLength: 20 },
    ])
  })
})

describe('design.warning.list', () => {
  it('returns the parameter warnings of the document; with an empty library only geometric ones', async () => {
    const s = await designSetup()
    expect(warningList(s)).toEqual({ warnings: [], construction: [], evaluation: 'pending' })
    await s.run('design.facing.add', { partId: s.partId, depth: '4' })
    await s.run('design.pocket.add', { partId: s.partId, ...sharpPocket })
    const { warnings } = warningList(s)
    // a sharp corner: no tool at all fits the pocket (DF52)
    expect(codes(warnings)).toEqual([
      'facing1 dfm.facingDeep',
      'pocket1 dfm.cornerSharp',
      'pocket1 dfm.noFittingTool',
    ])
    expect(warnings[2]).toEqual({
      code: 'dfm.noFittingTool',
      severity: 'warning',
      message:
        'Pocket 1 (pocket1): no tool fits, not even the 1 mm flat end mill: cornerRadius 0 mm < tool radius 0.5 mm: round the sharp inside corners (roundInside on design_shape_import, or a corner radius on the shape) or choose a tool (design_operation_tool_set; the corners keep its radius)',
      operation: 'pocket1',
      parameter: 'tool',
      params: {
        cornerRadius: 0,
        toolRadius: 0.5,
        rule: 'cornerRadius',
        tool: '1 mm flat end mill',
      },
      suggestion: { relation: 'atLeast', value: 0.5 },
    })
    expect(warnings[1]).toEqual({
      code: 'dfm.cornerSharp',
      severity: 'warning',
      message: 'Pocket 1 (pocket1): a sharp inside corner cannot be cut by a round tool',
      operation: 'pocket1',
      parameter: 'shape.cornerRadius',
      params: { cornerRadius: 0 },
    })
    for (const w of warnings) expect(DfmWarningSchema.parse(w)).toEqual(w)
  })

  it('is computed fresh: a library edit changes the warnings without a document change', async () => {
    const s = await designSetup()
    await s.run('design.drilling.add', { partId: s.partId, center: ['20', '20'], diameter: '6' })
    expect(warningList(s).warnings).toEqual([])
    const revision = s.d.revision
    await addTool(s, 'flatEndMill', '8')
    // no drill of Ø6 and no end mill smaller than it
    expect(codes(warningList(s).warnings)).toEqual(['drill1 dfm.holeNoTool'])
    // flutes longer than the 20 mm through hole (DF89)
    await addTool(s, 'drill', '6', { fluteLength: len('25') })
    expect(warningList(s).warnings).toEqual([])
    expect(s.d.revision).toBe(revision)
  })

  it('uses the project unit system for the unit-dependent thresholds', async () => {
    // 0.12" = 3.048 mm: over the metric 3 mm, under the inch 1/8" limit
    const metric = await designSetup()
    await metric.run('design.facing.add', { partId: metric.partId, depth: '3.048' })
    expect(codes(warningList(metric).warnings)).toEqual(['facing1 dfm.facingDeep'])
    const inch = await designSetup({ units: 'inch' })
    await inch.run('design.facing.add', { partId: inch.partId, depth: '0.12' })
    expect(warningList(inch).warnings).toEqual([])
  })

  it('fails for an unknown part (input.malformed) and without a library service', async () => {
    const s = await designSetup()
    const unknown = expectErrCode(
      s.d.query('design.warning.list', { partId: 'part-x' }, ui),
      'input.malformed',
    )
    expect(unknown.issues[0]?.rule).toBe('unknownPart')
    const noLibrary = createDispatcher({
      registry: expectOk(createAppRegistry()),
      doc: s.d.doc,
      ids: fakeIds(),
      clock: fakeClock(0),
      services: { workers: inProcessWorkers },
    })
    expectErrCode(
      noLibrary.query('design.warning.list', { partId: s.partId }, ui),
      'internal.unexpected',
    )
  })
})

describe('design command results carry the warnings of the edited part', () => {
  it('add and update return them; a warning never fails the command', async () => {
    const s = await designSetup()
    await addTool(s, 'flatEndMill', '8')
    const added = (await s.run('design.pocket.add', { partId: s.partId, ...sharpPocket })) as {
      operationId: string
      warnings: DfmWarning[]
    }
    expect(added.operationId).toBe('pocket1')
    expect(added.warnings).toEqual(warningList(s).warnings)
    expect(codes(added.warnings)).toEqual(['pocket1 dfm.cornerSharp', 'pocket1 dfm.noFittingTool'])
    expect(added.warnings[0]?.suggestion).toEqual({ relation: 'atLeast', value: 4 })

    const updated = (await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket1',
      shape: { ...sharpPocket.shape, cornerRadius: '3' },
    })) as { warnings: DfmWarning[] }
    expect(codes(updated.warnings)).toEqual(['pocket1 dfm.cornerTooSmall'])
  })

  it('part.update, operation.move and operation.remove return them too', async () => {
    const s = await designSetup()
    const partId = s.partId
    await s.run('design.facing.add', { partId, depth: '4' })
    await s.run('design.pocket.add', { partId, on: 'stock.top', ...sharpPocket })
    const pocket = ['pocket1 dfm.cornerSharp', 'pocket1 dfm.noFittingTool']
    const both = ['facing1 dfm.facingDeep', ...pocket]
    const part = (await s.run('design.part.update', { partId, name: 'B2' })) as {
      warnings: DfmWarning[]
    }
    expect(codes(part.warnings)).toEqual(both)
    const moved = (await s.run('design.operation.move', {
      partId,
      operationId: 'pocket1',
      toIndex: 0,
    })) as { warnings: DfmWarning[] }
    expect(codes(moved.warnings)).toEqual([...pocket, 'facing1 dfm.facingDeep'])
    const removed = (await s.run('design.operation.remove', {
      partId,
      operationId: 'pocket1',
    })) as { warnings: DfmWarning[] }
    expect(codes(removed.warnings)).toEqual(['facing1 dfm.facingDeep'])
  })

  it('without a library service the commands still succeed, with the geometric checks only', async () => {
    const s = await designSetup()
    const d = createDispatcher({
      registry: expectOk(createAppRegistry()),
      doc: s.d.doc,
      ids: fakeIds(),
      clock: fakeClock(0),
      services: { workers: inProcessWorkers },
    })
    const r = expectOk(
      await d.dispatch('design.pocket.add', { partId: s.partId, ...sharpPocket }, ui),
    ).value as { warnings: DfmWarning[] }
    expect(codes(r.warnings)).toEqual(['pocket1 dfm.cornerSharp', 'pocket1 dfm.noFittingTool'])
    expect(r.warnings[0]?.suggestion).toBeUndefined()
  })
})

describe('namedMessages (D4: messages name operations by name and id)', () => {
  const ops = [
    { id: 'profile1', name: 'Profile 1' },
    { id: 'pocket2', name: 'Pocket 2' },
    { id: 'pocket20', name: 'Pocket 20' },
  ]
  const removed: DfmWarning = {
    code: 'dfm.retainedRemoved',
    severity: 'warning',
    message:
      'profile1: pocket2 lowers tab 1 from 3 mm to 0.5 mm (120.0 mm³); change pocket2: make ' +
      'it shallower or move it off the tabs',
    operation: 'profile1',
    parameter: 'tabs',
    params: { by: 'pocket2', regions: ['tab[0]'], volume: 120 },
  }

  it('names the owner and the remover (`params.by`) wherever its bare id stands, once', () => {
    const [named] = namedMessages(ops, [removed])
    expect(named!.message).toBe(
      'Profile 1 (profile1): Pocket 2 (pocket2) lowers tab 1 from 3 mm to 0.5 mm (120.0 mm³); ' +
        'change Pocket 2 (pocket2): make it shallower or move it off the tabs',
    )
    expect(namedMessages(ops, [named!])).toEqual([named])
  })

  it('leaves longer ids and unknown removers alone', () => {
    const other = {
      ...removed,
      message: 'profile1: pocket20 and pocket2x',
      params: { by: 'pocket2' },
    }
    expect(namedMessages(ops, [other])[0]!.message).toBe(
      'Profile 1 (profile1): pocket20 and pocket2x',
    )
    const unknown = { ...removed, params: { by: 'gone1' } }
    expect(namedMessages(ops, [unknown])[0]!.message).toMatch(
      /^Profile 1 \(profile1\): pocket2 lowers/,
    )
  })
})

describe('framelessOffcuts (DF590: no "add tabs" where the slot leaves no frame)', () => {
  const loose = (operation: string, params: Record<string, unknown> = {}): DfmWarning => ({
    code: 'dfm.loosePiece',
    severity: 'warning',
    message: `${operation}: 4 offcuts (9 mm³ in all) are not held and come loose; add tabs or make them thicker`,
    operation,
    parameter: 'tabs',
    params: { volume: 9, offcut: true, count: 4, operations: [operation], ...params },
  })
  const leaves: DfmWarning = {
    code: 'dfm.slotLeavesStock',
    severity: 'info',
    message: 'profile1: held from below',
    operation: 'profile1',
    parameter: 'tabs',
    params: { margin: 5, slotWidth: 6, sides: [], tabs: 0 },
  }

  it('marks the offcuts of a frameless profile and drops the tab advice', () => {
    const [w] = framelessOffcuts([leaves], [loose('profile1')])
    expect(w!.params['noFrame']).toBe(true)
    expect(w!.message).toBe(
      'profile1: 4 offcuts are not held and come loose; the slot leaves no frame for tabs to hold, so screw or clamp the offcuts down or widen the stock margin past the slot',
    )
  })

  it('leaves other profiles, cut-offs and pieces of the part alone', () => {
    const others = [
      loose('profile2'),
      loose('profile1', { cutOff: true }),
      loose('profile1', { offcut: false }),
    ]
    expect(framelessOffcuts([leaves], others)).toEqual(others)
  })
})
