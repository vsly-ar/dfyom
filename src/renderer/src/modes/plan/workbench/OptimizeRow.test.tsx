// @module-tag heavy
// OP6 (DF1155): Optimize under a pocket's time, against the fake bridge bound to a real project
// runtime: the search changes nothing, the gain with Apply (one undo step, the time it named) and
// Discard, Cancel, an edit that takes the result away, a change the window has not seen refused,
// the button off with its reason.
// Doc: docs/plans/proposal-optimal-paths.md#in-the-app
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { agentError } from '../../../../../core/agent/results'
import { uiSource } from '../../../../../core/commands/testing'
import { createInProcessWorkers } from '../../../../../core/commands/jobs'
import { loadRegion2dSync } from '../../../../../core/geometry/2d/cavalier'
import type { OptimizeResult } from '../../../../../core/plan/optimize-job'
import { opsOf, planSetup } from '../../../../../core/plan/plan.fixture'
import { createToolpathCache } from '../../../../../core/toolpath/cache'
import { Ok } from '../../../../../shared/result'
import { expectOk } from '../../../../../shared/testing/result'
import { App } from '../../../App'
import { createShell, ShellProvider } from '../../../shell/ShellContext'
import { createFakeBridge } from '../../../test/bridge'
import { openDockTab } from '../../../test/inspector'
import { expectNoAxeViolations, renderUi } from '../../../test/render'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

/** A 40 × 23 pocket cut by rings (entered, so only entry and stepover are searched). */
async function renderPocket(
  passes: object = { feeds: { auto: true }, params: { clearing: 'offset' } },
) {
  const fs = (
    globalThis as unknown as {
      process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
    }
  ).process.getBuiltinModule('node:fs')
  const region2d = loadRegion2dSync(
    fs.readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
  ).expect('the vendored 2D module loads')
  const s = await planSetup({
    part: false,
    services: {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    },
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '40',
      width: '23',
      cornerRadius: '4',
    },
    depth: '1',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const op = opsOf(s.plan(planId)).at(-1)!.id
  const target = { planId, planOperationId: op }
  await s.run('plan.tool.assign', { ...target, toolLibraryItemId: s.tools.flat6 })
  const clear = (values: object) =>
    s.run('plan.operation.update', { ...target, passes: [{ type: 'clear', ...values }] })
  await clear(passes)
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  const pocket = () =>
    [...nav().querySelectorAll('li > button')].find((b) => b.textContent?.startsWith('Pocket 1'))
  await waitFor(() => expect(pocket()).toBeDefined())
  await r.user.click(pocket()!)
  await openDockTab('Feeds')
  const row = () => within(screen.getByTestId('optimize'))
  await screen.findByTestId('optimize')
  const button = (name: string) => row().getByRole('button', { name })
  const updates = () => bridge.calls.filter((c) => c.name === 'plan.operation.update')
  /** Starts the search and waits for its end. */
  const optimize = async () => {
    await r.user.click(button('Optimize'))
    await row().findByRole('button', { name: 'Apply' }, { timeout: 60_000 })
  }
  return { ...r, s, planId, op, bridge, clear, row, button, updates, optimize }
}

describe('Optimize in Plan (OP6, DF1155)', () => {
  it('shows progress, then the gain; Apply is one undo step and gives the time named', async () => {
    const t = await renderPocket()
    const before = t.s.d.doc
    await t.user.click(t.button('Optimize'))
    expect(await t.row().findByRole('progressbar')).toBeInTheDocument()
    expect(t.button('Cancel')).toBeEnabled()
    await t.row().findByRole('button', { name: 'Apply' }, { timeout: 60_000 })
    expect(t.s.d.doc).toBe(before)
    expect(t.updates()).toEqual([])
    expect(t.row().getByRole('status')).toHaveTextContent(/^\d.* s → \d.* s$/)
    await expectNoAxeViolations()

    await t.user.click(t.button('About Optimize'))
    const [tip] = await screen.findAllByText(/Apply sets .*stepover \d/)
    expect(tip!).toHaveTextContent(/planner’s estimate, .*not measured on the machine/)
    await t.user.keyboard('{Escape}')

    const { jobId } = expectOk(
      await t.s.d.dispatch(
        'plan.operation.optimize',
        { planId: t.planId, planOperationId: t.op },
        uiSource(),
      ),
    ).value as { jobId: string }
    const offered = expectOk(await t.s.d.job(jobId).unwrap().result) as OptimizeResult
    await t.user.click(t.button('Apply'))
    await waitFor(() => expect(t.updates()).toHaveLength(1))
    // it generates, and what was found counts as entered: nothing is left to try
    await waitFor(() =>
      expect(t.bridge.calls.some((c) => c.name === 'plan.toolpath.generate')).toBe(true),
    )
    expect(await t.row().findByText('Values entered')).toBeInTheDocument()
    await waitFor(
      () => {
        const got = t.s.query('plan.toolpath.get', {
          planId: t.planId,
          planOperationId: t.op,
        }) as { toolpath: { stats: { estimatedSeconds: number } } | null }
        expect(got.toolpath?.stats.estimatedSeconds).toBeCloseTo(offered.seconds, 6)
      },
      { timeout: 30_000 },
    )
    await act(async () => expectOk(await t.s.d.dispatch('history.undo', {}, uiSource())))
    expect(t.s.d.doc.plans).toEqual(before.plans)
  }, 200_000)

  it('Discard and an edit of the plan take the result away', async () => {
    const t = await renderPocket()
    await t.optimize()
    await t.user.click(t.button('Discard'))
    expect(t.button('Optimize')).toBeEnabled()
    expect(t.updates()).toEqual([])

    await t.optimize()
    await act(() => t.clear({ feeds: { overrides: { plungeRate: '100 mm/min' } } }))
    await waitFor(() => expect(t.button('Optimize')).toBeEnabled())
    expect(t.row().queryByRole('button', { name: 'Apply' })).toBeNull()
  }, 200_000)

  it('refuses a result when the plan changed and the window does not know yet', async () => {
    const t = await renderPocket()
    await t.optimize()
    // an agent's change lands just before the press reaches main
    let changed = t.s.d.doc
    t.bridge.handle('plan.operation.update', async (args) => {
      await t.clear({ feeds: { overrides: { plungeRate: '100 mm/min' } } })
      changed = t.s.d.doc
      const { expectedRevision, ...own } = args as { expectedRevision: number }
      const r = await t.s.d.dispatch('plan.operation.update', own, uiSource(), { expectedRevision })
      return r.isOk() ? { ok: true, ...r.unwrap() } : { ok: false, ...agentError(r.unwrapErr()) }
    })
    await t.user.click(t.button('Apply'))
    expect(await t.row().findByText('Optimize failed')).toBeInTheDocument()
    expect(t.s.d.doc).toBe(changed)
  }, 200_000)

  it('Cancel ends the search', async () => {
    const t = await renderPocket()
    await t.user.click(t.button('Optimize'))
    await t.user.click(await t.row().findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(t.row().queryByRole('progressbar')).toBeNull(), { timeout: 60_000 })
    expect(t.bridge.calls.some((c) => c.name === 'job.abort')).toBe(true)
    expect(t.updates()).toEqual([])
  }, 200_000)

  it('is off with its reason when every value is entered', async () => {
    const t = await renderPocket({
      feeds: { auto: true, overrides: { stepover: '2 mm' } },
      params: { clearing: 'offset', entry: 'helix' },
    })
    expect(t.button('Optimize')).toBeDisabled()
    expect(t.row().getByRole('status')).toHaveTextContent('Values entered')
  }, 60_000)
})
