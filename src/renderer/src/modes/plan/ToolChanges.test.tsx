// @module-tag heavy
// "Tool changes" in the setup inspector (hardening DF66) against the fake bridge bound to a real
// project runtime (core plan fixture plus a bottom facing: setups Bottom, Top): the runs with tool,
// operations and time, the count (the tool kept from Bottom is no change), a run reordered as a
// block by Alt+↑/↓ and by its grip (one `plan.operation.move { count }`), a refused move, read-only.
// Doc: docs/conventions/ui.md#design-and-plan-controls-v02, docs/modes/plan-v0.4.md#tool-changes-per-setup-hardening-df66
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { libraryInput } from '../../../../core/library/library.fixture'
import { addRoughPass, flat6, planSetup, type PlanSetup } from '../../../../core/plan/plan.fixture'
import type { CallReply } from '../../../../shared/preload-api'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { dragTo, gripOf, layOutRows } from '../../test/reorder'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

// the vendored 2D module read from the repo root (jsdom has no file: import.meta.url)
const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
  }
).process.getBuiltinModule('node:fs')
const nodeRegion2d = () =>
  loadRegion2dSync(fs.readFileSync('vendor/cavalier-contours/cavalier_contours.wasm')).expect(
    'the vendored 2D module loads',
  )

const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })

const toolpath = {
  planOperationId: 'x',
  tool: 't',
  spindleSpeed: 1000,
  passes: [{ kind: 'rough', moves: [{ kind: 'rapid', to: [0, 0, 5] }] }],
  stats: {
    cutLength: 1,
    rapidLength: 0,
    estimatedSeconds: 65,
    // DF225 U2: 50 + 5 + 10 s
    byClass: {
      cutting: { seconds: 50, length: 1200 },
      entry: { seconds: 5, length: 30 },
      nonCutting: { seconds: 10, length: 450 },
    },
  },
}

async function renderTop(
  setup?: (s: PlanSetup, planId: string) => Promise<void>,
  opts: {
    zRefs?: boolean
    bridge?: (b: ReturnType<typeof createFakeBridge>, s: PlanSetup, planId: string) => void
    plan?: (s: PlanSetup, planId: string) => Promise<void>
  } = {},
) {
  // DF69: Z references need the 2D regions (without them `zRefs` is empty: no "Z from")
  const s = await planSetup(opts.zRefs === true ? { services: { region2d: nodeRegion2d() } } : {})
  await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
  await setup?.(s, '')
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  await opts.plan?.(s, planId)
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  bridge.handle('plan.toolpath.get', () => ok({ toolpath, stale: false }))
  opts.bridge?.(bridge, s, planId)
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
  const setupList = () => within(nav()).getByRole('list', { name: 'Setups in machining order' })
  await waitFor(() => expect(setupList().querySelectorAll(':scope > li').length).toBe(2))
  const topRow = setupList().querySelectorAll<HTMLElement>(':scope > li > div > button')[1]!
  await r.user.click(topRow)
  const runList = () =>
    within(inspector()).getByRole('list', { name: 'Tool runs of Top in machining order' })
  const runs = () => [...runList().querySelectorAll<HTMLElement>(':scope > li')]
  await waitFor(() => expect(runs().length).toBeGreaterThan(0))
  const plan = () => s.plan(planId)
  const top = () => plan().setups[1]!
  const callsOf = (name: string) => bridge.calls.filter((c) => c.name === name).map((c) => c.args)
  return { ...r, s, planId, plan, top, inspector, runList, runs, callsOf }
}

const designOrder = (ops: readonly { designOperationIds: readonly string[] }[]) =>
  ops.map((o) => o.designOperationIds.join('+'))

