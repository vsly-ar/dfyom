// Test-only: the two-sided test part on a machine with a laser head, with laser witness marks in
// its first setup for the second one. Not app code. Doc: docs/modes/alignment.md#laser-witness-marks
import { feed, len, libraryInput, machineValues, num, watt } from '../library/library.fixture'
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
  const s = await planSetup()
  await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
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
