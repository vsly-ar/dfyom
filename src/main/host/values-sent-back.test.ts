// @module-tag heavy
// What a read returns is accepted when it is sent back and changes nothing: every quantity field
// of a part, a plan and the library, in mm and inch projects, as agents (compact) and one-shot CLI
// calls (stored quantities) see them. Spec: docs/architecture/llm-api.md#values-sent-back
import { afterEach, describe, expect, it } from 'vitest'
import { ResultShaper, splitDetail } from '../../core/agent/shape'
import { nodeRegion2d } from '../../core/geometry/2d/testing/node-wasm'
import { testStock } from '../../core/design/design.fixture'
import { libraryInput, machineValues, toeClampValues } from '../../core/library/library.fixture'
import { flat6 } from '../../core/plan/plan.fixture'
import type { UnitSystem } from '../../core/project/document'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { buildSmallPlan, tempDir, testHost } from './host.fixture'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

type Obj = Record<string, unknown>

async function connect(units: UnitSystem) {
  const t = tempDir()
  cleanups.push(t.cleanup)
  const host = await testHost(t.dir, { region2d: nodeRegion2d() })
  cleanups.push(() => host.shutdown())
  const session = host.openSession({ kind: 'agent', id: 'stdio-1' })
  const shaper = new ResultShaper(session)
  /** As a one-shot CLI call. */
  const raw = async (name: string, args: object = {}) =>
    (await session.call(name, name === 'project.create' ? { ...args, unitSystem: units } : args))
      .result
  const full = async (name: string, args: object = {}) => expectOk(await raw(name, args)).value
  /** As over MCP, in scripts and in `dfyom batch`. */
  const compact = async (name: string, args: object = {}) => {
    const split = expectOk(splitDetail(name, args))
    const call = await session.call(name, split.args)
    return expectOk(shaper.shape(call, split.args, split.view).result).value
  }
  return { raw, full, compact }
}
type App = Awaited<ReturnType<typeof connect>>

type Pass = Obj & { targets: { op: string }[] }
interface PlanRecord {
  plan: { setups: (Obj & { passes: Pass[] })[] }
}

const at = (x: number, y: number) => [`${x} mm`, `${y} mm`]

/** Bare numbers with their unit. */
const inMm = (v: unknown): Obj =>
  (typeof v === 'string' && /^[\d.]+$/.test(v)
    ? `${v} mm`
    : Array.isArray(v)
      ? v.map(inMm)
      : typeof v === 'object' && v !== null
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, inMm(x)]))
        : v) as Obj

/** `buildSmallPlan` with a field of every form: other units, fractions, tolerances, angles. */
async function build(app: App, units: UnitSystem) {
  // its bare numbers are mm
  const ids = await buildSmallPlan((name, args) =>
    app.full(name, name.startsWith('design.') ? inMm(args) : args),
  )
  const { partId } = ids
  const bare = units === 'mm' ? '10' : '0.4'
  const adds: [string, Obj][] = [
    [
      'design.pocket.add',
      {
        shape: { kind: 'circle', center: at(20, 20), diameter: bare },
        depth: '1/8"',
        generalTolerance: { length: '0.1 mm', angle: '1' },
      },
    ],
    [
      'design.drilling.add',
      { center: at(10, 50), diameter: '5 mm', depth: '8 mm ±0.1 mm', bottom: 'flat' },
    ],
    [
      'design.profile.add',
      {
        shape: {
          kind: 'rectangle',
          center: at(50, 30),
          length: '80 mm',
          width: '45 mm',
          cornerRadius: '3 mm',
          rotation: '5',
        },
        side: 'outside',
      },
    ],
    [
      'design.line.add',
      {
        paths: [{ segment: { start: at(5, 5), end: at(25, 5) } }],
        depth: { start: '0.2 mm', end: '0.4 mm' },
      },
    ],
    [
      'design.line.add',
      {
        paths: [{ segment: { start: at(5, 8), end: at(25, 8) } }],
        depth: '0.1 mm - facing1.floor.z',
      },
    ],
    [
      'design.mark.add',
      { shape: { kind: 'rectangle', center: at(80, 50), length: '5 mm', width: '5 mm' } },
    ],
    ['design.chamfer.add', { edgeOf: 'pocket1', width: '0.5 mm' }],
    [
      'design.hole.add',
      { center: at(90, 10), purpose: 'clearance', type: 'counterbore', fastener: 'M4' },
    ],
    ['design.text.set', { text: 'Hi', center: at(50, 55), height: '5 mm' }],
    [
      'design.shape.add',
      {
        name: 'S',
        items: [
          { kind: 'rectangle', center: ['0', '0'], length: '10 mm', width: '6 mm' },
          { kind: 'circle', center: ['8 mm', '0'], diameter: '1/4"' },
        ],
      },
    ],
  ]
  for (const [name, args] of adds) await app.full(name, { partId, ...args })
  return ids
}

