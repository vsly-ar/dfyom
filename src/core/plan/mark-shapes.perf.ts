/**
 * A line-art logo in one mark (DF1364): what the number of its shapes costs, from the SVG to the
 * exported program, behind `MARK_SHAPES_MAX`. Every stroke is a wave of cubics, every tenth shape
 * a closed area. Run: `npx vitest run --config vitest.perf.config.mts src/core/plan/mark-shapes.perf.ts`
 * Doc: docs/modes/design-mark.md#several-shapes-df1364
 */
import { expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { MARK_SHAPES_MAX } from '../design/part.dto'
import { createInProcessWorkers, memoryFiles } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { len, libraryInput, machineValues } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { laserHead } from './laser-marks.fixture'
import { planSetup } from './plan.fixture'

const PATH = '/drawings/art.svg'

function art(count: number): string {
  const cols = Math.ceil(Math.sqrt(count * 1.5))
  const f = (v: number) => v.toFixed(3)
  const cell = 90 / cols
  let out = ''
  for (let i = 0; i < count; i++) {
    const x = (i % cols) * cell
    const y = Math.floor(i / cols) * cell
    const r = cell * 0.4
    const wave =
      `M ${f(x)} ${f(y + r)} c ${f(r)} ${f(-r)} ${f(r)} ${f(r)} ${f(2 * r)} 0 ` +
      `s ${f(-r)} ${f(r)} ${f(-r / 2)} ${f(r)}`
    out +=
      i % 10 === 0
        ? `<circle cx="${f(x + r)}" cy="${f(y + r)}" r="${f(r)}"/>`
        : `<path d="${wave}" fill="none" stroke="#000"/>`
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="90mm" height="60mm" viewBox="0 0 90 60">${out}</svg>`
}

it.each([100, 300, MARK_SHAPES_MAX])('%i shapes', async (count) => {
  const region2d = nodeRegion2d()
  const files = memoryFiles(new Map([[PATH, new TextEncoder().encode(art(count))]]))
  const services = {
    region2d,
    workers: createInProcessWorkers({ region2d: () => Ok(region2d), files }),
    toolpaths: createToolpathCache(),
  }
  const s = await planSetup({ part: false, services })
  const row: Record<string, string | number> = { shapes: count }
  const timed = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    const t = performance.now()
    const r = await fn()
    row[name] = Math.round(performance.now() - t)
    return r
  }
  const empty = JSON.stringify(s.d.doc).length
  const { shapeIds } = await timed(
    'import',
    () =>
      s.run('design.shape.import', { partId: s.partId, path: PATH, split: 'element' }) as Promise<{
        shapeIds: string[]
      }>,
  )
  expect(shapeIds).toHaveLength(count)
  row['kB'] = Math.round((JSON.stringify(s.d.doc).length - empty) / 1024)
  const [shapeId, ...moreShapeIds] = shapeIds
  const shape = { kind: 'named', shapeId, moreShapeIds, center: ['50', '30'] }
  await timed('add', () =>
    s.run('design.mark.add', { partId: s.partId, shape, anchor: { u: 'centre', v: 'centre' } }),
  )
  await timed('move', () =>
    s.run('design.mark.update', {
      partId: s.partId,
      operationId: 'mark1',
      shape: { ...shape, center: ['51', '31'] },
    }),
  )
  await timed('apply', () => s.run('project.apply', {}))
  const { kind: _, ...values } = machineValues()
  const machine = (await s.run('library.machine.add', {
    values: libraryInput({
      ...values,
      name: 'Laser router',
      laser: { ...laserHead(), spotSize: len('0.1') },
    }),
  })) as { id: string }
  const planId = await timed('plan', () => s.create({ machineLibraryItemId: machine.id }))
  const op = s.plan(planId).setups.flatMap((x) => x.operations)[0]!.id
  await s.run('plan.operation.update', {
    planId,
    planOperationId: op,
    passes: [{ params: { laserPreset: 'Marks' } }],
  })
  const outline = await timed('outline', () =>
    exportPlan(s.d.doc, planId, services as never, {}).then(expectOk),
  )
  row['lines'] = outline.lines.length
  await timed('fill on', () =>
    s.run('design.mark.update', { partId: s.partId, operationId: 'mark1', fill: true }),
  )
  await s.run('project.apply', {})
  const filled = await timed('fill', () =>
    exportPlan(s.d.doc, planId, services as never, {}).then(expectOk),
  )
  row['fill lines'] = filled.lines.length
  console.log(JSON.stringify(row))
  // an edit answers at once, a program within seconds, at the limit too
  expect(row['move']).toBeLessThan(800)
  expect(row['outline']).toBeLessThan(5000)
  expect(row['fill']).toBeLessThan(5000)
})
