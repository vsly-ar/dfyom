// @module-tag heavy
// Plan-only edits in the UI (task E3b) against the fake bridge bound to a real project runtime
// (core plan fixture): the "Part (plan copy)" group from the shared Design field components,
// "Edited in plan" and "Revert to design", read-only in draft with the hint, the rebuild that
// discards plan edits confirmed with their count, and the snapshot scene drawing the plan's own
// part (its evaluation pushed per plan). The viewport canvas is stubbed. DF118 follow-up: a
// construction surface of the plan's part shows the design inspector's note in the plan copy.
// Doc: docs/modes/plan-v0.2.md#plan-only-edits-and-the-snapshot-scene,
// docs/conventions/ui.md#design-and-plan-controls-v02
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { planSetup, type PlanSetup } from '../../../../core/plan/plan.fixture'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { openInspectorGroup } from '../../test/inspector'
import { useModeScene } from '../ModePanels'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

const facingId = (s: PlanSetup) => s.part().operations.find((o) => o.kind === 'facing')!.id

async function renderPlan(setup?: (s: PlanSetup, planId: string) => Promise<void>) {
  const s = await planSetup()
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  await setup?.(s, planId)
  const bridge = createFakeBridge()
  bridge.bind(s.d, 'p1', { file: '/p/plate.dfyom' })
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  const inspector = () => screen.getByRole('complementary', { name: 'Inspector' })
  const callsOf = (name: string) => bridge.calls.filter((c) => c.name === name).map((c) => c.args)
  const rows = () =>
    within(nav())
      .getByRole('list', { name: 'Plan operations in machining order' })
      .querySelectorAll(':scope > li > button')
  /** Selects the facing row and returns the plan copy group. */
  const facingCopy = async () => {
    await waitFor(() => expect(rows().length).toBeGreaterThan(0))
    await r.user.click(rows()[0]!)
    await within(inspector()).findByRole('heading', { name: 'Facing 1' })
    // v0.7 PW5: the plan copy is a closed accordion of the operation inspector
    return openInspectorGroup(r.user, inspector(), 'Part (plan copy)')
  }
  return { ...r, shell, s, planId, bridge, nav, inspector, callsOf, rows, facingCopy }
}

