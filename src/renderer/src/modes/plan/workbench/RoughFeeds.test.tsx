// @module-tag heavy
// DF959: the Feeds group shows the shown pass's own feeds. With Roughing shown: its tool's values,
// among them the stepdown and stepover of a chamfer's terraces, entered, reset and undone there;
// one feeds level; with the cutting pass shown its own values again. A finding about a roughing
// field chooses the pass and focuses that field. Against the fake bridge bound to a real project
// runtime; axe on each state.
// Doc: docs/modes/roughing.md#the-roughing-passs-feeds-df959
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { operationPasses } from '../../../../../core/plan/passes/persisted'
import { planOpLabel } from '../../../../../core/plan/labels'
import { addRoughPass, opsOf, planSetup } from '../../../../../core/plan/plan.fixture'
import { App } from '../../../App'
import { createShell, ShellProvider } from '../../../shell/ShellContext'
import { createFakeBridge } from '../../../test/bridge'
import { openPlanInspector, typeInDock } from '../../../test/inspector'
import { expectNoAxeViolations, renderUi } from '../../../test/render'
import { usePlanStore } from '../plan-store'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

type Setup = Awaited<ReturnType<typeof planSetup>>
type Reveal = (planOperationId: string, field: string) => void

/** The Plan inspector of the operation cutting `design`, roughed. */
async function renderRoughed(
  design: string,
  o: { part?: false; build?: (s: Setup) => Promise<void> } = {},
) {
  const s = await planSetup(o.part === false ? { part: false } : undefined)
  await o.build?.(s)
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const op = () => opsOf(s.plan(planId)).find((x) => x.designOperationIds.includes(design))!
  const passId = await addRoughPass(s, planId, [op().id])
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  let reveal: Reveal = () => undefined
  const Probe = () => {
    const store = usePlanStore()
    reveal = (id, field) => store.getState().revealField(id, field)
    return null
  }
  const r = renderUi(
    <ShellProvider shell={shell}>
      <Probe />
      <App />
    </ShellProvider>,
  )
  const nav = screen.getByRole('navigation', { name: 'Navigator' })
  const label = planOpLabel(s.plan(planId).design.part, op())
  const list = await within(nav).findByRole('list', { name: 'Plan operations in machining order' })
  const row = await waitFor(() => {
    const b = [...list.querySelectorAll<HTMLElement>(':scope > li > button')].find((e) =>
      (e.textContent ?? '').startsWith(label),
    )
    expect(b).toBeDefined()
    return b!
  })
  await r.user.click(row)
  const inspector = await openPlanInspector()
  const show = async (name: string) => {
    const passes = await within(inspector).findByRole('list', { name: 'Passes of the operation' })
    await r.user.click(within(passes).getByRole('button', { name: new RegExp(`^${name}\\b`) }))
  }
  const group = (name: string) => within(inspector).findByRole('region', { name })
  const field = (g: HTMLElement, name: string) =>
    within(g).queryByLabelText<HTMLInputElement>(name, { selector: 'input' })
  const enter = async (g: HTMLElement, name: string, value: string) => {
    await r.user.clear(field(g, name)!)
    await typeInDock(r.user, field(g, name)!, `${value}{Enter}`)
  }
  const pass = (type: string) => operationPasses(s.plan(planId), op()).find((p) => p.type === type)!
  return {
    ...r,
    s,
    planId,
    op,
    passId,
    bridge,
    inspector,
    show,
    group,
    field,
    enter,
    pass,
    reveal: (id: string, f: string) => act(() => reveal(id, f)),
  }
}

const slottedCountersink = async (s: Setup) => {
  await s.run('library.tool.add', {
    values: {
      name: 'V-bit 12',
      type: 'chamferMill',
      diameter: '12',
      angle: '90',
      fluteLength: '10',
      overallLength: '50',
      fluteCount: '2',
    },
  })
  await s.run('design.hole.add', {
    partId: s.partId,
    center: ['50', '30'],
    fastener: 'M6',
    type: 'countersink',
    slotLength: '10',
  })
  await s.run('project.apply', {})
}

const FIELDS = ['Spindle speed', 'Feed rate', 'Plunge rate', 'Stepdown', 'Stepover']

