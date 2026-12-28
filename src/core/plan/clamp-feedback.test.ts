// Hardening DF880–DF882 (40_clamp feedback, 2026-12-17): the user's aluminium clamp on a 3020
// (6200–29 300 rpm, 700 W, X/Y 3000 mm/min). The fixture is their project file (no personal data):
// Pocket 1 has a slope finish with a 90° V-bit, Pocket 3 a 1/8" single-flute end mill.
// - DF880: the slope pass's V-bit had no feeds ("Value not set" ×3, `feeds.noData`: a slot cut
//   does not fit a chamfer mill); it cuts with its cone now, so the calculator fills them.
// - DF881/DF882: a freshly applied built-in trips no check of ours (rubbing, chip load, long
//   stickout): fitted to the data and the stickout at resolution; aluminium at 200 m/min.
// Spec: docs/architecture/feeds-speeds.md#built-in-presets-fitted-to-the-plan-hardening-df882,
// docs/architecture/feeds-speeds.md#cones-on-decorative-and-slope-passes-hardening-df880
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createDispatcher, type Dispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeClock, fakeIds, uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { Library } from '../library/library'
import { createMemoryLibraryStorage } from '../library/memory-storage'
import { loadProjectFilesReset } from '../project/layout'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import { ownsTool } from './passes/fields'
import { passPresets } from './passes/preset'

const FIXTURE = new URL('../../../e2e/fixtures/clamp-40.dfyom', import.meta.url)
const POCKET_1 = 'planOp-071645a4-5863-457d-bbf7-b5b3b6ca5644'
const POCKET_3 = 'planOp-ae022ea4-d6c7-4fec-a863-15050a49422a'

/** The fixture's records (core stays environment-neutral: node's fs via the test's process). */
function files(): Map<string, string> {
  const proc = (
    globalThis as unknown as {
      process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL): Uint8Array } }
    }
  ).process
  const z = unzipSync(proc.getBuiltinModule('node:fs').readFileSync(FIXTURE))
  return new Map(
    Object.entries(z)
      .filter(([n]) => n !== 'manifest.json')
      .map(([n, b]) => [n, strFromU8(b)]),
  )
}

const region2d = nodeRegion2d()
async function open(): Promise<{ d: Dispatcher; planId: string }> {
  const { doc } = expectOk(loadProjectFilesReset(files()))
  const library = expectOk(await Library.open(createMemoryLibraryStorage()))
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc,
    ids: fakeIds(),
    clock: fakeClock(0),
    services: {
      library,
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    } as never,
  })
  return { d, planId: Object.keys(doc.plans)[0]! }
}

const ui = uiSource()
const warnings = (d: Dispatcher, planId: string): PlanWarning[] =>
  (expectOk(d.query('plan.warning.list', { planId }, ui)) as { value: { warnings: PlanWarning[] } })
    .value.warnings
/** A finding's identity across two evaluations. */
const key = (w: PlanWarning) => [w.code, w.rule, w.planOperationId, w.field].join('|')

