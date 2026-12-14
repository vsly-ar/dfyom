/**
 * The laser module's check on a large plan (docs/modes/module-clearance.md#speed): what one look at
 * the findings costs after a plan edit that keeps the toolpaths, on a machine without and with a
 * laser head. Wall-clock, so outside `npm run check`: `npm run perf`.
 */
import { expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { len, libraryInput, machineValues } from '../library/library.fixture'
import { createToolpathCache, MOVE_BYTES } from '../toolpath/cache'
import { laserHead } from './laser-marks.fixture'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()

/** A 250 × 100 × 20 mm block, faced 2 mm, then 24 pockets 12 mm deep in 0.25 mm steps. */
async function largePlan(laser: object | null) {
  const services = {
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    toolpaths: createToolpathCache(),
    region2d,
  }
  const s = await planSetup({
    part: false,
    services,
    stock: {
      name: 'Block',
      shape: 'block',
      length: '250',
      width: '100',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  await s.run('design.facing.add', { partId: s.partId, on: 'stock.top', depth: '2' })
  for (let i = 0; i < 12; i++)
    for (const y of [30, 70])
      await s.run('design.pocket.add', {
        partId: s.partId,
        on: 'facing1.floor',
        shape: {
          kind: 'rectangle',
          center: [String(15 + i * 20), String(y)],
          length: '16',
          width: '30',
          cornerRadius: '4',
        },
        depth: '12',
        floorRadius: '0',
      })
  await s.run('project.apply', {})
  const { kind: _, ...m } = machineValues()
  const machine = (await s.run('library.machine.add', {
    values: {
      ...libraryInput({ ...m, name: 'Router', ...(laser === null ? {} : { laser }) }),
      holder: { preset: 'er11' },
    },
  })) as { id: string }
  const planId = await s.create({ machineLibraryItemId: machine.id })
  const setup = s.plan(planId).setups[0]!
  for (const op of setup.operations)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      stickout: '30',
      passes: [{ feeds: { overrides: { stepdown: '0.25', stepover: '1' } } }],
    })
  // four blocks around the stock, higher than it
  await s.run('plan.workholding.set', {
    planId,
    setupId: setup.id,
    items: [
      ['-12', '50'],
      ['262', '50'],
      ['60', '-12'],
      ['190', '112'],
    ].map((center) => ({ kind: 'block', center, length: '16', width: '16', top: '6' })),
  })
  const generate = async () => {
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, uiSource()))
      .value as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
  }
  await generate()
  const look = () => {
    const t = performance.now()
    const r = s.query('plan.warning.list', { planId }) as { warnings: { rule: string }[] }
    return { ms: performance.now() - t, warnings: r.warnings }
  }
  let n = 0
  /** Changes the last pocket's feed and looks: every check over the stock as cut runs again. */
  const cold = async () => {
    await s.run('plan.operation.update', {
      planId,
      planOperationId: setup.operations.at(-1)!.id,
      passes: [{ feeds: { overrides: { feedRate: String(400 + ++n) } } }],
    })
    await generate()
    return look()
  }
  /** Renames the plan and looks: the toolpaths stay (a setup's name is in its toolpaths' inputs). */
  const warm = async () => {
    await s.run('plan.update', { planId, name: `Plan ${++n}` })
    return look()
  }
  const moves = Math.round(services.toolpaths.bytes / MOVE_BYTES)
  return { cold, warm, moves }
}

const CASES = {
  'no laser head': null,
  'nozzle above the stock': laserHead({ focusBelowNose: len('20'), focusDistance: len('10') }),
  'nozzle 6 mm above the tip': laserHead({ focusBelowNose: len('45'), focusDistance: len('21') }),
  'nozzle 3 mm below the tip': laserHead({ focusBelowNose: len('45'), focusDistance: len('12') }),
  'no nozzle distance': laserHead(),
}

const median = async (look: () => Promise<{ ms: number }>) => {
  const ms: number[] = []
  for (let i = 0; i < 3; i++) ms.push((await look()).ms)
  return ms.sort((a, b) => a - b)[1]!
}

it(
  'the findings of a large plan, with and without a laser head',
  { timeout: 900_000 },
  async () => {
    for (const [name, laser] of Object.entries(CASES)) {
      const p = await largePlan(laser)
      const { warnings } = await p.cold()
      const cold = await median(p.cold)
      const warm = await median(p.warm)
      const count = (r: { warnings: { rule: string }[] }) =>
        r.warnings.filter((w) => w.rule.startsWith('module')).length
      const module = count({ warnings })
      // the edit of the second number keeps the toolpaths, and so the findings
      expect(count(await p.warm())).toBe(module)
      console.log(
        `${name}: ${p.moves} moves, toolpath changed ${cold.toFixed(0)} ms, toolpaths kept ${warm.toFixed(0)} ms, ${module} module findings`,
      )
    }
  },
)
