// @module-tag heavy
// Standing material in a plan (hardening DF1115, user TG #1143): a narrow 45° pocket falling into
// a cleared one, whose clearing leaves the middle of the slope at full height. The clearing's
// toolpath is cut short here (its levels below the first two dropped), so the test holds whatever
// the generator does; the check reads the stock, not the generator.
// Spec: docs/modes/safe-links.md#standing-material-df1115
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { ensureToolpath, planUpstream } from '../toolpath/generate'
import type { Pass, Toolpath } from '../toolpath/model'
import { planOperationInputs } from './inputs'
import { port, sloped, vbit } from './passes/slope.fixture'

const RULES = ['materialStanding', 'floorStanding', 'nothingCut']

/** A pocket cleared to 7.8 mm and one `width` wide falling into it at 45°, finished by a V-bit. */
async function plan(width = 8.2) {
  const toolpaths = createToolpathCache()
  const workers = createInProcessWorkers({ region2d: () => Ok(port) })
  const services = { region2d: port, toolpaths, workers }
  const t = await sloped(
    [
      { center: ['40', '37'], length: '90', width: '30', depth: '7.8' },
      {
        center: ['40', `${22.5 - width / 2}`],
        length: '90',
        width: `${width}`,
        depth: '0.4',
        angle: '45°',
      },
    ],
    [vbit('6.35', '90°')],
    undefined,
    services as never,
  )
  const inputs = () => expectOk(planOperationInputs(t.s.d.doc, t.planId, undefined, port))
  const generate = async () => {
    const up = planUpstream(t.s.d.doc, t.planId, port)
    for (const i of inputs())
      expectOk(
        await ensureToolpath(
          toolpaths,
          workers as never,
          i,
          { signal: new AbortController().signal, progress: () => undefined },
          port,
          up,
        ),
      )
  }
  /** Replaces the cached toolpath of plan operation `n` by one with the passes `keep` chooses. */
  const keep = (n: number, passes: (p: Pass) => boolean) => {
    const i = inputs()[n]!
    const tp: Toolpath = toolpaths.get(i.inputHash)!
    toolpaths.set(t.planId, i.planOperationId, i.inputHash, {
      ...tp,
      passes: tp.passes.filter(passes),
    })
  }
  const found = () => t.warnings().filter((w) => RULES.includes(w.rule ?? ''))
  const exported = () =>
    exportPlan(t.s.d.doc, t.planId, services as never, {
      setupId: t.s.plan(t.planId).setups[0]!.id,
    })
  return { ...t, inputs, generate, keep, found, exported }
}

/** The deepest a pass goes. */
const lowest = (p: Pass) =>
  Math.min(...p.moves.map((m) => (m.kind === 'drill' ? m.bottom : m.to[2])))

describe('standing material in a plan (DF1115)', () => {
  it('a slope not cleared under its second level: refused before the V-bit goes in', async () => {
    const t = await plan()
    await t.generate()
    // Pocket 1's clearing, Pocket 2's, its slope finish
    expect(t.inputs().map((i) => i.decor?.type)).toEqual([undefined, undefined, 'slope'])
    t.keep(1, (p) => lowest(p) > -4)
    const standing = t.found().find((w) => w.rule === 'materialStanding')!
    expect(standing).toMatchObject({
      code: 'plan.check',
      severity: 'error',
      planOperationId: t.ops()[1]!.id,
      field: 'passes.clear.stepdown',
    })
    const p = standing.params as Record<string, number>
    expect(p['excess']).toBeGreaterThan(1)
    expect(p['area']).toBeGreaterThan(50)
    // named with its pass and setup, how much and where
    expect(standing.message).toMatch(
      /^Pocket 2 .*: the clearing leaves material up to [\d.]+ mm above the floor in Top at X/,
    )
    const r = await t.exported()
    expect(r.unwrapErr()).toMatchObject({ code: 'plan.check' })
    expect(r.unwrapErr().issues[0]).toMatchObject({
      rule: 'materialStanding',
      path: [t.ops()[1]!.id, 'cut'],
    })
  }, 120_000)

  it('a clearing without a cutting move is named and refused', async () => {
    const t = await plan()
    await t.generate()
    t.keep(1, () => false)
    expect(t.found().find((w) => w.rule === 'nothingCut')).toMatchObject({
      severity: 'error',
      planOperationId: t.ops()[1]!.id,
    })
    // refused for it, or before that for the slope finish that would cut under the material
    const r = (await t.exported()).unwrapErr()
    expect(r.code).toBe('plan.check')
    expect(['nothingCut', 'cutIntoMaterial']).toContain(r.issues[0]?.rule)
  }, 120_000)

  it('a slope finish without a cutting move over steps left by the clearing is named', async () => {
    const t = await plan(20)
    await t.generate()
    t.keep(2, () => false)
    expect(t.found()).toEqual([
      expect.objectContaining({
        rule: 'nothingCut',
        severity: 'warning',
        planOperationId: t.ops()[1]!.id,
        field: 'passes.slope.scallop',
      }),
    ])
  }, 120_000)

  it('a sound plan has no finding and exports', async () => {
    const t = await plan(20)
    await t.generate()
    expect(t.found()).toEqual([])
    const r = await t.exported()
    expect(r.isOk() ? 'ok' : r.unwrapErr().message).toBe('ok')
  }, 120_000)
})