/** Does `v` hold a quantity, stored or as an agent sees it in `other` (the same place)? */
const holdsQuantity = (v: unknown): boolean =>
  typeof v === 'object' &&
  v !== null &&
  (('exact' in v && 'defaultUnit' in v) || Object.values(v).some(holdsQuantity))

const partOf = async (app: App, partId: string) =>
  (await app.full('design.part.get', { partId })) as { part: Obj & { operations: Obj[] } }

/** A plain number has no unit to give back: "0.5 mm" is stored as "0.5", its unit beside it. */
const withoutUnits = (v: unknown): unknown =>
  JSON.parse(JSON.stringify(v), (k, x: unknown) =>
    k === 'source' && typeof x === 'string'
      ? x.replace(/^(-?[\d.]+) ?(mm|°|deg|rpm|W|mm\/min)$/, '$1')
      : x,
  )

describe.each(['mm', 'inch'] as const)('values sent back in a project in %s', (units) => {
  it('every quantity field of a part: read, sent back, nothing changes', async () => {
    const app = await connect(units)
    const { partId } = await build(app, units)
    const before = await partOf(app, partId)
    const seen = (await app.compact('design.part.get', { partId })) as typeof before
    let last = before
    const sent: string[] = []
    const back = async (command: string, id: Obj, stored: Obj, shown: Obj, skip: string[]) => {
      for (const [key, value] of Object.entries(stored)) {
        if (skip.includes(key) || !holdsQuantity(value)) continue
        for (const v of [value, shown[key]]) {
          const r = await app.raw(command, { partId, ...id, [key]: v })
          expect(
            r.isOk() ? 'ok' : JSON.stringify(r.unwrapErr().issues),
            `${command} ${key}: ${JSON.stringify(v)}`,
          ).toBe('ok')
          const after = await partOf(app, partId)
          if (v === value) expect(after, `${command} ${key}`).toEqual(last)
          else expect(withoutUnits(after), `${command} ${key}`).toEqual(withoutUnits(before))
          last = after
        }
        sent.push(`${String(stored['kind'] ?? 'shape')}.${key}`)
      }
    }
    // a tool is chosen by its library id, a feature's own operations by the feature
    for (const [i, op] of before.part.operations.entries())
      if (op['featureId'] === undefined)
        await back(
          `design.${String(op['kind'])}.update`,
          { operationId: op['id'] },
          op,
          seen.part.operations[i]!,
          ['tool'],
        )
    const features = before.part['features'] as Obj[]
    for (const [i, f] of features.entries()) {
      const shown = (seen.part['features'] as Obj[])[i]!
      if (f['kind'] === 'hole')
        await back('design.hole.update', { featureId: f['id'] }, f, shown, [])
      else await back('design.text.set', { featureId: f['id'] }, f, shown, [])
    }
    const shapes = before.part['shapes'] as Obj[]
    await back(
      'design.shape.update',
      { shapeId: shapes[0]!['id'] },
      shapes[0]!,
      (seen.part['shapes'] as Obj[])[0]!,
      [],
    )
    // every kind built above was checked, not skipped
    expect(new Set(sent).size).toBeGreaterThan(25)
  })

  it('every quantity field of a plan', async () => {
    const app = await connect(units)
    const { planId } = await build(app, units)
    const clamp = (await app.full('library.workholding.add', {
      values: libraryInput(toeClampValues()),
    })) as { id: string }
    const stored = async () => (await app.full('plan.get', { planId })) as PlanRecord
    const setupId = (await stored()).plan.setups[0]!['id'] as string
    const of = { planId, setupId }
    const pocket = (await stored()).plan.setups[0]!.passes.find((x) => x['type'] === 'clear')!
    await app.full('plan.setup.update', {
      ...of,
      clearanceHeight: '1/2"',
      retractHeight: '3 mm',
      clampHeight: '10 mm',
      placement: { x: '12.5 mm', y: '2 in' },
    })
    await app.full('plan.workholding.set', {
      ...of,
      items: [
        { kind: 'toeClamp', edge: 'uMin', at: '30 mm', libraryItemId: clamp.id },
        { kind: 'screw', center: at(95, 55), headDiameter: '8 mm', top: '4 mm' },
      ],
    })
    await app.full('plan.operation.update', {
      planId,
      planOperationId: pocket.targets[0]!.op,
      stickout: '30 mm',
      passes: [
        {
          id: pocket['id'],
          feeds: { overrides: { feedRate: '700 mm/min', stepover: '2 mm', spindleSpeed: '17000' } },
        },
      ],
    })
    const before = await stored()
    const seen = (await app.compact('plan.get', { planId, detail: 'full' })) as typeof before
    const sent: string[] = []
    const same = async (what: string, name: string, args: object) => {
      const r = await app.raw(name, args)
      const issues = r.isOk() ? 'ok' : JSON.stringify(r.unwrapErr().issues)
      expect(issues, `${what}: ${JSON.stringify(args)}`).toBe('ok')
      expect(withoutUnits((await stored()).plan.setups), what).toEqual(
        withoutUnits(before.plan.setups),
      )
      sent.push(what)
    }
    for (const from of [before, seen]) {
      const setup = from.plan.setups[0]!
      // a placement is stored as plain mm numbers, not as quantities: ambiguous in inches
      const keys = ['clearanceHeight', 'retractHeight', 'clampHeight']
      for (const key of units === 'mm' ? [...keys, 'placement'] : keys)
        await same(key, 'plan.setup.update', { ...of, [key]: setup[key] })
      const items = setup['workholding'] as Obj[]
      await same('items', 'plan.workholding.set', {
        ...of,
        items: items.map(({ copyId: _c, ...x }) => x),
      })
      for (const pass of setup.passes) {
        const feeds = pass['feeds'] as { overrides?: Obj } | undefined
        if (feeds?.overrides !== undefined)
          await same('feeds', 'plan.operation.update', {
            planId,
            planOperationId: pass.targets[0]!.op,
            passes: [{ id: pass['id'], feeds: { overrides: feeds.overrides } }],
          })
      }
    }
    expect(sent).toContain('feeds')
  })

  it('every pass parameter', async () => {
    const app = await connect(units)
    const { planId } = await build(app, units)
    const stored = async () => (await app.full('plan.get', { planId })) as PlanRecord
    const first = (await stored()).plan.setups[0]!
    const pass = first.passes.find((x) => x['type'] === 'clear' && x.targets.length === 1)!
    const edit = (params: unknown) => ({
      planId,
      planOperationId: pass.targets[0]!.op,
      passes: [{ id: pass['id'], params }],
    })
    await app.full('plan.operation.update', edit({ overshoot: '2 mm', direction: 'conventional' }))
    const before = await stored()
    const params = (from: PlanRecord) =>
      from.plan.setups[0]!.passes.find((x) => x['id'] === pass['id'])!['params']
    const seen = (await app.compact('plan.get', { planId, detail: 'full' })) as PlanRecord
    for (const from of [before, seen]) {
      expectOk(await app.raw('plan.operation.update', edit(params(from))))
      expect(withoutUnits(params(await stored()))).toEqual(withoutUnits(params(before)))
    }
  })

  it('whole library items', async () => {
    const app = await connect(units)
    await app.full('project.create', { name: 'P', unitSystem: units })
    const tool = { ...libraryInput(flat6()), diameter: '1/4"', overallLength: '2 in' }
    const { presets: _presets, ...bare } = libraryInput(flat6())
    const inchTool = {
      ...bare,
      name: 'Inch',
      diameter: '0.25',
      fluteLength: '0.75',
      overallLength: '2.5',
    }
    const added = [
      ['stock', { ...testStock(), length: '100 mm' }, 'mm'],
      ['tool', tool, 'mm'],
      // entered in inches: its bare numbers are inches, also when the project is in mm
      ['tool', inchTool, 'inch'],
      ['machine', libraryInput(machineValues()), 'mm'],
      ['workholding', libraryInput(toeClampValues()), 'mm'],
    ] as const
    for (const [kind, values, itemUnits] of added) {
      const { id } = (await app.full(`library.${kind}.add`, { values, units: itemUnits })) as {
        id: string
      }
      const before = (await app.full(`library.${kind}.get`, { id })) as Obj
      const seen = (await app.compact(`library.${kind}.get`, { id })) as Obj
      for (const item of [before, seen]) {
        const { revision } = (await app.full(`library.${kind}.get`, { id })) as { revision: number }
        const { id: _i, revision: _r, updatedAt: _u, kind: _k, ...back } = item
        const r = await app.raw(`library.${kind}.update`, { id, revision, values: back })
        const issues = r.isOk() ? 'ok' : JSON.stringify(r.unwrapErr().issues)
        expect(issues, `${kind}: ${JSON.stringify(back)}`).toBe('ok')
        const after = (await app.full(`library.${kind}.get`, { id })) as Obj
        const rest = ({ revision: _a, updatedAt: _b, ...x }: Obj) => withoutUnits(x)
        expect(rest(after), kind).toEqual(rest(before))
      }
    }
  })
})