describe('Plan-only edits', () => {
  it('edits the plan copy in a settled plan, shows "Edited in plan" and reverts to design', async () => {
    const t = await renderPlan((s, planId) => s.toStatus(planId, 'settledDesign'))
    const group = await t.facingCopy()
    // DF1501: closed it holds no fields
    const title = within(group).getByRole('button', { name: /^Part \(plan copy\)/ })
    await t.user.click(title)
    expect(within(group).queryByLabelText('Depth', { selector: 'input' })).toBeNull()
    await t.user.click(title)
    expect(
      within(group).getByText('Changes here apply to this plan only, not to the design.'),
    ).toBeInTheDocument()
    expect(within(group).queryByText('Edited in plan')).toBeNull()
    const depth = within(group).getByLabelText('Depth', { selector: 'input' })
    await t.user.clear(depth)
    await t.user.type(depth, '1.5{Enter}')
    await waitFor(() =>
      expect(t.callsOf('plan.design.operation.update')).toEqual([
        { planId: t.planId, operationId: facingId(t.s), depth: '1.5' },
      ]),
    )
    // the design is untouched; the plan's part has the edit
    const planOp = t.s.plan(t.planId).design.part.operations.find((o) => o.id === facingId(t.s))!
    expect((planOp as { depth: { source: string } }).depth.source).toBe('1.5')
    expect(t.s.part().operations.find((o) => o.kind === 'facing')).not.toEqual(planOp)
    await within(group).findByText('Edited in plan')
    await expectNoAxeViolations()

    await t.user.click(within(group).getByRole('button', { name: 'Revert to design' }))
    await waitFor(() => expect(within(group).queryByText('Edited in plan')).toBeNull())
    expect(t.callsOf('plan.design.operation.revert')).toEqual([
      { planId: t.planId, planOperationId: t.s.plan(t.planId).setups[0]!.operations[0]!.id },
    ])
    expect(within(group).queryByRole('button', { name: 'Revert to design' })).toBeNull()
  })

  it('shows the plan copy read-only in a draft plan, with the hint to settle the design', async () => {
    const t = await renderPlan()
    const group = await t.facingCopy()
    expect(
      within(group).getByText(
        'This plan follows the design while it is a draft. To edit this operation for this plan only, set the plan status to settled design.',
      ),
    ).toBeInTheDocument()
    expect(within(group).getByLabelText('Depth', { selector: 'input' })).toHaveAttribute('readonly')
  })

  it('UXP13: Show in Design and Show in Plan select the matching item, from header and row menu', async () => {
    const t = await renderPlan()
    await t.facingCopy()
    await t.user.click(within(t.inspector()).getByRole('button', { name: 'Show in Design' }))
    expect(t.shell.ui.getState()).toMatchObject({ mode: 'design' })
    expect(t.shell.ui.getState().selection.design).toBe(facingId(t.s))
    await within(t.inspector()).findByRole('heading', { name: 'Facing 1' })

    // back from another operation: the plan's own operation, not the one left selected there
    act(() => t.shell.ui.getState().select('design', 'pocket1'))
    await within(t.inspector()).findByRole('heading', { name: 'Pocket 1' })
    await t.user.click(within(t.inspector()).getByRole('button', { name: 'Show in Plan' }))
    const pocket = t.s
      .plan(t.planId)
      .setups[0]!.operations.find((o) => o.designOperationIds[0] === 'pocket1')!
    expect(t.shell.ui.getState()).toMatchObject({ mode: 'plan' })
    expect(t.shell.ui.getState().selection.plan).toBe(pocket.id)
    await within(t.inspector()).findByRole('heading', { name: 'Pocket 1' })
    await expectNoAxeViolations()

    fireEvent.contextMenu([...t.rows()].find((b) => b.textContent?.startsWith('Facing 1'))!)
    await t.user.click(await screen.findByRole('menuitem', { name: 'Show in Design' }))
    expect(t.shell.ui.getState().selection.design).toBe(facingId(t.s))
  })

  it('QL4: the mode switch takes a new selection along, back and forth', async () => {
    const t = await renderPlan()
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
    const ui = () => t.shell.ui.getState()
    const mode = (name: string) =>
      t.user.click(
        within(screen.getByRole('radiogroup', { name: 'Mode' })).getByRole('radio', { name }),
      )
    const opOf = (id: string) =>
      t.s.plan(t.planId).setups[0]!.operations.find((o) => o.designOperationIds[0] === id)!.id
    await t.user.click([...t.rows()].find((b) => b.textContent?.startsWith('Pocket 1'))!)
    await mode('Design')
    expect(ui()).toMatchObject({ mode: 'design', selection: { design: 'pocket1' } })
    // the plan shown is remembered with its selection, though nobody chose it
    await waitFor(() =>
      expect(t.bridge.projectViews.get('/p/plate.dfyom')).toEqual({
        mode: 'design',
        planId: t.planId,
        selection: opOf('pocket1'),
      }),
    )
    await within(t.inspector()).findByRole('heading', { name: 'Pocket 1' })
    act(() => ui().select('design', facingId(t.s)))
    // through Run too, by the keys
    await t.user.keyboard('{Control>}3{/Control}')
    await t.user.keyboard('{Control>}2{/Control}')
    expect(ui()).toMatchObject({ mode: 'plan', selection: { plan: opOf(facingId(t.s)) } })

    // the first click on the row carried over keeps it, the next deselects it
    const facingRow = () => [...t.rows()].find((b) => b.textContent?.startsWith('Facing 1'))!
    await t.user.click(facingRow())
    expect(ui().selection.plan).toBe(opOf(facingId(t.s)))
    await t.user.click(facingRow())
    expect(ui().selection.plan).toBeNull()

    // nothing chosen anew: each mode keeps its own (a setup has no design item)
    const setup = t.s.plan(t.planId).setups[0]!.id
    act(() => ui().select('plan', setup))
    await mode('Design')
    expect(ui().selection.design).toBe(facingId(t.s))
    await mode('Plan')
    expect(ui().selection.plan).toBe(setup)
    // nor does clearing one clear the other
    await mode('Design')
    act(() => ui().select('design', null))
    await mode('Plan')
    expect(ui().selection.plan).toBe(setup)
  })

  it('UXP13: no way to Design once the operation is gone there; none to a plan without it', async () => {
    const t = await renderPlan(async (s, planId) => {
      await s.toStatus(planId, 'settledDesign')
      const { partId } = s
      await s.run('design.operation.remove', { partId, operationId: 'profile1' })
      await s.run('design.facing.add', { partId, on: 'stock.bottom', depth: '0.5' })
      await s.run('project.apply', {})
    })
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
    await t.user.click([...t.rows()].find((b) => b.textContent?.startsWith('Profile 1'))!)
    await within(t.inspector()).findByRole('heading', { name: 'Profile 1' })
    expect(within(t.inspector()).queryByRole('button', { name: 'Show in Design' })).toBeNull()

    const added = t.s.part().operations.at(-1)!
    act(() => {
      t.shell.ui.getState().setMode('design')
      t.shell.ui.getState().select('design', added.id)
    })
    await within(t.inspector()).findByRole('heading', { name: added.name })
    expect(within(t.inspector()).queryByRole('button', { name: 'Show in Plan' })).toBeNull()
  })

  it('confirms a rebuild that discards plan-only edits, naming their count', async () => {
    const t = await renderPlan(async (s, planId) => {
      await s.toStatus(planId, 'settledDesign')
      await s.run('plan.design.operation.update', { planId, operationId: facingId(s), depth: '1' })
      await s.run('design.facing.update', {
        partId: s.partId,
        operationId: facingId(s),
        depth: '2',
      })
    })
    const rebuild = await within(t.nav()).findByRole('button', { name: 'Rebuild plan' })
    await t.user.click(rebuild)
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Rebuild discards 1 plan-only edit')
    await t.user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(t.callsOf('plan.rebuild')).toEqual([])

    await t.user.click(within(t.nav()).getByRole('button', { name: 'Rebuild plan' }))
    const again = await screen.findByRole('alertdialog')
    await t.user.click(within(again).getByRole('button', { name: 'Rebuild plan' }))
    await waitFor(() =>
      expect(t.callsOf('plan.rebuild')).toEqual([{ planId: t.planId, discardPlanEdits: true }]),
    )
    await waitFor(() =>
      expect(
        within(t.nav()).queryByText('The design changed since this plan was made.'),
      ).toBeNull(),
    )
  })
})

