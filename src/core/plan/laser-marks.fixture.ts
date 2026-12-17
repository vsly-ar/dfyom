// Test-only: the two-sided test part on a machine with a laser head, with laser witness marks in
// its first setup for the second one. Not app code. Doc: docs/modes/alignment.md#laser-witness-marks
import { feed, len, libraryInput, machineValues, num, watt } from '../library/library.fixture'
import type { Services } from '../commands/context'
import type { LaserDTO } from '../library/laser.dto'
import type { PlanDTO } from './plan.dto'
import { planSetup, type PlanSetup } from './plan.fixture'

/** A measured laser: the beam 45 mm left of the spindle and 2 mm behind it, its focus 45 mm below the nose. */
export const laserHead = (over: Partial<LaserDTO> = {}): LaserDTO => ({
  name: 'IR 2 W',
  power: watt('2'),
  wavelength: num('1064'),
  offset: { x: len('-45'), y: len('2') },
  focusBelowNose: len('45'),
  presets: [{ name: 'Marks', power: num('60%'), speed: feed('300'), passes: 1 }],
  ...over,
})

/** `undefined` takes a field out. */
type Over = { readonly [K in keyof LaserDTO]?: LaserDTO[K] | undefined }

export interface LaserPlan {
  readonly s: PlanSetup
  readonly planId: string
  /** The library machine with the laser. */
  readonly machineId: string
  /** The setup the laser marks (its first). */
  readonly setupId: string
  /** The marks' plan operations. */
  readonly marks: readonly string[]
  /** The setup's last milled operation: its tool gives Z0. */
  readonly last: string
  plan(): PlanDTO
  /** The findings of the plan. */
  findings(): {
    code: string
    rule: string
    severity: string
    planOperationId?: string
    message: string
    params?: Record<string, unknown>
  }[]
  /** `plan.warning.list` rules of the laser's findings. */
  rules(): string[]
}

export async function laserPlan(
  opts: {
    services?: Partial<Services>
    /** Design operations of the test's own, before the plan is made. */
    design?: (s: PlanSetup) => Promise<unknown>
    /** Overrides of the laser; null: no laser. */
    laser?: Over | null
    machine?: object
    /** The marks' pass params; default the preset. */
    params?: object
    aid?: object
    /** Stickout of the last milled tool; null: not set. */
    stickout?: string | null
    marks?: boolean
  } = {},
): Promise<LaserPlan> {
  const s = await planSetup(opts.services === undefined ? {} : { services: opts.services })
  await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
  await opts.design?.(s)
  await s.run('project.apply', {})
  const { kind: _, ...values } = machineValues()
  const laser =
    opts.laser === null
      ? {}
      : {
          laser: Object.fromEntries(
            Object.entries({ ...laserHead(), ...opts.laser }).filter(([, v]) => v !== undefined),
          ),
        }
  const machine = (await s.run('library.machine.add', {
    values: libraryInput({ ...values, name: 'Laser router', ...opts.machine, ...laser }),
  })) as { id: string }
  const planId = await s.create({ machineLibraryItemId: machine.id })
  const drillings = new Set(
    s
      .part()
      .operations.filter((o) => o.kind === 'drilling')
      .map((o) => o.id),
  )
  for (const setup of s.plan(planId).setups)
    for (const op of setup.operations)
      if (op.designOperationIds.some((d) => drillings.has(d)))
        await s.run('plan.operation.update', {
          planId,
          planOperationId: op.id,
          passes: [
            { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
          ],
        })
  const [first, second] = s.plan(planId).setups
  const last = first!.operations.at(-1)!.id
  if (opts.stickout !== null)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: last,
      stickout: opts.stickout ?? '30',
    })
  let marks: string[] = []
  if (opts.marks !== false) {
    const r = (await s.run('plan.aid.set', {
      planId,
      setupId: first!.id,
      place: 'marks',
      forSetupId: second!.id,
      aid: { head: 'laser', ...opts.aid },
    })) as { planOperationIds: string[] }
    marks = r.planOperationIds
    for (const id of marks)
      await s.run('plan.operation.update', {
        planId,
        planOperationId: id,
        passes: [{ params: opts.params ?? { laserPreset: 'Marks' } }],
      })
  }
  const findings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: ReturnType<LaserPlan['findings']> })
      .warnings
  return {
    s,
    planId,
    machineId: machine.id,
    setupId: first!.id,
    marks,
    last,
    plan: () => s.plan(planId),
    findings,
    rules: () => [
      ...new Set(
        findings()
          .filter((f) => f.code === 'plan.laser')
          .map((f) => f.rule),
      ),
    ],
  }
}

