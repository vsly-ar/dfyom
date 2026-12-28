// @module-tag heavy
// DF1169: a chamfer beside a slope left in steps is refused with a way out: the finding names the
// slope's operation and the library's tool for it, and the slope finish it asks for exports.
// Doc: docs/modes/edge-chamfers.md#a-sloped-face-left-in-steps
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { deg, len, libraryInput } from '../library/library.fixture'
import { planOf, slope, ui, type Features } from './left-out.fixture'
import { flat6 } from './plan.fixture'

const long = { ...flat6(), name: 'Long', fluteLength: len('60'), overallLength: len('100') }
const vbit = {
  ...flat6(),
  name: 'V 6',
  type: 'chamferMill',
  angle: deg('90'),
  fluteLength: len('6'),
}
const ball = { ...long, name: 'Ball 6', type: 'ballEndMill' }
/** A 2 mm bevel on the hole in a 16.2 mm wide sloped pocket. */
const wedge: Features = [
  ...slope(5),
  ['edgeBreak', { width: '2', targets: [{ edgeOf: 'pocket2' }] }],
]
const planned = (tools: readonly object[]) =>
  planOf(wedge, { mill: false, tools: [vbit, long, ...tools] })

describe('a chamfer beside a slope left in steps (DF1169)', () => {
  it('the finding asks for a ball end mill, then offers the slope finish, which exports', async () => {
    const p = await planned([])
    await p.evaluate()
    await p.generate()
    const sloped = p.d.doc.plans[p.planId]!.setups.flatMap((x) => x.operations).find((o) =>
      o.designOperationIds.includes('pocket1'),
    )!
    const finding = () =>
      p.findings().find((w) => w.rule === 'cutIntoMaterial' && w.planOperationId === p.op().id)
    expect(finding()?.params).toMatchObject({ stepsOf: sloped.id, stepsWidest: 8.1 })
    expect(finding()?.params).not.toHaveProperty('stepsTool')
    expect(finding()?.message).toMatch(/still stands in steps: add a slope pass/)
    await expect(p.export()).rejects.toThrow(/still stands in steps: add a slope pass/)

    expectOk(await p.d.dispatch('library.tool.add', { values: libraryInput(ball) }, ui))
    expect(finding()?.params).toMatchObject({ stepsOf: sloped.id, stepsTool: 'Ball 6' })
    expect(finding()?.params).not.toHaveProperty('stepsWidest')

    // the edit the fix button sends (finding-fixes.ts)
    await p.run('plan.operation.update', {
      planOperationId: sloped.id,
      passes: [{ type: 'slope', enabled: true }],
    })
    await p.evaluate()
    await p.generate()
    expect(finding()).toBeUndefined()
    // DF1641: switched off, the finding says the pass is there; the same edit switches it on
    const slope = async (enabled: boolean) => {
      await p.run('plan.operation.update', {
        planOperationId: sloped.id,
        passes: [{ type: 'slope', enabled }],
      })
      await p.evaluate()
      await p.generate()
    }
    await slope(false)
    expect(finding()?.params).toMatchObject({ stepsPass: 'off', stepsTool: 'Ball 6' })
    await slope(true)
    expect(finding()).toBeUndefined()
    expect((await p.export()).length).toBeGreaterThan(0)
  }, 180_000)

  it('with a ball in the library the narrow floor has its slope finish from the start', async () => {
    const p = await planned([ball])
    await p.evaluate()
    await p.generate()
    expect(p.findings().filter((w) => w.rule === 'cutIntoMaterial')).toEqual([])
    expect((await p.export()).length).toBeGreaterThan(0)
  }, 180_000)
})