describe('values that are not what a read gave', () => {
  const pocket = (partId: string, depth: unknown) => ({ partId, operationId: 'pocket1', depth })

  it('a number for a length in an inch project is refused with both ways to write it', async () => {
    const app = await connect('inch')
    const { partId } = await build(app, 'inch')
    const e = expectErrCode(
      await app.raw('design.pocket.update', pocket(partId, 4)),
      'quantity.unit',
    )
    expect(e.issues).toMatchObject([{ path: ['depth'], rule: 'numberUnit' }])
    expect(e.message).toContain('write "4 in" or "4 mm"')
    // never as a plain number there, so a script does not meet this by itself
    const seen = (await app.compact('design.part.get', { partId })) as {
      part: { operations: Obj[] }
    }
    expect(seen.part.operations[1]!['depth']).toEqual({ source: '3 mm', value: 3 })
  })

  it('a source with another value is refused; a number is what its text is', async () => {
    const app = await connect('mm')
    const { partId } = await build(app, 'mm')
    const e = expectErrCode(
      await app.raw('design.pocket.update', pocket(partId, { source: '3 mm', value: 4 })),
      'quantity.syntax',
    )
    expect(e.issues).toMatchObject([{ path: ['depth'], rule: 'sourceValue' }])
    await app.full('design.pocket.update', pocket(partId, 4))
    const { operations } = (await partOf(app, partId)).part
    expect(operations[1]!['depth']).toMatchObject({ source: '4', defaultUnit: 'mm' })
    // the history shows what was sent, as text
    expect(JSON.stringify(await app.full('history.list'))).not.toContain('\\u0002')
    const bad = expectErrCode(
      await app.raw('design.pocket.update', pocket(partId, true)),
      'input.malformed',
    )
    expect(bad.message).toContain('text with its unit')
  })

  it('a text that starts with the mark of a returned value is refused, nothing changes', async () => {
    const app = await connect('mm')
    const { partId } = await build(app, 'mm')
    const state = async () => ({
      part: await partOf(app, partId),
      history: await app.full('history.list'),
    })
    const before = await state()
    // well-formed (what the schema itself would make) and malformed
    for (const text of ['\u00025', '\u0002{"source":"4 mm","value":4}', '\u0002{bad', '\u0002'])
      for (const [name, args] of [
        ['design.part.update', { partId, name: text }],
        ['design.pocket.update', pocket(partId, text)],
        ['design.pocket.update', pocket(partId, { source: text, value: 4 })],
      ] as const) {
        const e = expectErrCode(await app.raw(name, args), 'input.malformed')
        expect(e.issues[0]?.rule, name).toBe('controlCharacter')
      }
    expect(await state()).toEqual(before)
  })

  it.each(['mm', 'inch'] as const)(
    'a setup’s placement in an %s project (DF1581)',
    async (units) => {
      const app = await connect(units)
      const { planId } = await build(app, units)
      type Setups = { plan: { setups: { id: string; placement?: Obj }[] } }
      const read = async (detail: 'summary' | 'full') =>
        ((await app.compact('plan.get', { planId, detail })) as Setups).plan.setups[0]!
      const stored = async () =>
        ((await app.full('plan.get', { planId })) as Setups).plan.setups[0]!.placement
      const setupId = (await read('summary')).id
      // 22.8 mm is no short number of inches; 1 in is
      await app.full('plan.setup.update', {
        planId,
        setupId,
        placement: { x: '22.8 mm', y: '1 in' },
      })
      const was = await stored()
      expect(was).toEqual({ x: 22.8, y: 25.4 })
      for (const detail of ['summary', 'full'] as const) {
        const { placement } = await read(detail)
        expect(placement).toEqual(
          units === 'mm'
            ? was
            : { x: { source: '22.8 mm', value: 22.8 }, y: { source: '1 in', value: 25.4 } },
        )
        await app.compact('plan.setup.update', { planId, setupId, placement: null })
        expect(await stored()).toBeUndefined()
        await app.compact('plan.setup.update', { planId, setupId, placement })
        expect(await stored()).toEqual(was)
      }
      // a bare number is still no guess in inches
      if (units === 'inch')
        expectErrCode(
          await app.raw('plan.setup.update', { planId, setupId, placement: { x: 1 } }),
          'quantity.unit',
        )
    },
  )
})