export interface LaserWorkPlan extends LaserPlan {
  /** The setup of the test part's top: its pocket, outline, facing and line. */
  readonly topId: string
  /** Plan operation of the top setup by design operation. */
  readonly op: Readonly<Record<string, string>>
  /** `plan.operation.update` of one operation's passes. */
  passes(design: string, ...passes: object[]): Promise<unknown>
}

/**
 * The same part and machine for the laser's passes (docs/modes/laser-passes.md): every operation
 * with a stickout of 30 mm, a V line (line1) on the faced top, and a 0.1 mm spot.
 */
export async function laserWorkPlan(
  opts: Parameters<typeof laserPlan>[0] = {},
): Promise<LaserWorkPlan> {
  const p = await laserPlan({
    marks: false,
    ...opts,
    laser: opts.laser === null ? null : { spotSize: len('0.1'), ...opts.laser },
    design: async (s) => {
      await s.run('design.line.add', {
        partId: s.partId,
        on: 'facing1.floor',
        paths: [{ segment: { start: ['35', '12'], end: ['65', '12'] } }],
        depth: '0.5',
      })
      await opts.design?.(s)
    },
  })
  const top = p.plan().setups[1]!
  for (const o of top.operations)
    await p.s.run('plan.operation.update', {
      planId: p.planId,
      planOperationId: o.id,
      stickout: '30',
    })
  const op = Object.fromEntries(
    top.operations.flatMap((o) => o.designOperationIds.map((d) => [d, o.id])),
  )
  return {
    ...p,
    topId: top.id,
    op,
    passes: (design, ...passes) =>
      p.s.run('plan.operation.update', {
        planId: p.planId,
        planOperationId: op[design]!,
        passes,
      }),
  }
}

export interface PlateEtch {
  readonly s: PlanSetup
  readonly planId: string
  /** The setup that mills nothing: the top's line, drawn by the laser. */
  readonly etchId: string
  /** The line's plan operation. */
  readonly line: string
  /** The line's tool copy (kept for its cut): a Z0 tool to name instead of the leg. */
  readonly copy: string
  /** The setup milled before it (`before`), and after it (`after`). */
  readonly beforeId?: string
  readonly afterId?: string
  plan(): PlanDTO
  findings(): ReturnType<LaserPlan['findings']>
  /** `plan.setup.update` of the etching setup. */
  zero(args: object): Promise<unknown>
}

/**
 * DF831: a plate etched by the laser alone (docs/modes/laser-passes.md#a-setup-that-mills-nothing-df831):
 * a line on the top drawn by `laserLine`, so its setup mills nothing. `before`: a facing of the
 * bottom milled in a setup before it; `after`: a pocket of the top milled in a setup after it.
 */
export async function plateEtch(
  opts: {
    services?: Partial<Services>
    before?: boolean
    after?: boolean
    /** With `after`: the pocket stays in the etch's setup, milled before the laser. */
    keep?: boolean
    machine?: object
    laser?: Over
    /** A Z0 tool (the line's tool copy) with this `zeroStickout`; default none: the laser leg. */
    stickout?: string
    params?: object
  } = {},
): Promise<PlateEtch> {
  const s = await planSetup({
    part: false,
    ...(opts.services === undefined ? {} : { services: opts.services }),
  })
  if (opts.before === true)
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
  await s.run('design.line.add', {
    partId: s.partId,
    paths: [{ segment: { start: ['20', '30'], end: ['80', '30'] } }],
    depth: '0.2',
  })
  if (opts.after === true)
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '15'], length: '20', width: '10' },
      depth: '2',
    })
  await s.run('project.apply', {})
  const { kind: _, ...values } = machineValues()
  const laser = Object.fromEntries(
    Object.entries({ ...laserHead(), spotSize: len('0.1'), ...opts.laser }).filter(
      ([, v]) => v !== undefined,
    ),
  )
  const machine = (await s.run('library.machine.add', {
    values: libraryInput({ ...values, name: 'Laser router', ...opts.machine, laser }),
  })) as { id: string }
  const planId = await s.create({ machineLibraryItemId: machine.id })
  const lineId = s.part().operations.find((o) => o.kind === 'line')!.id
  const find = () =>
    s
      .plan(planId)
      .setups.flatMap((x) => x.operations.map((o) => ({ x, o })))
      .find(({ o }) => o.designOperationIds.includes(lineId))!
  const line = find().o.id
  await s.run('plan.operation.update', {
    planId,
    planOperationId: line,
    passes: [{ type: 'laserLine', params: opts.params ?? { laserPreset: 'Marks' } }],
  })
  let afterId: string | undefined
  if (opts.after === true) {
    const top = find().x
    const pocket = top.operations.find((o) => o.id !== line)!
    await s.run('plan.operation.update', { planId, planOperationId: pocket.id, stickout: '25' })
    if (opts.keep !== true)
      afterId = (
        (await s.run('plan.setup.split', {
          planId,
          setupId: top.id,
          planOperationIds: [pocket.id],
        })) as { setupId: string }
      ).setupId
  }
  const etchId = find().x.id
  const setups = s.plan(planId).setups
  const beforeId = opts.before === true ? setups[0]!.id : undefined
  if (beforeId !== undefined)
    for (const o of setups[0]!.operations)
      await s.run('plan.operation.update', { planId, planOperationId: o.id, stickout: '40' })
  // the line's tool copy, named as the Z0 tool instead of the laser leg
  const copy = find().o.tool!
  if (opts.stickout !== undefined)
    await s.run('plan.setup.update', {
      planId,
      setupId: etchId,
      zeroTool: copy,
      zeroStickout: opts.stickout,
    })
  return {
    s,
    planId,
    etchId,
    line: find().o.id,
    copy,
    ...(beforeId === undefined ? {} : { beforeId }),
    ...(afterId === undefined ? {} : { afterId }),
    plan: () => s.plan(planId),
    findings: () =>
      (s.query('plan.warning.list', { planId }) as { warnings: ReturnType<LaserPlan['findings']> })
        .warnings,
    zero: (args) => s.run('plan.setup.update', { planId, setupId: etchId, ...args }),
  }
}

