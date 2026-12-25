// Spec: docs/architecture/commands.md#kept-without-the-workholding (hardening DF1430): which plans
// share what does not depend on the workholding, and that a slice gives way.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { Stepped } from '../workers/steps'
import { keptAnswers } from './kept-by-content'
import { loadPlan } from './plan'
import { clamps, port, queryPlan } from './plan-queries.fixture'
import { inSlices } from './slices'
import { withoutHolding } from './unheld'
import { planZReferences } from './z-reference'

const SMALL = { pockets: 2, drills: 1, length: 160, width: 120 }

describe('a plan without its workholding', () => {
  it('is one object while only the workholding changes, another after any other edit', async () => {
    const p = await queryPlan(SMALL)
    const plan = () => expectOk(loadPlan(p.d.doc, p.planId, 'test'))
    const hold = (more: object) =>
      p.run('plan.workholding.set', { planId: p.planId, setupId: p.setupId, ...more })
    const first = plan()
    const view = withoutHolding(first)
    expect(view.setups.every((s) => s.workholding === undefined)).toBe(true)
    expect(withoutHolding(view) === view).toBe(true)
    const references = planZReferences(first, port)
    await hold({ items: clamps('30', '75') })
    expect(plan() === first).toBe(false)
    expect(withoutHolding(plan()) === view).toBe(true)
    expect(planZReferences(plan(), port) === references).toBe(true)
    await hold({ margin: '6' })
    expect(withoutHolding(plan()) === view).toBe(true)

    await p.feed(p.pocketOps()[0]!.id, 640)
    const fed = withoutHolding(plan())
    expect(fed === view).toBe(false)
    expect(fed.operations.map((o) => o.id)).toEqual(view.operations.map((o) => o.id))
    await p.undo()
    expect(withoutHolding(plan()) === view).toBe(true)
  })

  it('is the plan itself where its models may differ from its text, and with nothing kept', async () => {
    const p = await queryPlan(SMALL)
    const plan = expectOk(loadPlan(p.d.doc, p.planId, 'test'))
    const spread = { ...plan }
    expect(withoutHolding(spread) === spread).toBe(true)
    keptAnswers.on = false
    try {
      expect(withoutHolding(plan) === plan).toBe(true)
    } finally {
      keptAnswers.on = true
    }
  })
})

describe('work in slices', () => {
  /** Pieces of 10 ms each. */
  function* work(pieces: number): Stepped<number> {
    for (let i = 0; i < pieces; i++) {
      const until = performance.now() + 10
      while (performance.now() < until);
      yield
    }
    return pieces
  }

  it('lets others run in between, and ends the same', async () => {
    let turns = 0
    const other = setInterval(() => turns++, 1)
    expect(await inSlices(work(12), () => false)).toEqual({ value: 12 })
    clearInterval(other)
    expect(turns).toBeGreaterThan(1)
  })

  it('stops between two slices', async () => {
    let asked = 0
    expect(await inSlices(work(1000), () => ++asked > 2)).toBe('aborted')
  })
})
