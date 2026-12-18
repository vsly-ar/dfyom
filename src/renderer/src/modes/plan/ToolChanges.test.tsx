// @module-tag heavy
// "Tool changes" in the setup inspector (hardening DF66) against the fake bridge bound to a real
// project runtime (core plan fixture plus a bottom facing: setups Bottom, Top): the runs with tool,
// operations and time, the count (the tool kept from Bottom is no change), a run reordered as a
// block by Alt+↑/↓ and by its grip (one `plan.operation.move { count }`), a refused move, read-only.
// Doc: docs/conventions/ui.md#design-and-plan-controls-v02, docs/modes/plan-v0.4.md#tool-changes-per-setup-hardening-df66
import { screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { planSetup, type PlanSetup } from '../../../../core/plan/plan.fixture'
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
  } = {},
) {
  // DF69: Z references need the 2D regions (without them `zRefs` is empty: no "Z from")
  const s = await planSetup(opts.zRefs === true ? { services: { region2d: nodeRegion2d() } } : {})
  await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
  await setup?.(s, '')
  const planId = await s.create({ machineLibraryItemId: s.machineId })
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

  // DF130: docs/modes/plan-v0.1.md#minimum-stickout-hardening-df130
  it('shows each run’s minimum stickout: its deepest operation’s, rounded up to 0.1 mm', async () => {
    const t = await renderTop()
    const rows = (
      t.s.query('plan.operation.list', { planId: t.planId }) as {
        operations: { id: string; stickoutNeeded: number | null }[]
      }
    ).operations
    const needed = (ids: readonly string[]) =>
      Math.max(...ids.map((id) => rows.find((r) => r.id === id)!.stickoutNeeded!))
    const top = t.top().operations
    // the drill run: Drilling 1 and Drillings 3+4; the largest of the two
    const drill = needed([top[1]!.id, top[2]!.id])
    expect(drill).toBeGreaterThan(5)
    const shown = (mm: number) => `Needs ≥ ${Math.ceil(mm * 10 - 1e-6) / 10} mm stickout`
    await waitFor(() => expect(t.runs()[1]).toHaveTextContent(shown(drill)))
    expect(t.runs()[0]).toHaveTextContent(shown(needed([top[0]!.id])))
    expect(t.runs()[4]).toHaveTextContent(shown(needed([top[5]!.id])))
    const text = within(t.runs()[1]!).getByText(shown(drill))
    expect(text).not.toHaveAttribute('title')
    await t.user.hover(text)
    expect(
      await screen.findByRole('tooltip', {
        name: 'Deepest cut of this tool run + 5 mm for the collet nut: chuck the tool with at least this much out.',
      }),
    ).toBeInTheDocument()
    await t.user.unhover(text)
  })

  // DF132 H3: docs/modes/tool-holder.md#minimum-stickout-gains-the-clamp-term
  it('names the clamp under the collet nut that decides a run’s stickout, or that clamps are not yet checked', async () => {
    type Row = { id: string; stickoutNeeded: number | null; stickoutReason: unknown }
    const t = await renderTop(undefined, {
      bridge: (b, s, planId) =>
        b.handle('plan.operation.list', () => {
          const rows = (s.query('plan.operation.list', { planId }) as { operations: Row[] })
            .operations
          const top = s.plan(planId).setups[1]!.operations
          // the facing run: a clamp decides; the drill run: its toolpath is not current yet
          return ok({
            operations: rows.map((r) =>
              r.id === top[0]!.id
                ? {
                    ...r,
                    stickoutNeeded: 36,
                    stickoutReason: {
                      kind: 'workholding',
                      planOperationId: r.id,
                      clamps: 'checked',
                      itemId: 'wh1',
                      itemName: 'Toe clamp 1',
                      part: 'nut',
                      x: 20,
                      y: 66.5,
                    },
                  }
                : r.id === top[1]!.id
                  ? {
                      ...r,
                      stickoutReason: { kind: 'cut', planOperationId: r.id, clamps: 'pending' },
                    }
                  : r,
            ),
          })
        }),
    })
    const clamp = 'Needs ≥ 36 mm stickout: the collet nut must clear Toe clamp 1'
    await waitFor(() => expect(t.runs()[0]).toHaveTextContent(clamp))
    const clampText = within(t.runs()[0]!).getByText(clamp)
    expect(clampText).not.toHaveAttribute('title')
    await t.user.hover(clampText)
    expect(
      await screen.findByRole('tooltip', {
        name: 'Toe clamp 1 under the collet nut + 5 mm: chuck the tool with at least this much out.',
      }),
    ).toBeInTheDocument()
    await t.user.unhover(clampText)
    expect(t.runs()[1]).toHaveTextContent(/Needs ≥ [\d.]+ mm stickout \(clamps not yet checked\)/)
    // no holder or no items: DF130's read-out unchanged
    expect(t.runs()[4]).not.toHaveTextContent(/clamp/)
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
    // walls before its cut: refused, the order kept
    await t.user.click(within(rows()[walls]!).getByRole('button', { name: 'Move earlier' }))
    // on screen a short label; the core's sentence, naming both passes, under its (i)
    const status = await waitFor(() => {
      const el = t.inspector().querySelector<HTMLElement>('[data-refusal]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(within(status).getByText('Needs Pocket 1 · Clearing first')).toBeVisible()
    const info = within(status).getByTestId('refusal-info')
    expect(info).toHaveAccessibleName('Why it was not moved')
    expect(info).toHaveAccessibleDescription(
      'Not moved: Pocket 1 · Walls comes after Pocket 1 · Clearing.',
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