export interface MarkPlan {
  readonly s: PlanSetup
  readonly planId: string
  /** The setup of the top: the marks' (and the pocket's with `pocket`). */
  readonly topId: string
  /** Plan operation by design operation id. */
  readonly op: Readonly<Record<string, string>>
  plan(): PlanDTO
  findings(): ReturnType<LaserPlan['findings']>
  /** `plan.operation.update { passes }` of one design operation's plan operation. */
  passes(design: string, ...passes: object[]): Promise<unknown>
}

/**
 * DF234 LZ7: Design marks on the test block (docs/modes/design-mark.md): mark1, an outline of a
 * sharp 20 × 10 rectangle at (50, 30), and mark2, a filled Ø10 circle at (20, 20), on the top;
 * with `pocket` a 2 mm pocket milled beside them (stickout 25). Each mark's pass takes the preset
 * (`params` replace mark1's and add to mark2's), mark2's a 1 mm line interval.
 */
export async function markPlan(
  opts: {
    services?: Partial<Services>
    pocket?: boolean
    machine?: object
    laser?: Over
    params?: object
  } = {},
): Promise<MarkPlan> {
  const s = await planSetup({
    part: false,
    ...(opts.services === undefined ? {} : { services: opts.services }),
  })
  await s.run('design.mark.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center: ['50', '30'], length: '20', width: '10' },
  })
  await s.run('design.mark.add', {
    partId: s.partId,
    shape: { kind: 'circle', center: ['20', '20'], diameter: '10' },
    fill: true,
  })
  if (opts.pocket === true)
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['80', '15'], length: '20', width: '10' },
      depth: '2',
    })
  await s.run('project.apply', {})
  const { kind: _, ...values } = machineValues()
  const laser = Object.fromEntries(
    Object.entries({ ...laserHead(), spotSize: len('0.1'), ...opts.laser }).filter(
      ([, v]) => v !== undefined,
    ),
  )
  const machine = (await s.run('library.machine.add', {
    values: libraryInput({ ...values, name: 'Laser router', ...opts.machine, laser }),
  })) as { id: string }
  const planId = await s.create({ machineLibraryItemId: machine.id })
  const top = s.plan(planId).setups[0]!
  const op = Object.fromEntries(
    top.operations.flatMap((o) => o.designOperationIds.map((d) => [d, o.id])),
  )
  const passes = (design: string, ...passes: object[]) =>
    s.run('plan.operation.update', { planId, planOperationId: op[design]!, passes })
  await passes('mark1', { params: opts.params ?? { laserPreset: 'Marks' } })
  await passes('mark2', { params: { laserPreset: 'Marks', lineInterval: '1', ...opts.params } })
  if (opts.pocket === true)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op['pocket1']!,
      stickout: '25',
    })
  return {
    s,
    planId,
    topId: top.id,
    op,
    plan: () => s.plan(planId),
    findings: () =>
      (s.query('plan.warning.list', { planId }) as { warnings: ReturnType<LaserPlan['findings']> })
        .warnings,
    passes,
  }
}