describe('Tool changes (DF66)', () => {
  it('QoL DF369: the run\u2019s tool opens Replace tool; a choice assigns it to the whole run', async () => {
    const t = await renderTop()
    const run = t.runs()[1]!
    const ids = t
      .top()
      .operations.filter(
        (o) => o.designOperationIds[0]?.startsWith('drill') && o.designOperationIds[0] !== 'drill2',
      )
      .map((o) => o.id)
    await t.user.click(within(run).getByRole('button', { name: 'Replace Drill 6 in 2 operations' }))
    const items = await screen.findAllByRole('menuitem')
    expect(items.length).toBeGreaterThan(0)
    await t.user.click(items[0]!)
    await waitFor(() => expect(t.callsOf('plan.tool.assign')).toHaveLength(1))
    expect(t.callsOf('plan.tool.assign')[0]).toMatchObject({
      planId: t.planId,
      planOperationId: ids[0],
      also: [ids[1]],
    })
    await expectNoAxeViolations(t.inspector())
  })

  it('lists the tool runs with tool, operations and time; the kept tool is no change', async () => {
    const t = await renderTop()
    // Top: Flat 6 (facing) · Drill 6 (2 drillings) · Flat 4 · Bull 6 (pocket) · Flat 6 (profile)
    expect(designOrder(t.top().operations)).toEqual([
      'facing1',
      'drill1',
      'drill3+drill4',
      'drill2',
      'pocket1',
      'profile1',
    ])
    const runs = t.runs()
    expect(runs).toHaveLength(5)
    expect(runs[0]).toHaveTextContent('Flat 6')
    expect(runs[0]).toHaveTextContent('Ø 6 mm · Flat end mill')
    expect(runs[0]).toHaveTextContent('Facing 1')
    // Bottom ends with Flat 6 too (DF65): it stays in the spindle
    expect(runs[0]).toHaveTextContent('Stays in the spindle from Bottom')
    expect(runs[1]).toHaveTextContent('Drill 6')
    expect(runs[1]).toHaveTextContent('Drilling 1, Drilling 3, Drilling 4')
    expect(runs[4]).toHaveTextContent('Profile 1')
    expect(within(t.inspector()).getByRole('region', { name: 'Tools' })).toHaveTextContent(
      '4 changes',
    )
    // every toolpath is current: 2 × 65 s for the drill run
    await waitFor(() => expect(runs[1]).toHaveTextContent('2 min 10 s'))
    // DF225 U2: the run's time and length by move class
    const classes = runs[1]!.querySelector('dl')!
    expect(classes).toHaveTextContent('Cutting1 min 40 s2.4 m')
    expect(classes).toHaveTextContent('Entry10 s60 mm')
    expect(classes).toHaveTextContent('Non-cutting20 s900 mm')
    // the setup's time in the Overview: six operations of 65 s, by class below it
    const overview = within(t.inspector()).getByRole('region', { name: 'Overview' })
    expect(overview).toHaveTextContent('TimeAbout 6 min 30 s without tool changes')
    expect(overview).toHaveTextContent('Cutting5 min7.2 m')
    expect(overview).toHaveTextContent('Non-cutting1 min2.7 m')
    await expectNoAxeViolations(t.inspector())
  })

  // DF945: docs/modes/plan-v0.1.md#stickout-in-the-plan-df945
  it('shows each run’s stickout in the plan, what decides it behind the (i); a set one too', async () => {
    const t = await renderTop()
    const top = t.top().operations
    const stickout = (id: string) =>
      (
        t.s.query('plan.operation.list', { planId: t.planId }) as {
          operations: { id: string; stickout: number }[]
        }
      ).operations.find((r) => r.id === id)!.stickout
    await waitFor(() =>
      expect(t.runs()[1]).toHaveTextContent(`Stickout ${stickout(top[1]!.id)} mm`),
    )
    expect(t.runs()[0]).toHaveTextContent(`Stickout ${stickout(top[0]!.id)} mm`)
    expect(t.runs()[4]).toHaveTextContent(`Stickout ${stickout(top[5]!.id)} mm`)
    // never a need beside it, never "exact" without a laser
    for (const run of t.runs()) expect(run).not.toHaveTextContent(/needs|exact/i)
    const info = within(t.runs()[1]!).getByRole('button', { name: 'About Stickout' })
    expect(info).toHaveAccessibleDescription(/This tool goes [\d.]+ mm to [\d.]+ mm out\./)

    await act(() =>
      t.s.run('plan.operation.update', {
        planId: t.planId,
        planOperationId: top[1]!.id,
        stickout: '33',
      }),
    )
    await waitFor(() => expect(t.runs()[1]).toHaveTextContent('Stickout 33 mm'))
    expect(
      within(t.runs()[1]!).getByRole('button', { name: 'About Stickout' }),
    ).toHaveAccessibleDescription(/Set in the plan\. Recommended: [\d.]+ mm\./)
    await expectNoAxeViolations(t.inspector())
  })

  it('moves a run as a block with Alt+↑/↓ and by its grip, one move each', async () => {
    const t = await renderTop()
    const [, drill1] = t.top().operations
    t.runs()[1]!.focus()
    await t.user.keyboard('{Alt>}{ArrowDown}{/Alt}')
    await waitFor(() =>
      expect(designOrder(t.top().operations)).toEqual([
        'facing1',
        'drill2',
        'drill1',
        'drill3+drill4',
        'pocket1',
        'profile1',
      ]),
    )
    expect(t.callsOf('plan.operation.move')).toEqual([
      { planId: t.planId, planOperationId: drill1!.id, count: 2, toIndex: 2 },
    ])
    expect(await screen.findByText('Moved Drill 6 to position 3 of 5.')).toBeInTheDocument()
    expect(document.activeElement).toBe(t.runs()[2])
    // ↑/↓ move the focus between runs
    await t.user.keyboard('{ArrowUp}')
    expect(document.activeElement).toBe(t.runs()[1])
    // the drill run (now 3rd) dragged back above Flat 4 (rows 30 px apart: gap 1)
    const restore = layOutRows()
    try {
      dragTo(gripOf(t.runs()[2]!), 35)
      await waitFor(() => expect(designOrder(t.top().operations)[1]).toBe('drill1'))
    } finally {
      restore()
    }
    expect(t.callsOf('plan.operation.move').at(-1)).toEqual({
      planId: t.planId,
      planOperationId: drill1!.id,
      count: 2,
      toIndex: 1,
    })
    expect(designOrder(t.top().operations)[3]).toBe('drill2')
  })

  it('shows why a move is refused and keeps the order', async () => {
    const t = await renderTop(async (s) => {
      // a hole on the pocket floor without a tool: a run of its own that must follow the pocket
      await s.run('design.drilling.add', {
        partId: s.partId,
        on: 'pocket1.floor',
        center: ['50', '30'],
        diameter: '3',
        bottom: 'flat',
        depth: '2',
      })
    })
    const before = designOrder(t.top().operations)
    expect(before.indexOf('drill5')).toBe(before.indexOf('pocket1') + 1)
    const runs = t.runs()
    expect(runs).toHaveLength(6)
    expect(runs[4]).toHaveTextContent('No tool')
    runs[4]!.focus()
    await t.user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    expect(await within(t.inspector()).findByText(/^Not moved: /)).toBeInTheDocument()
    expect(designOrder(t.top().operations)).toEqual(before)
  })

  // DF69: docs/modes/z-reference.md#ui
  it("shows each run's Z reference; the menu stores a choice and Default resets it", async () => {
    const t = await renderTop(undefined, { zRefs: true })
    // the first run touches off on the top face, the later ones on the faced floor (by default)
    await waitFor(() => expect(t.runs()[1]).toHaveTextContent('Z fromFacing 1 floor · −0.5 mm'))
    expect(t.runs()[0]).toHaveTextContent('Z fromTop face · 0 mm')
    const drillRun = t.top().operations[1]!
    const button = within(t.runs()[1]!).getByRole('button', {
      name: 'Z from for Drill 6: Facing 1 floor · −0.5 mm (default). Choose the surface',
    })
    expect(button).not.toHaveAttribute('data-chosen')
    await expectNoAxeViolations(t.inspector())
    await t.user.click(button)
    const menu = await screen.findByRole('menu')
    await expectNoAxeViolations(menu)
    await t.user.click(within(menu).getByRole('menuitem', { name: /^Facing 1 floor/ }))
    await waitFor(() =>
      expect(t.callsOf('plan.operation.update')).toEqual([
        { planId: t.planId, planOperationId: drillRun.id, zRef: { surface: 'facing1.floor' } },
      ]),
    )
    expect(t.plan().setups[1]!.operations[1]!.zRef).toEqual({ surface: 'facing1.floor' })
    const chosen = await within(t.runs()[1]!).findByRole('button', {
      name: 'Z from for Drill 6: Facing 1 floor · −0.5 mm. Choose the surface',
    })
    expect(chosen).toHaveAttribute('data-chosen')
    await t.user.click(chosen)
    const again = await screen.findByRole('menu')
    await t.user.click(within(again).getByRole('menuitem', { name: /^Default/ }))
    await waitFor(() => expect(t.plan().setups[1]!.operations[1]!.zRef).toBeUndefined())
  })

  it('DF1573: a chosen surface that cannot be used is named with its reason', async () => {
    const t = await renderTop(undefined, {
      zRefs: true,
      plan: async (s, planId) => {
        const planOperationId = s.plan(planId).setups[1]!.operations[1]!.id
        await s.run('plan.operation.update', {
          ...{ planId, planOperationId },
          zRef: { surface: 'stock.top' },
        })
      },
    })
    await waitFor(() => expect(t.runs()[1]).toHaveTextContent('Z fromTop face · cut away'))
  })

  it('DF979: a pass’s own tool is a run with its change; it follows its operation', async () => {
    const t = await renderTop(undefined, {
      zRefs: true,
      plan: async (s, planId) => {
        const pocket = s
          .plan(planId)
          .setups[1]!.operations.find((o) => o.designOperationIds[0] === 'pocket1')!
        const pass = await addRoughPass(s, planId, [pocket.id])
        await s.run('plan.operation.update', {
          planId,
          planOperationId: pocket.id,
          passes: [{ id: pass, tool: s.tools.flat6 }],
        })
      },
    })
    const pocket = t.top().operations.find((o) => o.designOperationIds[0] === 'pocket1')!
    // Flat 6 · Drill 6 · Flat 4 · Flat 6 (the pocket's roughing) · Bull 6 (pocket) · Flat 6
    await waitFor(() => expect(t.runs()).toHaveLength(6))
    const rough = t.runs()[3]!
    expect(rough).toHaveTextContent('Flat 6')
    expect(rough).toHaveTextContent('Pocket 1 · Roughing')
    expect(rough).toHaveTextContent('Moves with Pocket 1')
    expect(rough).toHaveTextContent(/Stickout [\d.]+ mm/)
    await waitFor(() => expect(rough).toHaveTextContent('1 min 5 s'))
    expect(within(t.inspector()).getByRole('region', { name: 'Tools' })).toHaveTextContent(
      '5 changes',
    )
    expect(within(t.inspector()).getByRole('region', { name: 'Overview' })).toHaveTextContent(
      'About 7 min 35 s',
    )
    // no grip, no key; its own Z reference (DF1131) and tool menu (DF1133)
    expect(rough.querySelector('[data-reorder-grip]')).toBeNull()
    expect(rough).not.toHaveAttribute('aria-keyshortcuts')
    await waitFor(() => expect(rough).toHaveTextContent('Z from'))
    expect(
      within(rough).getByRole('button', { name: 'Replace Flat 6 in 1 operation' }),
    ).toBeInTheDocument()
    expect(within(rough).getByRole('button', { name: /^Z from for Flat 6: / })).toBeVisible()
    rough.focus()
    await t.user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    expect(t.callsOf('plan.operation.move')).toEqual([])
    // the pocket moves past its own roughing to the next place, the roughing comes along
    t.runs()[4]!.focus()
    await t.user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    await waitFor(() =>
      expect(t.callsOf('plan.operation.move')).toEqual([
        { planId: t.planId, planOperationId: pocket.id, count: 1, toIndex: 3 },
      ]),
    )
    await waitFor(() => expect(t.runs()[2]).toHaveTextContent('Pocket 1 · Roughing'))
    expect(document.activeElement).toBe(t.runs()[3])
    expect(await screen.findByText('Moved Bull 6 to position 4 of 6.')).toBeInTheDocument()
    await expectNoAxeViolations(t.inspector())
  })

  // docs/modes/z-reference.md#a-run-that-starts-with-a-passs-own-tool-df1131
  it('DF1131: a slope finish’s run has its own Z reference: chosen in the menu, reset', async () => {
    const t = await renderTop(
      async (s) => {
        await s.run('design.plane.set', { partId: s.partId, hinge: 'vMin', angle: '10' })
        await s.run('design.pocket.add', {
          partId: s.partId,
          on: 'facing1.floor',
          shape: {
            kind: 'rectangle',
            center: ['82', '30'],
            length: '18',
            width: '20',
            cornerRadius: '4',
          },
          depth: '1',
          slope: 'plane1',
        })
      },
      {
        zRefs: true,
        plan: async (s, planId) => {
          const ball = (await s.run('library.tool.add', {
            values: libraryInput({
              ...flat6(),
              name: 'Ball 6',
              type: 'ballEndMill',
              presets: [],
            } as never),
          })) as { id: string }
          const op = s
            .plan(planId)
            .setups[1]!.operations.find((o) => o.designOperationIds[0] === 'pocket2')!
          await s.run('plan.operation.update', {
            planId,
            planOperationId: op.id,
            passes: [{ type: 'slope', tool: ball.id }],
          })
        },
      },
    )
    const op = t.top().operations.find((o) => o.designOperationIds[0] === 'pocket2')!
    const target = () =>
      t.top().passes.find((p) => p.type === 'slope' && p.targets[0]!.op === op.id)!.targets[0]!
    const row = () => t.runs().find((r) => r.textContent.includes('Ball 6'))!
    await waitFor(() => expect(row()).toHaveTextContent('Z fromFacing 1 floor'))
    await t.user.click(within(row()).getByRole('button', { name: /^Z from for Ball 6: / }))
    const menu = await screen.findByRole('menu')
    await t.user.click(within(menu).getByRole('menuitem', { name: /^Facing 1 floor/ }))
    await waitFor(() =>
      expect(t.callsOf('plan.operation.update')).toEqual([
        {
          planId: t.planId,
          planOperationId: `${op.id}_slope`,
          zRef: { surface: 'facing1.floor' },
        },
      ]),
    )
    expect(target().zRef).toEqual({ surface: 'facing1.floor' })
    expect(t.top().operations.every((o) => o.zRef === undefined)).toBe(true)
    const chosen = await within(row()).findByRole('button', {
      name: /^Z from for Ball 6: Facing 1 floor · −[\d.]+ mm\. Choose the surface$/,
    })
    await expectNoAxeViolations(t.inspector())
    // no refusal, and no other run took the choice
    expect(t.inspector().querySelectorAll('[data-chosen]')).toHaveLength(1)
    await t.user.click(chosen)
    const again = await screen.findByRole('menu')
    await t.user.click(within(again).getByRole('menuitem', { name: /^Default/ }))
    await waitFor(() => expect(target().zRef).toBeUndefined())
  })

  // docs/modes/plan-v0.4.md#replace-tool-in-a-run
  it('DF1133: Replace tool on the run of a roughing’s own tool changes the pass alone', async () => {
    const t = await renderTop(undefined, {
      zRefs: true,
      plan: async (s, planId) => {
        const pocket = s
          .plan(planId)
          .setups[1]!.operations.find((o) => o.designOperationIds[0] === 'pocket1')!
        const pass = await addRoughPass(s, planId, [pocket.id])
        await s.run('plan.operation.update', {
          planId,
          planOperationId: pocket.id,
          passes: [{ id: pass, tool: s.tools.flat6 }],
        })
      },
    })
    const op = t.top().operations.find((o) => o.designOperationIds[0] === 'pocket1')!
    const rough = () => t.top().passes.find((p) => p.type === 'rough')!
    const row = () => t.runs().find((r) => /Pocket 1 · Roughing/i.test(r.textContent))!
    await t.user.click(
      within(row()).getByRole('button', { name: /^Replace Flat 6 in \d operations?$/ }),
    )
    // the pocket's floor fillet: the checks leave the bull nose only
    const item = await screen.findByRole('menuitem', { name: /^Bull 6/ })
    const asked = t.callsOf('plan.tool.suggest') as { planOperationId: string }[]
    expect(asked.map((a) => a.planOperationId)).toContain(`${op.id}_rough`)
    await t.user.click(item)
    await waitFor(() => expect(t.callsOf('plan.tool.assign')).toHaveLength(1))
    expect(JSON.stringify(t.callsOf('plan.tool.assign')[0])).toContain(`${op.id}_rough`)
    const copy = () => t.plan().snapshots.find((c) => c.id === rough().tool)
    await waitFor(() => expect(copy()?.libraryItemId).toBe(t.s.tools.bull6))
    await expectNoAxeViolations(t.inspector())
  })

  it('DF984: a better order is a note on the setup; Group by tool takes it', async () => {
    const t = await renderTop(undefined, {
      zRefs: true,
      plan: async (s, planId) => {
        const pocket = s
          .plan(planId)
          .setups[1]!.operations.find((o) => o.designOperationIds[0] === 'pocket1')!
        const pass = await addRoughPass(s, planId, [pocket.id])
        await s.run('plan.operation.update', {
          planId,
          planOperationId: pocket.id,
          passes: [{ id: pass, tool: s.tools.flat6 }],
        })
      },
    })
    await waitFor(() => expect(t.runs()).toHaveLength(6))
    expect(await within(t.inspector()).findByText('Fewer tool changes possible')).toBeVisible()
    await t.user.click(within(t.inspector()).getByRole('button', { name: 'Group by tool' }))
    // the pocket's roughing joins the facing's run
    await waitFor(() => expect(t.runs()).toHaveLength(5))
    expect(t.runs()[0]).toHaveTextContent('Pocket 1 · Roughing')
    expect(t.callsOf('plan.setup.update')).toEqual([
      { planId: t.planId, setupId: t.top().id, passOrder: 'byTool' },
    ])
    await waitFor(() =>
      expect(within(t.inspector()).queryByText('Fewer tool changes possible')).toBeNull(),
    )
  })

  it('DF1236: heights low over an uneven raw top: a check on the setup, raised in one press', async () => {
    const t = await renderTop(
      async (s) => {
        await s.run('design.part.update', { partId: s.partId, stock: { flatness: '0.5' } })
      },
      {
        zRefs: true,
        plan: async (s, planId) => {
          await s.run('plan.setup.update', {
            planId,
            setupId: s.plan(planId).setups[1]!.id,
            retractHeight: '1 mm',
            clearanceHeight: '1.2 mm',
          })
        },
      },
    )
    expect(await within(t.inspector()).findByText('Travel low over the raw top')).toBeVisible()
    await t.user.click(within(t.inspector()).getByRole('button', { name: 'Raise to 1.5 mm' }))
    await waitFor(() =>
      expect(within(t.inspector()).queryByText('Travel low over the raw top')).toBeNull(),
    )
    expect(t.callsOf('plan.setup.update')).toEqual([
      {
        planId: t.planId,
        setupId: t.top().id,
        retractHeight: '1.5 mm',
        clearanceHeight: '1.6 mm',
      },
    ])
  })

  it('shows the list read-only outside draft and settled design', async () => {
    const t = await renderTop()
    await t.s.run('plan.status.set', { planId: t.planId, status: 'archived' })
    await waitFor(() => expect(t.runs()[0]).not.toHaveAttribute('tabindex'))
    expect(t.runList().querySelector('[data-reorder-grip]')).toBeNull()
    await expectNoAxeViolations(t.inspector())
  })
})

