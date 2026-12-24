// @module-tag heavy
// The plan inspector's Strategy group and "Show calculation" (v0.2, strategy editing phase 1)
// against the fake bridge bound to a real project runtime (core plan fixture): choices as
// segmented controls, the drilling cycle by tool type with "Use default" on a cycle that no
// longer fits, lengths and angles with their default or entered source, which parameters show,
// read-only plans, and the calculator's inputs, derivation and values at use.
// Doc: docs/conventions/ui.md#plan-mode-task-37 (Strategy, Calculation), #testing
import { screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { flatPassArgs, opsOf, planSetup, type PlanSetup } from '../../../../core/plan/plan.fixture'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, WINDOW_SOURCE, type FakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { openDockTab, showPass, shownPassParams, typeInDock } from '../../test/inspector'
import { untipped } from '../../test/help-coverage'
import { flatOperation } from '../../../../core/plan/passes/persisted'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

/** The plan operation machining a design operation. */
const planOp = (s: PlanSetup, planId: string, design: string) =>
  opsOf(s.plan(planId)).find((o) => o.designOperationIds[0] === design)!

async function renderPlan(
  setup?: (s: PlanSetup, planId: string) => Promise<void>,
  onBridge?: (bridge: FakeBridge, s: PlanSetup, planId: string) => void,
) {
  const s = await planSetup()
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  await setup?.(s, planId)
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  onBridge?.(bridge, s, planId)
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
  // PW4: plan.operation.update sends `passes`; read back flat (flatPassArgs)
  const callsOf = (name: string) =>
    bridge.calls
      .filter((c) => c.name === name)
      .map((c) => (name === 'plan.operation.update' ? flatPassArgs(c.args) : c.args))
  const rows = () =>
    within(nav())
      .getByRole('list', { name: 'Plan operations in machining order' })
      .querySelectorAll(':scope > li > button')
  /**
   * Select the row of a design operation name; returns the params of its pass `pass` (default:
   * the first) in the Plan dock's Passes tab (v0.7 PW5).
   */
  const open = async (name: string, pass?: string) => {
    await waitFor(() => expect(rows().length).toBeGreaterThan(0))
    const row = [...rows()].find((b) => (b.textContent ?? '').startsWith(name))!
    await r.user.click(row)
    await within(inspector()).findByRole('heading', { name })
    if (pass !== undefined) return showPass(r.user, pass)
    return shownPassParams()
  }
  const strategyOf = (design: string) =>
    flatOperation(s.plan(planId), planOp(s, planId, design)).strategy
  return { ...r, s, planId, bridge, inspector, callsOf, open, strategyOf }
}

const radio = (group: HTMLElement, label: string, name: string) =>
  within(within(group).getByRole('radiogroup', { name: label })).getByRole('radio', { name })

describe('Plan dock: pass params', () => {
  it('HL5: every pass field has its help tip; More › opens its article', async () => {
    const t = await renderPlan()
    for (const [op, pass] of [
      ['Pocket 1', undefined],
      ['Walls', 'Walls'],
      ['Drilling 1', undefined],
      ['Profile 1', undefined],
    ] as const) {
      if (op === 'Walls') await showPass(t.user, 'Walls')
      else await t.open(op, pass)
      // the whole Passes tab: the pass's fields and the roughing and feeds groups; the pass
      // list's enable boxes are named by their pass (a tooltip, not a field)
      const tab = await openDockTab('Passes')
      const r = untipped(
        tab,
        (el) =>
          el.closest('[aria-label="Passes of the operation"]') !== null ||
          // the shared pass's bar groups its buttons, its (i) beside them
          /^Shared by /.test(el.getAttribute('aria-label') ?? ''),
        true,
      )
      expect(r.missing, `${op} ${pass ?? ''}`).toEqual([])
      expect(r.checked).toBeGreaterThanOrEqual(2)
    }
    const group = await t.open('Pocket 1', 'Walls')
    const field = within(group)
      .getByLabelText('Finishing allowance', { selector: 'input' })
      .closest<HTMLElement>('[data-help-article]')!
    expect(field).toHaveAttribute('data-help-article', 'pass-strategy#finishing-allowance')
    await t.user.hover(within(field).getByTestId('field-info'))
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent(/Typical0\.2 mm/)
    await expectNoAxeViolations()
    await t.user.click(within(tip).getByRole('button', { name: /More/ }))
    expect(t.bridge.helpOpens.at(-1)).toBe('pass-strategy#finishing-allowance')
  })

  it('pocket: choices commit one command each; only parameters that apply show', async () => {
    const t = await renderPlan()
    const group = await t.open('Pocket 1')
    const g = within(group)
    // resolved defaults: climb, helix entry with its diameter and ramp angle
    expect(radio(group, 'Cut direction', 'Climb')).toBeChecked()
    expect(radio(group, 'Entry', 'Helix')).toBeChecked()
    expect(g.getByLabelText('Helix diameter', { selector: 'input' })).toBeInTheDocument()
    expect(g.getByLabelText('Ramp angle', { selector: 'input' })).toHaveValue('3°')

    await t.user.click(radio(group, 'Cut direction', 'Conventional'))
    await waitFor(() => expect(t.strategyOf('pocket1').direction).toBe('conventional'))
    expect(t.callsOf('plan.operation.update')).toContainEqual(
      expect.objectContaining({ strategy: { direction: 'conventional' } }),
    )

    // plunge entry: no helix diameter, no ramp angle
    await t.user.click(radio(group, 'Entry', 'Plunge'))
    await waitFor(() => expect(t.strategyOf('pocket1').entry).toBe('plunge'))
    await waitFor(() =>
      expect(g.queryByLabelText('Helix diameter', { selector: 'input' })).toBeNull(),
    )
    expect(g.queryByLabelText('Ramp angle', { selector: 'input' })).toBeNull()
    await expectNoAxeViolations()
  })

  it('AC1: the clearing pass’s Strategy select, Offset by default; Adaptive sets it, Offset clears it', async () => {
    const t = await renderPlan()
    const group = await t.open('Pocket 1')
    const g = within(group)
    const strategy = () => g.getByRole('combobox', { name: 'Strategy' })
    expect(strategy()).toHaveTextContent(/^Offset$/)
    // its (i) leads to the pass strategy article's section; no native title
    const field = strategy().closest<HTMLElement>('[data-help-article]')!
    expect(field).toHaveAttribute('data-help-article', 'pass-strategy#clearing-strategy')
    expect(strategy()).not.toHaveAttribute('title')
    // opened from the keyboard (jsdom's 0 × 0 layout, as the drilling cycle)
    strategy().focus()
    await t.user.keyboard('{Enter}')
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent)
    expect(options).toEqual(['Offset', 'Adaptive'])
    await t.user.click(screen.getByRole('option', { name: 'Adaptive' }))
    await waitFor(() => expect(t.strategyOf('pocket1').clearing).toBe('adaptive'))
    expect(t.callsOf('plan.operation.update')).toContainEqual(
      expect.objectContaining({ strategy: { clearing: 'adaptive' } }),
    )
    await waitFor(() => expect(strategy()).toHaveTextContent(/^Adaptive$/))
    await expectNoAxeViolations()
    strategy().focus()
    await t.user.keyboard('{Enter}')
    await t.user.click(await screen.findByRole('option', { name: 'Offset' }))
    await waitFor(() => expect(t.strategyOf('pocket1').clearing).toBeUndefined())
  })

  it('lengths show their default; an entered value says so and returns with "Use default"', async () => {
    const t = await renderPlan()
    // v0.7 PW5: the finishing parameters are the Walls pass's (open, no More row)
    const group = await t.open('Pocket 1', 'Walls')
    const g = within(group)
    const allowance = g.getByLabelText('Finishing allowance', { selector: 'input' })
    expect(allowance).toHaveValue('0.2 mm')
    // a default is a tag on the title row, its sentence the field's description (DF105)
    expect(allowance).toHaveAccessibleDescription(/Default: worked out/)
    expect(g.getByLabelText('Finish stepdown', { selector: 'input' })).toBeInTheDocument()

    // no finishing pass: the finish stepdown goes
    await t.user.clear(allowance)
    await typeInDock(t.user, allowance, '0{Enter}')
    await waitFor(() =>
      expect(t.callsOf('plan.operation.update')).toContainEqual(
        expect.objectContaining({ strategy: { finishAllowance: '0' } }),
      ),
    )
    await waitFor(() =>
      expect(g.queryByLabelText('Finish stepdown', { selector: 'input' })).toBeNull(),
    )
    await g.findByText('Entered')
    await t.user.click(g.getByRole('button', { name: 'Use default' }))
    await waitFor(() => expect(t.strategyOf('pocket1').finishAllowance).toBeUndefined())
    await g.findByLabelText('Finish stepdown', { selector: 'input' })
  })

  it('DF136 H2 (Q208): the thin-wall hint at the Walls pass’s Finish stepdown; its fix sets 3 mm', async () => {
    // the hint needs a pattern and the 2D port: injected into the real warning list here (its
    // core rule is tested in plan/heatsink-pins-toolpaths.test.ts)
    const t = await renderPlan(undefined, (bridge, s, planId) => {
      const op = planOp(s, planId, 'pocket1')
      bridge.handle('plan.warning.list', async (args) => {
        const r = await s.d.queryAsync('plan.warning.list', args, WINDOW_SOURCE)
        const value = r.unwrap().value as { warnings: unknown[] }
        return {
          ok: true,
          revision: s.d.revision,
          value: {
            ...value,
            warnings: [
              ...value.warnings,
              {
                code: 'plan.thinWallFinish',
                severity: 'info',
                message: 'pattern1: pins of 3 mm are finished in levels of 8 mm',
                planOperationId: op.id,
                field: 'strategy.finishStepdown',
                rule: 'thinWallFinish',
                params: {
                  feature: 'pattern1',
                  web: 3,
                  what: 'pins',
                  finishStepdown: 8,
                  suggested: 3,
                },
              },
            ],
          },
        }
      })
    })
    const group = await t.open('Pocket 1', 'Walls')
    const g = within(group)
    // DF228 RL10: the finding's title at the field, its sentence behind the (i) and hidden text
    expect(
      (await g.findAllByText(/The pins are 3.00 mm thin and finished in levels of 8.00 mm/)).length,
    ).toBeGreaterThan(0)
    await t.user.click(g.getByRole('button', { name: /^Use 3/ }))
    await waitFor(() =>
      expect(t.callsOf('plan.operation.update')).toContainEqual(
        expect.objectContaining({
          strategy: { finishStepdown: expect.stringMatching(/^3(\.0+)? mm$/) },
        }),
      ),
    )
  })

  it('drilling: the cycle offers what fits the tool; a cycle that no longer fits has "Use default"', async () => {
    const t = await renderPlan(async (s, planId) => {
      const op = planOp(s, planId, 'drill1')
      const assign = (id: string) =>
        s.run('plan.tool.assign', { planId, planOperationId: op.id, toolLibraryItemId: id })
      await assign(s.tools.flat4)
      await s.run('plan.operation.update', {
        planId,
        planOperationId: op.id,
        passes: [{ params: { cycle: 'helix' } }],
      })
      // another tool: the stored helical boring no longer fits a drill
      await assign(s.tools.drill6)
    })
    const group = await t.open('Drilling 1')
    const g = within(group)
    const cycle = g.getByRole('combobox', { name: 'Cycle' })
    expect(cycle).toHaveTextContent('Helical boring (doesn’t fit the tool)')
    // helical boring shows its pitch and ramp angle; a through hole its breakthrough
    expect(g.getByLabelText('Helix pitch', { selector: 'input' })).toBeInTheDocument()
    expect(g.getByLabelText('Breakthrough', { selector: 'input' })).toBeInTheDocument()
    expect(g.queryByLabelText('Peck depth', { selector: 'input' })).toBeNull()
    await t.user.click(g.getByRole('button', { name: 'Use default' }))
    await waitFor(() => expect(t.strategyOf('drill1').cycle).toBeUndefined())
    // the default for a drill: peck, as the through hole is deeper than 3 × D
    await waitFor(() =>
      expect(g.getByRole('combobox', { name: 'Cycle' })).toHaveTextContent(/^Peck$/),
    )

    // a drill offers simple, peck and chip break (opened from the keyboard: jsdom's 0 × 0 layout
    // gives a click in the dock to the shell's splitter)
    g.getByRole('combobox', { name: 'Cycle' }).focus()
    await t.user.keyboard('{Enter}')
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent)
    expect(options).toEqual(['Simple', 'Peck', 'Chip break'])
    await t.user.click(screen.getByRole('option', { name: 'Chip break' }))
    await waitFor(() => expect(t.strategyOf('drill1').cycle).toBe('chipBreak'))
    await g.findByLabelText('Peck depth', { selector: 'input' })
    expect(g.getByLabelText('Chip-break retract', { selector: 'input' })).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('through profile: cut depth and breakthrough are linked (DF23)', async () => {
    const t = await renderPlan()
    const group = await t.open('Profile 1')
    const g = within(group)
    const depth = g.getByLabelText('Cut depth', { selector: 'input' })
    const breakthrough = g.getByLabelText('Breakthrough', { selector: 'input' })
    const material = Number.parseFloat(
      String(depth.getAttribute('value') ?? (depth as HTMLInputElement).value),
    )
    const extra = Number.parseFloat((breakthrough as HTMLInputElement).value)
    expect(material - extra).toBeGreaterThan(0)
    // entering the depth stores the breakthrough below the material
    await t.user.clear(depth)
    await typeInDock(t.user, depth, `${material - extra + 2}{Enter}`)
    await waitFor(() =>
      expect(t.callsOf('plan.operation.update')).toContainEqual(
        expect.objectContaining({ strategy: { breakthrough: '2 mm' } }),
      ),
    )
    await waitFor(() => expect(breakthrough).toHaveValue('2 mm'))
    // shallower than the material is refused at the field
    await t.user.clear(depth)
    await typeInDock(t.user, depth, '1{Enter}')
    await waitFor(() => expect(depth).toHaveAttribute('aria-invalid', 'true'))
    expect(t.callsOf('plan.operation.update')).toHaveLength(1)
    await expectNoAxeViolations()
  })

  it('DF256 facing: Overshoot is a main field; Clip to work area commits X, then X Y', async () => {
    const t = await renderPlan()
    const group = await t.open('Facing 1')
    const g = within(group)
    // not behind the More row
    expect(g.queryByRole('button', { name: /More/ })).toBeNull()
    expect(g.getByLabelText('Overshoot', { selector: 'input' })).toBeVisible()
    expect(radio(group, 'Clip to work area', 'Off')).toBeChecked()
    await t.user.click(radio(group, 'Clip to work area', 'X'))
    await waitFor(() => expect(t.strategyOf('facing1').workAreaClip).toBe('x'))
    expect(t.callsOf('plan.operation.update')).toContainEqual(
      expect.objectContaining({ strategy: { workAreaClip: 'x' } }),
    )
    await t.user.click(radio(group, 'Clip to work area', 'X Y'))
    await waitFor(() => expect(t.strategyOf('facing1').workAreaClip).toBe('xy'))
    await t.user.click(radio(group, 'Clip to work area', 'Off'))
    await waitFor(() => expect(t.strategyOf('facing1').workAreaClip).toBe('off'))
    await expectNoAxeViolations()
  })

  it('FP1 facing: Crosshatch from the finish pattern, its fields in the Floor group, one undo step', async () => {
    const t = await renderPlan()
    await t.open('Facing 1')
    const tab = await openDockTab('Passes')
    const floor = () => within(tab).getByRole('region', { name: 'Floor' })
    const strategy = () => t.strategyOf('facing1')
    const passes = () =>
      t.s
        .plan(t.planId)
        .setups[0]!.passes.filter((p) => p.type === 'floor')
        .map((p) => [p.enabled, p.params.floorPattern, p.tool])
    // in the facing's own params, small pictures with their names
    const facing = within(tab).getByRole('region', { name: 'Facing' })
    expect(radio(facing, 'Finish pattern', 'Lines')).toBeChecked()
    expect(facing.querySelectorAll('svg[data-pattern="crosshatch"] path')).toHaveLength(2)
    expect(within(tab).queryByRole('region', { name: 'Floor' })).toBeNull()
    const before = passes()
    const updates = () => t.bridge.calls.filter((c) => c.name === 'plan.operation.update').length

    // one command adds or switches on the floor pass and sets its pattern
    await t.user.click(radio(facing, 'Finish pattern', 'Crosshatch'))
    await waitFor(() => expect(strategy().floorPattern).toBe('crosshatch'))
    expect(updates()).toBe(1)
    expect(radio(facing, 'Finish pattern', 'Crosshatch')).toBeChecked()
    await within(tab).findByRole('region', { name: 'Floor' })
    const g = () => within(floor())
    expect(await g().findByLabelText('Angle', { selector: 'input' })).toHaveValue('45°')
    expect(g().getByLabelText('Second angle', { selector: 'input' })).toHaveValue('135°')
    expect(g().getByLabelText('Floor allowance', { selector: 'input' })).toHaveValue('0.05 mm')
    expect(g().getByLabelText('Stepover', { selector: 'input' })).toBeVisible()
    expect(g().getByRole('combobox', { name: 'Floor tool' })).toHaveTextContent('Operation’s tool')
    expect(g().queryByRole('radiogroup', { name: 'Pattern' })).toBeNull()
    const tips = untipped(floor(), () => false, true)
    expect(tips.missing).toEqual([])
    await expectNoAxeViolations()

    // one undo step brings the rows back
    await t.s.undo()
    await waitFor(() => expect(passes()).toEqual(before))
  })

  it('FP6 pocket: Offset or a pattern from its picture; no floor tool, no Both ways', async () => {
    const t = await renderPlan()
    await t.open('Pocket 1')
    const tab = await openDockTab('Passes')
    const clearing = within(tab).getByRole('region', { name: 'Clearing' })
    expect(radio(clearing, 'Finish pattern', 'Offset')).toBeChecked()
    expect(clearing.querySelectorAll('svg[data-pattern="offset"] path').length).toBeGreaterThan(2)
    expect(within(clearing).queryByRole('radio', { name: 'Lines' })).toBeNull()
    await t.user.click(radio(clearing, 'Finish pattern', 'Crosshatch'))
    await waitFor(() => expect(t.strategyOf('pocket1').floorPattern).toBe('crosshatch'))
    const g = within(await within(tab).findByRole('region', { name: 'Floor' }))
    expect(await g.findByLabelText('Angle', { selector: 'input' })).toHaveValue('45°')
    expect(g.getByLabelText('Floor allowance', { selector: 'input' })).toHaveValue('0.05 mm')
    expect(g.getByLabelText('Stepover', { selector: 'input' })).toBeVisible()
    expect(g.queryByRole('combobox', { name: 'Floor tool' })).toBeNull()
    expect(g.queryByRole('radiogroup', { name: 'Both ways' })).toBeNull()
    await expectNoAxeViolations()
    await t.user.click(radio(clearing, 'Finish pattern', 'Offset'))
    await waitFor(() => expect(t.strategyOf('pocket1').floorPattern).toBeUndefined())
  })

  it('FP2 facing: Rings from its picture; the Floor group has the centre, not the angles', async () => {
    const t = await renderPlan()
    await t.open('Facing 1')
    const tab = await openDockTab('Passes')
    const facing = within(tab).getByRole('region', { name: 'Facing' })
    expect(
      facing.querySelector('svg[data-pattern="rings"] path')?.getAttribute('d')?.match(/A/g)
        ?.length,
    ).toBeGreaterThan(10)
    await t.user.click(radio(facing, 'Finish pattern', 'Rings'))
    await waitFor(() => expect(t.strategyOf('facing1').floorPattern).toBe('rings'))
    const floor = within(await within(tab).findByRole('region', { name: 'Floor' }))
    for (const name of ['Centre X', 'Centre Y'])
      expect(floor.getByLabelText(name, { selector: 'input' })).toHaveValue('0 mm')
    expect(floor.queryByLabelText('Angle', { selector: 'input' })).toBeNull()
    expect(floor.queryByRole('radiogroup', { name: 'Both ways' })).toBeNull()
  })

  it('FP3 facing: Outline rings from its picture; the Floor group has Morph', async () => {
    const t = await renderPlan()
    await t.open('Facing 1')
    const tab = await openDockTab('Passes')
    const facing = within(tab).getByRole('region', { name: 'Facing' })
    await t.user.click(radio(facing, 'Finish pattern', 'Outline rings'))
    await waitFor(() => expect(t.strategyOf('facing1').floorPattern).toBe('outlineRings'))
    const floor = within(await within(tab).findByRole('region', { name: 'Floor' }))
    const morph = floor.getByLabelText('Morph', { selector: 'input' })
    expect(morph).toHaveValue('2')
    expect(floor.queryByLabelText('Centre X', { selector: 'input' })).toBeNull()
    await t.user.clear(morph)
    await t.user.type(morph, '3{Enter}')
    await waitFor(() => expect(t.strategyOf('facing1').morph).toBe(3))
  })

  it('FP1 facing: the floor pass takes a tool of its own, its values from its own run', async () => {
    const t = await renderPlan()
    const facing = await t.open('Facing 1')
    await t.user.click(radio(facing, 'Finish pattern', 'Crosshatch'))
    await waitFor(() => expect(t.strategyOf('facing1').floorPattern).toBe('crosshatch'))
    const group = await showPass(t.user, 'Floor')
    const g = within(group)
    const tool = () => g.getByRole('combobox', { name: 'Floor tool' })
    await waitFor(() => expect(tool()).toBeEnabled())
    tool().focus()
    await t.user.keyboard('{Enter}')
    const options = await screen.findAllByRole('option')
    expect(options.length).toBeGreaterThan(1)
    const name = options.at(-1)!.textContent!
    await t.user.click(options.at(-1)!)
    await waitFor(() =>
      expect(
        t.s.plan(t.planId).setups[0]!.passes.find((p) => p.type === 'floor')?.tool,
      ).toBeDefined(),
    )
    await waitFor(() => expect(tool()).toHaveTextContent(name))
    expect(await g.findByLabelText('Stickout', { selector: 'input' })).toBeVisible()
    expect(await g.findByLabelText('Stepover', { selector: 'input' })).toBeVisible()
    expect(g.getByLabelText('Angle', { selector: 'input' })).toHaveValue('45°')
    await expectNoAxeViolations()
  })

  it('facing in a finalized plan: choices disabled, lengths read-only', async () => {
    const t = await renderPlan((s, planId) => s.toStatus(planId, 'finalized'))
    const group = await t.open('Facing 1')
    const g = within(group)
    expect(radio(group, 'Pattern', 'Zigzag')).toBeDisabled()
    expect(radio(group, 'Rows along', 'X')).toBeChecked()
    expect(g.getByLabelText('Overshoot', { selector: 'input' })).toHaveAttribute('readonly')
    expect(g.queryByRole('button', { name: 'Use default' })).toBeNull()
  })
})

describe('Plan dock: calculation', () => {
  it('shows the calculator inputs, the derivation of each value and the values at use', async () => {
    const t = await renderPlan(async (s, planId) => {
      await s.run('plan.operation.update', {
        planId,
        planOperationId: planOp(s, planId, 'pocket1').id,
        passes: [{ feeds: { auto: true } }],
      })
    })
    await t.open('Pocket 1')
    const insp = within(await openDockTab('Feeds'))
    const toggle = insp.getByRole('button', { name: 'Show calculation' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(t.callsOf('plan.operation.feeds.get')).toEqual([])
    await t.user.click(toggle)
    const region = await insp.findByRole('region', { name: 'Calculation' })
    const r = within(region)
    await r.findByText('Aluminium')
    expect(r.getByText('Carbide')).toBeInTheDocument()
    expect(r.getByText('Slot (full width)')).toBeInTheDocument()
    // calculator values carry their formulas
    const steps = r.getByRole('list', { name: 'How feed rate is calculated' })
    expect(steps).toHaveTextContent('vf = n · z · fz · RCTF · ACTF')
    expect(r.getByRole('list', { name: 'How spindle speed is calculated' })).toBeInTheDocument()
    // stepover is the strategy's: a value without a derivation
    expect(r.queryByRole('list', { name: 'How stepover is calculated' })).toBeNull()
    for (const term of ['Surface speed', 'Chip load after chip thinning', 'Chip thinning'])
      expect(r.getByText(term)).toBeInTheDocument()
    // DF74: the finishing pass's own feed at the 0.2 mm allowance
    const finish = within(r.getByRole('region', { name: 'Finishing pass' }))
    for (const term of ['Finishing feed', 'Finishing chip load', 'Finishing chip thinning'])
      expect(finish.getByText(term)).toBeInTheDocument()
    expect(finish.getByText('0.2 mm')).toBeInTheDocument()
    expect(t.callsOf('plan.operation.feeds.get')).toContainEqual({
      planId: t.planId,
      planOperationId: planOp(t.s, t.planId, 'pocket1').id,
    })
    await expectNoAxeViolations()
    await t.user.click(insp.getByRole('button', { name: 'Hide calculation' }))
    expect(insp.queryByRole('region', { name: 'Calculation' })).toBeNull()
  })

  it('without calculator data it says why', async () => {
    const t = await renderPlan(async (s, planId) => {
      await s.run('plan.tool.assign', {
        planId,
        planOperationId: planOp(s, planId, 'drill1').id,
        toolLibraryItemId: s.tools.drill6,
      })
    })
    await t.open('Drilling 1')
    const insp = within(await openDockTab('Feeds'))
    await t.user.click(insp.getByRole('button', { name: 'Show calculation' }))
    const region = await insp.findByRole('region', { name: 'Calculation' })
    await within(region).findByText(/^No calculator data: /)
    expect(within(region).getByText('not set')).toBeInTheDocument()
  })
})
