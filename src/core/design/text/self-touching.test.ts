// TP2: a stroke that closes on itself (6, 8, 9 of the single-line font) is cut like any other
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { evaluatePart } from '../../geometry/evaluate'
import { loadManifold } from '../../geometry/manifold'
import { insideOut } from '../../geometry/part-edges'
import type { SolidKernel } from '../../geometry/solid-port'
import { inputOf, partSetup, rect, region2d } from '../edge-break.fixture'

let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

async function engraved(text: string) {
  const s = await partSetup()
  await s.run('design.pocket.add', { partId: s.partId, depth: '3', shape: rect(15, 30, 15, 15) })
  const evaluate = () =>
    expectOk(kernel.withSolids((k) => evaluatePart(inputOf(s), k, undefined, region2d)))
  const before = evaluate()
  await s.run('design.text.set', { partId: s.partId, text })
  const after = evaluate()
  expect(insideOut(after, inputOf(s))).toBe(false)
  await s.run('design.edgeBreak.add', { partId: s.partId, targets: [{ edgeOf: 'pocket1' }] })
  return { cut: before.volume - after.volume, chamfered: evaluate() }
}

describe('engraved digits', () => {
  it.each(['5', '6', '8', '9'])('%s is cut, and a chamfer after it too', async (text) => {
    const { cut, chamfered } = await engraved(text)
    expect(cut).toBeGreaterThan(1)
    expect(chamfered.warnings.map((w) => w.code)).not.toContain('dfm.edgeBreakStale')
    expect(chamfered.breaks[0]).toMatchObject({ bevel: 'loops' })
  })
})
