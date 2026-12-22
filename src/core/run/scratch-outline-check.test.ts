// @module-tag heavy
// Scratch outline SO7: `run.scratchOutline.check` on the test plan without a machine (the stock
// loop with the tool in the spindle, the part loops, a chosen tool, the refusals) and as a listed
// agent tool within the `tools/list` budget.
// Spec: docs/plans/proposal-scratch-outline.md#agent-api
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { PRIMER } from '../agent/primer'
import { SESSION_TOOLS } from '../agent/session'
import { buildAgentTools, mcpToolList, TOOLS_LIST_BUDGET_CHARS } from '../agent/tools'
import { createAppScopeRegistry, createProjectRegistry } from '../commands/registry'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { planSetup } from '../plan/plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()

interface Checked {
  tool: { id: string; name: string }
  groove: number
  notes: { rule: string; message: string }[]
  summary: {
    title: string
    extent: { x: [number, number]; y: [number, number] }
    bottom: number
    passes: number
  }
  findings: unknown[]
  travelChecked: boolean
}

async function plan() {
  const s = await planSetup({ services: { region2d } })
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const check = async (args: object) =>
    s.d.query('run.scratchOutline.check', { planId, ...args }, ui).map((o) => o.value as Checked)
  return { s, planId, check }
}

describe('run.scratchOutline.check (SO7)', () => {
  it('the stock outline with the tool in the spindle at the setup start, no machine', async () => {
    const { s, planId, check } = await plan()
    const r = expectOk(await check({}))
    const first = s.plan(planId).setups[0]!.operations.find((o) => o.tool)!.tool!
    expect(r.tool.id).toBe(first)
    expect(r.groove).toBeGreaterThan(0)
    // the 100 × 60 stock, the tool centre gap + w/2 inside
    const inset = 1 + r.groove / 2
    expect(r.summary.extent.x[0]).toBeCloseTo(inset - r.groove / 2, 6)
    expect(r.summary.extent.x[1]).toBeCloseTo(100 - inset + r.groove / 2, 6)
    expect(r.summary.title).toMatch(/^outline 92 x 52 mm, 0\.1 mm deep/)
    expect(r.summary.bottom).toBeCloseTo(-0.1, 9)
    expect(r).toMatchObject({ travelChecked: false, findings: [] })
    expect(r).not.toHaveProperty('lines')
  })

  it('the part outline too (both), deeper, with another gap', async () => {
    const { check } = await plan()
    const stock = expectOk(await check({}))
    const r = expectOk(await check({ outline: 'both', depth: 0.2, gap: 2 }))
    expect(r.summary.bottom).toBeCloseTo(-0.2, 9)
    // the stock loop and the part's runs (clipped where they would leave the stock top)
    expect(r.summary.passes).toBeGreaterThan(stock.summary.passes)
    expect(r.notes.map((n) => n.rule)).toContain('offStock')
  })

  it('a chosen tool of the plan; refusals: no such setup, a drill', async () => {
    const { s, planId, check } = await plan()
    const p = s.plan(planId)
    const tools = [...new Set(p.setups.flatMap((x) => x.operations.flatMap((o) => o.tool ?? [])))]
    const named = (id: string) => p.snapshots.find((x) => x.id === id)
    const drill = tools.find((id) => /drill/i.test(JSON.stringify(named(id))))
    const mill = tools.find((id) => id !== drill)!
    expect(expectOk(await check({ toolId: mill })).tool.id).toBe(mill)
    expectErrCode(await check({ setupId: 'nope' }), 'input.malformed')
    if (drill !== undefined) expectErrCode(await check({ toolId: drill }), 'input.malformed')
  })

  it('is an agent tool the primer names, not a listed one; tools/list stays within its budget', () => {
    const tools = expectOk(
      buildAgentTools(
        { app: expectOk(createAppScopeRegistry()), project: expectOk(createProjectRegistry()) },
        SESSION_TOOLS,
      ),
    )
    const listed = mcpToolList(tools)
    expect(listed.map((t) => t.name)).not.toContain('run_scratchOutline_check')
    expect(tools.map((t) => t.name)).toContain('run.scratchOutline.check')
    expect(PRIMER).toContain('run_scratchOutline_check')
    expect(JSON.stringify({ tools: listed }).length).toBeLessThan(TOOLS_LIST_BUDGET_CHARS)
  })
})