describe('Pass order (Plan workbench PW7)', () => {
  it('lists the passes in machining order; a pass moves past another operation’s, walls never before its cut', async () => {
    const t = await renderTop()
    const list = within(t.inspector()).getByRole('list', {
      name: 'Passes of Top in machining order',
    })
    const rows = () => [...list.querySelectorAll<HTMLElement>(':scope > li')]
    const names = () => rows().map((r) => r.textContent ?? '')
    const walls = names().findIndex((n) => n.includes('Pocket 1 · Walls'))
    expect(names()[walls - 1]).toContain('Pocket 1 · Clearing')
    // DF1209: walls moved up take their clearing along, and a clearing moved down its walls
    const order = () => t.top().passes.map((p) => p.id)
    const [was, undo] = [order(), t.callsOf('plan.setup.update').length]
    await t.user.click(within(rows()[walls]!).getByRole('button', { name: 'Move earlier' }))
    const up = [...was]
    up.splice(walls - 2, 3, was[walls - 1]!, was[walls]!, was[walls - 2]!)
    await waitFor(() => expect(order()).toEqual(up))
    await t.user.click(within(rows()[walls - 2]!).getByRole('button', { name: 'Move later' }))
    await waitFor(() => expect(order()).toEqual(was))
    expect(t.callsOf('plan.setup.update')).toHaveLength(undo + 2)
    // a pass before one it starts from: refused, the order kept
    await t.user.click(within(rows()[0]!).getByRole('button', { name: 'Move later' }))
    // on screen a short label; the core's sentence, naming both passes, under its (i)
    const status = await waitFor(() => {
      const el = t.inspector().querySelector<HTMLElement>('[data-refusal]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(within(status).getByText('Needs Facing 1 first')).toBeVisible()
    const info = within(status).getByTestId('refusal-info')
    expect(info).toHaveAccessibleName('Why it was not moved')
    expect(info).toHaveAccessibleDescription(
      'Not moved: Drilling 1 comes after every pass of Facing 1.',
    )
    // past the profile's first pass: the pocket's passes apart
    await t.user.click(within(rows()[walls]!).getByRole('button', { name: 'Move later' }))
    await waitFor(() => expect(names()[walls + 1]).toContain('Pocket 1 · Walls'))
    expect(t.callsOf('plan.setup.update').at(-1)).toMatchObject({ passOrder: expect.any(Array) })
    // By operation puts them back together
    await t.user.click(within(t.inspector()).getByRole('button', { name: 'By operation' }))
    await waitFor(() => expect(names()[walls]).toContain('Pocket 1 · Walls'))
    await expectNoAxeViolations(t.container)
  })

  it('DF1207: a shared pass separates on its row and from its tool; By operation takes it apart', async () => {
    const t = await renderTop()
    const drills = () => t.top().passes.filter((p) => p.type === 'drill')
    const ops = () => drills().map((p) => p.targets.length)
    const before = ops()
    const at = before.findIndex((n) => n > 1)
    expect(at).toBeGreaterThanOrEqual(0)
    const separate = () =>
      within(t.inspector()).getAllByRole('button', { name: 'Separate into one pass per operation' })
    expect(separate()).toHaveLength(before.filter((n) => n > 1).length)
    await t.user.click(separate()[0]!)
    await waitFor(() => expect(ops().every((n) => n === 1)).toBe(true))
    await waitFor(() =>
      expect(
        within(t.inspector()).queryByRole('button', {
          name: 'Separate into one pass per operation',
        }),
      ).toBeNull(),
    )
    // shared again, then from the tool's own menu
    await t.user.click(within(t.inspector()).getByRole('button', { name: 'Share where safe' }))
    await waitFor(() => expect(ops().some((n) => n > 1)).toBe(true))
    await t.user.click(
      await within(t.inspector()).findByRole('button', { name: /^Replace Drill 6 in/ }),
    )
    await t.user.click(await screen.findByRole('menuitem', { name: 'Separate shared passes' }))
    await waitFor(() => expect(ops().every((n) => n === 1)).toBe(true))
    await expectNoAxeViolations(t.inspector())
  })

  it('DF893 PR7: an operation’s adjacent passes read as a group; every row drags by its grip', async () => {
    const t = await renderTop()
    const list = within(t.inspector()).getByRole('list', {
      name: 'Passes of Top in machining order',
    })
    const rows = [...list.querySelectorAll<HTMLElement>(':scope > li')]
    const walls = rows.find((r) => (r.textContent ?? '').includes('Pocket 1 · Walls'))!
    // after its Clearing: only the pass on screen, the operation for assistive tech
    expect(walls).toHaveAttribute('data-pass-of-group')
    expect(within(walls).getByText('Pocket 1 ·', { exact: false })).toHaveClass('srOnly')
    const first = rows.find((r) => (r.textContent ?? '').includes('Pocket 1 · Clearing'))!
    expect(first).not.toHaveAttribute('data-pass-of-group')
    // ui/Reorder's grip on each row of an editable plan
    for (const r of rows) expect(r.querySelector('[data-reorder-grip]')).not.toBeNull()
  })
})