describe('Construction surfaces in the plan copy (DF118 follow-up)', () => {
  it("shows the On note from the plan part's own evaluation", async () => {
    const t = await renderPlan()
    const pocket = t.s.part().operations.find((o) => o.kind === 'pocket')!
    const drilling = t.s.part().operations.find((o) => o.kind === 'drilling')!
    // the plan part's evaluation: the pocket's face (the facing floor) cut away by a drilling
    act(() =>
      t.bridge.emitEvaluation({
        key: 'p1',
        partId: t.s.partId,
        planId: t.planId,
        status: 'done',
        inputHash: 'p',
        mesh: {
          positions: new Float32Array(9),
          indices: new Uint32Array([0, 1, 2]),
          triangleSurface: new Uint32Array([0]),
          surfaces: ['stock.top'],
          construction: [
            {
              surface: pocket.on,
              consumedBy: [drilling.id],
              referencedBy: [{ operationId: pocket.id, param: 'on' }],
              patch: { direction: '+z', z: -0.5, loops: [] },
            },
          ],
        },
      }),
    )
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
    const row = [...t.rows()].find((b) => b.textContent?.includes(pocket.name))!
    await t.user.click(row)
    await within(t.inspector()).findByRole('heading', { name: pocket.name })
    const group = await openInspectorGroup(t.user, t.inspector(), 'Part (plan copy)')
    expect(
      await within(group).findByText(
        `Cut away by ${drilling.name} · still measured from its level`,
      ),
    ).toBeVisible()
    expect(within(group).getByRole('combobox', { name: /^On/ })).toHaveAccessibleDescription(
      /A construction surface: later cuts remove it/,
    )
  })
})

describe('Snapshot scene', () => {
  const mesh = (surface: string) => ({
    positions: new Float32Array(9),
    indices: new Uint32Array([0, 1, 2]),
    triangleSurface: new Uint32Array([0]),
    surfaces: [surface],
  })

  it("draws the plan's part (its own evaluation) with edited operations tinted", async () => {
    const s = await planSetup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    await s.toStatus(planId, 'settledDesign')
    await s.run('plan.design.operation.update', { planId, operationId: facingId(s), depth: '1' })
    const bridge = createFakeBridge()
    bridge.bind(s.d, 'p1', { file: '/p/plate.dfyom' })
    const shell = createShell(bridge)
    let scene: ReturnType<typeof useModeScene> | undefined
    function Probe(): null {
      scene = useModeScene('plan')
      return null
    }
    render(
      <ShellProvider shell={shell}>
        <Probe />
      </ShellProvider>,
    )
    await waitFor(() => expect(shell.replica.getState().status).toBe('open'))
    const key = 'p1' // the fake bridge's default binding
    act(() => {
      bridge.emitEvaluation({
        key,
        partId: s.partId,
        status: 'done',
        inputHash: 'd',
        mesh: mesh('design'),
      })
      bridge.emitEvaluation({
        key,
        partId: s.partId,
        planId,
        status: 'done',
        inputHash: 'p',
        mesh: mesh('plan'),
      })
    })
    await waitFor(() => expect(scene?.mesh?.surfaces).toEqual(['plan']))
    expect(scene?.status).toBe('done')
    expect([...(scene?.tinted ?? [])]).toEqual([facingId(s)])
    expect(scene?.stock).not.toBeNull()
  })
})
