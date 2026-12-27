// @module-tag heavy
// DF1562: Z0 of a tool is asked for only on a surface that lies level in the setup. The exported
// programs are replayed on the stock with Z0 set on the surface they name: before, a floor of
// another plane or the oblique stock top gave a program up to centimetres too deep or too high.
// Doc: docs/modes/z-reference.md#a-tilted-setup-df1562
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import {
  drill,
  facedTop,
  onPlane,
  planned,
  rect,
  type PlannedSetup,
  type Run,
} from './tilted-plan.fixture'
import type { ZeroedTool } from './zero-replay.fixture'

const level = (r: { all: readonly ZeroedTool[]; deeper: number }) => {
  for (const t of r.all) {
    expect(Math.abs(t.off), JSON.stringify(t)).toBeLessThan(1e-3)
    expect(t.onStock, JSON.stringify(t)).toBe(true)
  }
  expect(Math.abs(r.deeper)).toBeLessThan(5)
}

const tiltedFirst = async (run: Run, planId: string, setups: readonly PlannedSetup[]) => {
  const tilted = setups.find((x) => x.plane !== undefined)!
  await run('plan.setup.move', { planId, setupId: tilted.id, toIndex: 0 })
}

describe('Z0 in and beside a tilted setup, exported and replayed (DF1562)', () => {
  it('a faced top is no Z0 of a setup on a plane', async () => {
    const t = await planned([{ hinge: 'uMin', angle: 30 }], async (run, partId) => {
      await facedTop(run, partId)
      await onPlane(run, partId)
    })
    const r = await t.replay()
    level(r)
  }, 120_000)

  it('case 1: the floor on one plane is no Z0 of the setup on another', async () => {
    const t = await planned(
      [
        { hinge: 'uMin', angle: 15 },
        { hinge: 'vMin', angle: 10 },
      ],
      async (run, partId) => {
        await run('design.facing.add', { partId, on: 'plane1', depth: '2' })
        await onPlane(run, partId, 'plane2', '12')
      },
    )
    const r = await t.replay()
    level(r)
  }, 120_000)

  it('case 2: a floor on a plane is no Z0 of the top cut after it', async () => {
    const t = await planned(
      [{ hinge: 'uMin', angle: 15 }],
      async (run, partId) => {
        await run('design.facing.add', { partId, on: 'plane1', depth: '2' })
        await run('design.pocket.add', { partId, shape: rect('80', '30', '20'), depth: '3' })
        await drill(run, partId, undefined, '80')
      },
      (run, planId, setups) => tiltedFirst(run, planId, setups),
    )
    // the facing on the plane leaves nothing of the top
    const top = t.setups().find((x) => x.plane === undefined)!
    const e = expectErrCode(await t.file(top.id), 'plan.check')
    expect(e.issues.map((i) => i.rule)).toEqual(['none', 'none'])
    expect(e.message).toBe(
      'no level surface is left for tool 1 to touch off Z on after Facing 1 on a tilted plane: machine Top before it',
    )
  }, 120_000)

  it('case 3: a floor of another plane chosen in Z from stops the export', async () => {
    const t = await planned(
      [{ hinge: 'uMin', angle: 15 }],
      async (run, partId) => {
        await onPlane(run, partId)
        await run('design.pocket.add', { partId, shape: rect('80', '30', '20'), depth: '3' })
      },
      async (run, planId, setups) => {
        await tiltedFirst(run, planId, setups)
        const top = setups.find((x) => x.plane === undefined)!
        await run('plan.operation.update', {
          planId,
          planOperationId: top.operations[0]!.id,
          zRef: { surface: 'pocket1.floor' },
        })
      },
    )
    const top = t.setups().find((x) => x.plane === undefined)!
    const e = expectErrCode(await t.file(top.id), 'plan.check')
    expect(e.issues).toMatchObject([
      { rule: 'notLevel', params: { surface: 'pocket1.floor', fixSurface: 'stock.top' } },
    ])
    expect(e.issues[0]!.params!['candidates']).toMatch(/^stock\.top [\d.]+,[\d.]+$/)
    // back on the default, the top beside the cut on the plane
    expectOk(
      await t.run('plan.operation.update', {
        planId: t.planId,
        planOperationId: top.operations[0]!.id,
        zRef: null,
      }),
    )
    level(await t.replay())
  }, 120_000)

  it('names the plane where nothing is level', async () => {
    const t = await planned([{ hinge: 'uMax', angle: 20 }], async (run, partId) => {
      await run('design.pocket.add', {
        partId,
        on: 'plane1',
        shape: rect('70', '30', '20'),
        depth: '4',
      })
      await drill(run, partId, 'plane1', '80')
    })
    const r = await t.replay()
    level(r)
    const { text, tools } = r.of('plane1')
    // the hole first, then the pocket with another tool
    expect(tools.map((x) => x.surface)).toEqual([undefined, undefined])
    expect(text).toContain("(Z0 on the plane: 34.202 mm below the stock's highest point)")
    expect(text).toContain("(Set Z0 on the plane: 34.20 below the stock's highest point)")
    expect(text).toMatch(/M0 ;.*install T2 .* zero Z on the plane/)
    expect(text).not.toContain('Z0 for tool')
    expect(text).not.toContain('Raw stock')
  }, 120_000)

  it('counts the plane from the highest point earlier cuts left', async () => {
    const t = await planned([{ hinge: 'uMax', angle: 20 }], async (run, partId) => {
      await facedTop(run, partId)
      await drill(run, partId, 'plane1', '80')
    })
    const r = await t.replay()
    level(r)
    // the far edge of the faced top: 1 mm lower, seen along the plane's normal
    const left = 100 * Math.sin(Math.PI / 9) - Math.cos(Math.PI / 9)
    expect(r.of('plane1').text).toContain(
      `(Z0 on the plane: ${left.toFixed(3)} mm below the stock's highest point)`,
    )
    // the height left may be too small: what must stay over the stock counts from the raw one
    expect(r.of('plane1').text).toContain('(Raw stock: 34.202 mm above the plane)')
  }, 120_000)

  it('takes a floor on the plane itself for the tools after it', async () => {
    const t = await planned([{ hinge: 'uMax', angle: 20 }], async (run, partId) => {
      await run('design.pocket.add', {
        partId,
        on: 'plane1',
        shape: rect('70', '30', '24'),
        depth: '4',
      })
      // a smaller corner: a smaller tool, after the first
      await run('design.pocket.add', {
        partId,
        on: 'plane1',
        shape: { ...rect('90', '10', '8'), cornerRadius: '2.2' },
        depth: '3',
      })
    })
    const r = await t.replay()
    level(r)
    expect(r.of('plane1').tools.map((x) => x.surface)).toEqual([undefined, 'Pocket 1 floor'])
    expect(r.of('plane1').text).toContain('(Z0 of later tools: see each tool change)')
  }, 120_000)
})