describe('40_clamp (DF880–DF882)', () => {
  it('DF880: the slope finish’s V-bit gets feeds from the calculator, no value left unset', async () => {
    const { d, planId } = await open()
    const found = warnings(d, planId)
    expect(found.filter((w) => w.rule === 'unresolved' || w.code === 'feeds.noData')).toEqual([])
    // nor a check of ours on the values the calculator chose for it
    // (its touch-off by hand, on the little the slope leaves of the facing's floor, is none: DF1620)
    const own = found.filter((w) => w.field?.startsWith('passes.slope.') === true)
    expect(own.filter((w) => w.code !== 'plan.zRef')).toEqual([])
    const feeds = expectOk(
      d.query('plan.operation.feeds.get', { planId, planOperationId: `${POCKET_1}_slope` }, ui),
    ) as { value: { inputs: { engagement: unknown }; fields: Record<string, { value: number }> } }
    // the cone at its full depth, skimming the slope's 0.2 mm stock to leave
    expect(feeds.value.inputs.engagement).toMatchObject({ kind: 'chamfer', ap: 0.2 })
    expect(feeds.value.fields['spindleSpeed']!.value).toBeGreaterThan(6200)
    expect(feeds.value.fields['feedRate']!.value).toBeGreaterThan(0)
    expect(feeds.value.fields['plungeRate']!.value).toBeGreaterThan(0)
  })

  it('DF863: a lock on the slope pass pins the cone’s own value (DF880), not the cutting pass’s', async () => {
    const { d, planId } = await open()
    const slope = d.doc.plans[planId]!.setups.flatMap((s) => s.passes).find(
      (p) => p.type === 'slope' && p.targets.some((t) => t.op === POCKET_1),
    )!
    const rpm = (id: string) =>
      (
        expectOk(d.query('plan.operation.feeds.get', { planId, planOperationId: id }, ui)) as {
          value: { fields: Record<string, { value: number }> }
        }
      ).value.fields['spindleSpeed']!.value
    const cone = rpm(`${POCKET_1}_slope`)
    expect(cone).not.toBe(rpm(POCKET_1))
    expectOk(
      await d.dispatch(
        'plan.operation.update',
        {
          planId,
          planOperationId: POCKET_1,
          passes: [{ id: slope.id, feeds: { locks: { spindleSpeed: true } } }],
        },
        ui,
      ),
    )
    const after = d.doc.plans[planId]!.setups.flatMap((s) => s.passes).find(
      (p) => p.id === slope.id,
    )!
    expect(after.feeds?.locked).toEqual(['spindleSpeed'])
    expect(parseFloat(after.feeds!.overrides!.spindleSpeed!.source)).toBeCloseTo(cone, 0)
  })

  it('DF882: the aluminium clearing built-in on the 1/8" 1F: 200 m/min, a chip in the band', async () => {
    const { d, planId } = await open()
    const plan = d.doc.plans[planId]!
    const clear = plan.setups
      .flatMap((s) => s.passes)
      .find((p) => p.type === 'clear' && p.targets.some((t) => t.op === POCKET_3))!
    expectOk(
      await d.dispatch(
        'plan.operation.update',
        {
          planId,
          planOperationId: POCKET_3,
          passes: [{ id: clear.id, feeds: { preset: 'builtin-clear-flatendmill-aluminum' } }],
        },
        ui,
      ),
    )
    const feeds = expectOk(
      d.query('plan.operation.feeds.get', { planId, planOperationId: POCKET_3 }, ui),
    ) as {
      value: {
        inputs: { diameter: number }
        fields: Record<string, { value: number; source: string } | null>
        used: { vc: number; fz: number }
      }
    }
    const v = feeds.value
    expect(v.inputs.diameter).toBe(3.1)
    // 200 m/min on Ø3.1: 20 536 rpm (revision 1: 12 322; on the 1/4": the 6200 rpm floor)
    expect(v.fields['spindleSpeed']).toMatchObject({ value: 20536, source: 'preset' })
    // the ≤ 6 mm aluminium band (hobby): 0.0127–0.0254 mm per tooth
    expect(v.used.fz).toBeGreaterThanOrEqual(0.0127)
    expect(v.used.fz).toBeLessThanOrEqual(0.0254)
  })

  // the project opened and checked anew for every pass and built-in: 6 s alone
  it(
    'DF881: no built-in of the stock’s class trips a check on any pass it is offered for',
    { tags: ['heavy'] },
    async () => {
      const { d: d0, planId } = await open()
      const base = new Set(warnings(d0, planId).map(key))
      const plan0 = d0.doc.plans[planId]!
      let applied = 0
      for (const s of plan0.setups)
        for (const pass of s.passes) {
          const op = s.operations.find((o) => o.id === pass.targets[0]!.op)!
          const kind = plan0.design.part.operations.find(
            (o) => o.id === op.designOperationIds[0],
          )?.kind
          const tool = ownsTool(pass.type) ? (pass.tool ?? op.tool) : op.tool
          const ids = passPresets(plan0, tool, pass.type, [], 0, kind)
            .map((r) => r.candidate)
            .filter((c) => c.source === 'builtin' && c.id.endsWith('-aluminum'))
            .map((c) => c.id)
          for (const preset of ids) {
            const { d } = await open()
            expectOk(
              await d.dispatch(
                'plan.operation.update',
                { planId, planOperationId: op.id, passes: [{ id: pass.id, feeds: { preset } }] },
                ui,
              ),
            )
            const added = warnings(d, planId).filter(
              (w) => w.severity !== 'info' && !base.has(key(w)),
            )
            expect(
              added.map((w) => `${w.code}:${w.field ?? ''}`),
              `${preset} on ${pass.type}`,
            ).toEqual([])
            applied++
          }
        }
      expect(applied).toBeGreaterThan(20)
    },
  )
})