describe('the roughing pass’s feeds (DF959)', () => {
  it('a countersink: the shown pass’s own values; the roughing’s stepdown is entered, reset, undone', async () => {
    const t = await renderRoughed('hole1_countersink', { part: false, build: slottedCountersink })
    await t.show('Chamfer')
    const cut = await t.group('Feeds and speeds')
    expect(FIELDS.filter((f) => t.field(cut, f) !== null)).toEqual(FIELDS.slice(0, 3))
    const values = FIELDS.slice(0, 3).map((f) => t.field(cut, f)!.value)

    await t.show('Roughing')
    const rough = await t.group('Roughing feeds')
    expect(within(t.inspector).queryByRole('region', { name: 'Feeds and speeds' })).toBeNull()
    expect(FIELDS.filter((f) => t.field(rough, f) !== null)).toEqual(FIELDS)
    expect(FIELDS.slice(0, 3).map((f) => t.field(rough, f)!.value)).not.toEqual(values)
    // the feeds level once
    expect(within(t.inspector).getAllByRole('combobox', { name: /level/i })).toHaveLength(1)
    // the stepdown the terraces take
    const row = () =>
      (
        t.s.query('plan.operation.list', { planId: t.planId }) as {
          operations: { id: string; feeds: { stepdown: { value: number } | null } }[]
        }
      ).operations.find((o) => o.id === `${t.op().id}_rough`)!.feeds.stepdown!.value
    const before = t.field(rough, 'Stepdown')!.value
    expect(parseFloat(before)).toBeCloseTo(row(), 3)
    await expectNoAxeViolations()

    const chamfer = JSON.stringify(t.pass('chamfer'))
    await t.enter(rough, 'Stepdown', '0.4')
    await waitFor(() =>
      expect(t.pass('rough').feeds?.overrides?.stepdown).toMatchObject({ source: '0.4' }),
    )
    expect(JSON.stringify(t.pass('chamfer'))).toBe(chamfer)
    await waitFor(() => expect(row()).toBe(0.4))
    await act(() => t.s.undo())
    expect(t.pass('rough').feeds?.overrides?.stepdown).toBeUndefined()
    await act(() => t.s.redo())

    const slot = rough.querySelector<HTMLElement>('[data-plan-field="stepdown"]')!
    await t.user.click(await within(slot).findByRole('button', { name: /Reset/ }))
    await waitFor(() => expect(t.pass('rough').feeds?.overrides?.stepdown).toBeUndefined())
    await waitFor(() => expect(t.field(rough, 'Stepdown')!.value).toBe(before))

    await t.show('Chamfer')
    const again = await t.group('Feeds and speeds')
    expect(FIELDS.slice(0, 3).map((f) => t.field(again, f)!.value)).toEqual(values)
  })

  it('a pocket: the roughing’s values and level; a finding opens its field; off says Off', async () => {
    const t = await renderRoughed('pocket1')
    await t.show('Clearing')
    expect(await t.group('Feeds and speeds')).toBeInTheDocument()

    // a finding about a roughing field chooses the pass and focuses the field
    t.reveal(t.op().id, 'passes.rough.stepdown')
    const rough = await t.group('Roughing feeds')
    await waitFor(() => expect(t.field(rough, 'Stepdown')).toHaveFocus())
    expect(FIELDS.filter((f) => t.field(rough, f) !== null)).toEqual(FIELDS)
    t.reveal(t.op().id, 'passes.rough.tool')
    await waitFor(() =>
      expect(within(t.inspector).getByRole('combobox', { name: 'Roughing tool' })).toHaveFocus(),
    )
    t.reveal(t.op().id, 'passes.rough.stockRadial')
    await waitFor(() => expect(screen.getByLabelText('Stock to leave, walls')).toHaveFocus())

    const clear = JSON.stringify(t.pass('clear'))
    await t.enter(rough, 'Stepdown', '0.8')
    await waitFor(() => expect(t.pass('rough').feeds?.overrides).toHaveProperty('stepdown'))
    expect(JSON.stringify(t.pass('clear'))).toBe(clear)
    await t.user.click(within(rough).getByRole('combobox', { name: 'Level' }))
    await t.user.click(await screen.findByRole('option', { name: 'Conservative' }))
    await waitFor(() => expect(t.pass('rough').feeds?.level).toBe('conservative'))
    expect(JSON.stringify(t.pass('clear'))).toBe(clear)

    await t.s.run('plan.operation.update', {
      planId: t.planId,
      planOperationId: t.op().id,
      passes: [{ id: t.passId, enabled: false }],
    })
    const off = await t.group('Roughing feeds')
    await waitFor(() => expect(within(off).getByText('Off')).toBeInTheDocument())
    expect(t.field(off, 'Stepdown')).toBeNull()
    await expectNoAxeViolations()
  })
})
