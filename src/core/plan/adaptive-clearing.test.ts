// @module-tag heavy
// Spec: docs/plans/proposal-adaptive-clearing.md#ac1-implementation-notes (AC1): the `clearing`
// key on a pocket's clearing pass, opt-in; absent, the resolved strategy, the input hash and the
// toolpath stay as they were (`offset` resolves as absent); `adaptive` sends even a v0.1 rectangle to the region
// generator with adaptive clearing. Through the plan's public commands.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { toGeneratorInputs } from '../toolpath/inputs'
import { generateRequest, type SingleRequest } from '../toolpath/request'
import { planOperationInputs } from './inputs'
import { planSetup } from './plan.fixture'
import { fieldsOf, OVERRIDABLE } from './passes/fields'

const port = nodeRegion2d()

async function setup() {
  const s = await planSetup()
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const update = (planOperationId: string, args: object) =>
    s.run('plan.operation.update', { planId, planOperationId, ...args })
  const listed = () =>
    (
      s.query('plan.operation.list', { planId }) as {
        operations: { id: string; kind: string; strategy: Record<string, number | string> }[]
      }
    ).operations
  // the test part's drills have no calculator data: their feeds entered (as finishing-passes.test.ts)
  for (const o of listed().filter((x) => x.kind === 'drilling'))
    await update(o.id, {
      passes: [
        { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
      ],
    })
  const pocket = listed().find((o) => o.kind === 'pocket')!
  const input = () =>
    expectOk(planOperationInputs(s.d.doc, planId, undefined, port)).find(
      (i) => i.planOperationId === pocket.id,
    )!
  const setClearing = (v: string | null) =>
    update(pocket.id, { passes: [{ id: `${pocket.id}.clear`, params: { clearing: v } }] })
  return { s, planId, pocket, listed, input, setClearing }
}

describe('clearing strategy (AC1)', () => {
  it(
    'adaptive is opt-in: offset or unset keep the hash; adaptive reaches the region generator',
    { timeout: 120_000 },
    async () => {
      const { pocket, listed, input, setClearing } = await setup()
      const before = input()
      expect(listed().find((o) => o.id === pocket.id)!.strategy['clearing']).toBeUndefined()

      await setClearing('adaptive')
      expect(listed().find((o) => o.id === pocket.id)!.strategy['clearing']).toBe('adaptive')
      const adaptive = input()
      expect(adaptive.inputHash).not.toBe(before.inputHash)
      const request = expectOk(toGeneratorInputs(adaptive, port)) as SingleRequest
      expect(request.kind).toBe('regionPocket')
      const strategies = (
        request as unknown as { inputs: { strategy: { clearing?: string } }[] }
      ).inputs.map((i) => i.strategy.clearing)
      expect(strategies[0]).toBe('adaptive')
      const tp = expectOk(generateRequest(request, undefined, () => Ok(port)))
      expect(tp.passes.some((p) => p.kind === 'rough')).toBe(true)

      // `offset` stored resolves as unset (the stored key still joins the hash, as `springPass:
      // off` does; the Passes tab clears the key for Offset); cleared, the hash is the one before
      await setClearing('offset')
      expect(listed().find((o) => o.id === pocket.id)!.strategy['clearing']).toBeUndefined()
      const offset = expectOk(toGeneratorInputs(input(), port)) as SingleRequest
      expect(offset.kind).toBe(expectOk(toGeneratorInputs(before, port)).kind)
      await setClearing(null)
      expect(input().inputHash).toBe(before.inputHash)
    },
  )

  it('is a key of the clearing and roughing passes of a pocket and (AC7) a profile', () => {
    expect(fieldsOf('clear', 'pocket')).toContain('clearing')
    expect(fieldsOf('rough', 'pocket')).toContain('clearing')
    expect(fieldsOf('walls', 'pocket')).not.toContain('clearing')
    expect(fieldsOf('profile', 'profile')).toContain('clearing')
    expect(fieldsOf('rough', 'profile')).toContain('clearing')
    expect(fieldsOf('clear', 'profile')).toContain('clearing')
    expect(fieldsOf('walls', 'profile')).not.toContain('clearing')
    expect(fieldsOf('clear', 'facing')).not.toContain('clearing')
    // pass-wide: a shared roughing pass clears all its targets one way
    expect(OVERRIDABLE.rough).not.toContain('clearing')
  })
})

describe('a profile’s slot cleared adaptively (AC7)', () => {
  it(
    'opt-in: unset keeps the hash; adaptive rates the feeds as adaptive and reaches the region generator',
    { timeout: 120_000 },
    async () => {
      const { s, planId, listed } = await setup()
      const profile = listed().find((o) => o.kind === 'profile')!
      const input = () =>
        expectOk(planOperationInputs(s.d.doc, planId, undefined, port)).find(
          (i) => i.planOperationId === profile.id,
        )!
      const setClearing = (v: string | null) =>
        s.run('plan.operation.update', {
          planId,
          planOperationId: profile.id,
          passes: [{ id: `${profile.id}.profile`, params: { clearing: v } }],
        })
      const before = input()
      await setClearing('adaptive')
      expect(listed().find((o) => o.id === profile.id)!.strategy['clearing']).toBe('adaptive')
      const request = expectOk(toGeneratorInputs(input(), port)) as SingleRequest
      expect(request.kind).toBe('regionProfile')
      const inp = (
        request as unknown as {
          inputs: { strategy: { clearing?: string }; cutting: { adaptive?: object } }[]
        }
      ).inputs[0]!
      expect(inp.strategy.clearing).toBe('adaptive')
      // rated as adaptive clearing (AC3): the slot values travel with it
      expect(inp.cutting.adaptive).toBeDefined()
      const tp = expectOk(generateRequest(request, undefined, () => Ok(port)))
      expect(tp.passes.some((p) => p.kind === 'rough')).toBe(true)
      await setClearing(null)
      expect(input().inputHash).toBe(before.inputHash)
    },
  )
})
