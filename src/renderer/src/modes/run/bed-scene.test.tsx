// @module-tag heavy
// The bed's holes in the Plan and Run scenes through the app (hardening DF198 BH2), against the
// fake bridge bound to a real project runtime: a 300 × 200 machine with the bed-hole-pattern doc's
// worked example (BQ1 open: a fixture), the plan's setup unplaced (nothing), placed on X (the
// columns as lines), on both axes (the holes through the placement); in Run, connected with the
// travel reported, the holes in the machine frame at the work zero, on both homing corners and a
// forced origin; with a simulated stock no pass through it. BH5: bed bolts in Run at their hole's
// machine position (the scene and the guard; a clamp follows G54), the holes carrying a bolt
// filled in both scenes, the setup-change dialog's bolts by hole.
// Doc: docs/modes/bed-hole-pattern.md#2-see-the-bed, #implementation-notes-bh5
import { act, screen, waitFor } from '@testing-library/react'
import { useEffect, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import {
  exampleBedValues,
  len,
  libraryInput,
  machineValues,
} from '../../../../core/library/library.fixture'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { homingMaskOf } from '../../../../core/run/grbl/envelope'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import type { CallReply } from '../../../../shared/preload-api'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { renderUi } from '../../test/render'
import type { RunScene } from '../../viewport'
import { usePlanScene } from '../plan/usePlanScene'
import { runStoreOf } from './run-store'
import { useRunScene } from './useRunScene'
import { expectNoAxeViolations } from '../../test/render'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

const probe: { plan: RunScene | null; run: RunScene | null } = { plan: null, run: null }
function SceneProbe(): null {
  const plan = usePlanScene('plan')
  const run = useRunScene('run')
  useEffect(() => {
    probe.plan = plan
    probe.run = run
  }, [plan, run])
  return null
}

const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })
const r3 = (p: readonly number[] | undefined) => p?.map((v) => +v.toFixed(3))
/** B2 is the 17th hole (front row first, 15 a row). */
const B2 = 16

async function bedScene() {
  const s = await planSetup()
  const { kind: _, ...m } = machineValues()
  const machineId = (
    (await s.run('library.machine.add', {
      values: libraryInput({
        ...m,
        name: '3020',
        travel: { x: len('300'), y: len('200'), z: len('80') },
        bed: exampleBedValues(),
      }),
    })) as { id: string }
  ).id
  const planId = await s.create({ machineLibraryItemId: machineId })
  const setupId = s.plan(planId).setups[0]!.id
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  let status = closedStatus()
  bridge.handle('run.status.get', () => ok(status))
  const push = (patch: Partial<RunStatus>) => {
    status = { ...status, ...patch }
    act(() => bridge.emitRunStatus(status))
  }
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
      <SceneProbe />
    </ShellProvider>,
  )
  return { ...r, s, planId, setupId, shell, push, bridge }
}

const OPEN = { connection: { state: 'open', target: 'virtual', timeScale: 1 } } as const
const travel = [300, 200, 80] as const

describe('the bed in the scenes (DF198 BH2)', () => {
  it('Plan: nothing unplaced, the columns with X placed, the holes with both axes', async () => {
    const t = await bedScene()
    await waitFor(() => expect(probe.plan).not.toBeNull())
    expect(probe.plan!.bed).toBeUndefined()

    await act(() =>
      t.s.run('plan.setup.update', {
        planId: t.planId,
        setupId: t.setupId,
        placement: { x: '22.8' },
      }),
    )
    await waitFor(() => expect(probe.plan?.bed?.lines).toHaveLength(15))
    expect(probe.plan!.bed!.holes).toEqual([])

    await act(() =>
      t.s.run('plan.setup.update', {
        planId: t.planId,
        setupId: t.setupId,
        placement: { x: '22.8', y: '17' },
      }),
    )
    await waitFor(() => expect(probe.plan?.bed?.holes).toHaveLength(150))
    const bed = probe.plan!.bed!
    expect(bed.lines).toEqual([])
    expect(bed.radius).toBe(3.25)
    // B2 at hole − placement: under the stock point (14, 13) (the work zero at the front-left corner)
    expect(r3(bed.holes[B2])).toEqual([14, 13])
    expect(r3(bed.holes[0])).toEqual([-6, -7])
    // on the spoilboard top: the stock's bottom
    expect(bed.z).toBeLessThan(0)
  })

  it('Run: the holes in the machine frame at the work zero, both homing corners and a forced origin', async () => {
    const t = await bedScene()
    act(() => t.shell.ui.getState().setMode('run'))
    await waitFor(() => expect(probe.run).not.toBeNull())
    // not connected: no travel, no holes
    expect(probe.run!.bed).toBeUndefined()

    const base = { travel: [...travel] as [number, number, number], pullOff: 1, softLimits: true }
    // default build, back-right homing: the travel spans [−t, 0]; the zero at MPos (−277.2, −183)
    t.push({
      ...OPEN,
      state: 'Idle',
      homed: true,
      envelope: { ...base, homingMask: homingMaskOf('backRight') },
      mpos: [-1, -1, -1],
      wpos: [275.2, 181, 39],
      workZero: [-277.2, -183, -40],
    })
    await waitFor(() => expect(probe.run?.bed?.holes).toHaveLength(150))
    expect(r3(probe.run!.bed!.holes[B2])).toEqual([14, 13])

    // front-left homing, same build: the same machine positions
    t.push({ envelope: { ...base, homingMask: homingMaskOf('frontLeft') } })
    await waitFor(() => expect(r3(probe.run?.bed?.holes[B2])).toEqual([14, 13]))

    // a forced origin homing to − (front left): X/Y span [0, t]; the same stock corner in MPos
    t.push({
      envelope: { ...base, homingMask: homingMaskOf('frontLeft'), forcedOrigin: true },
      workZero: [22.8, 17, -40],
    })
    await waitFor(() => expect(r3(probe.run?.bed?.holes[B2])).toEqual([14, 13]))
    expect(probe.run!.bed!.radius).toBe(3.25)
    // drawn through the stock while no simulated stock is drawn
    expect(probe.run!.bed!.through).toBeUndefined()

    // a simulated stock: the rings depth-tested only, no pass through it
    t.push({ simulation: { cell: 0.5, removedVolume: 0, findings: [], revision: 1 } })
    await waitFor(() => expect(probe.run?.bed?.through).toBe(false))
    expect(probe.run!.bed!.holes).toHaveLength(150)
  })
})

describe('bed bolts in the scenes and the guard (DF198 BH5)', () => {
  /** The test block placed at X 22.8, Y 17 with bolts in B2 and C3 and a toe clamp. */
  async function bolted() {
    const t = await bedScene()
    await act(async () => {
      await t.s.run('plan.setup.update', {
        planId: t.planId,
        setupId: t.setupId,
        placement: { x: '22.8', y: '17' },
      })
      await t.s.run('plan.workholding.set', {
        planId: t.planId,
        setupId: t.setupId,
        items: [
          { kind: 'screw', hole: 'C3' },
          { kind: 'screw', hole: 'B2' },
          { kind: 'toeClamp', edge: 'vMin', at: '40', top: '20' },
        ],
      })
    })
    return t
  }
  const base = {
    travel: [...travel] as [number, number, number],
    pullOff: 1,
    softLimits: true,
    homingMask: homingMaskOf('backRight'),
  }
  /** Homed with G54 on the stock corner `dx` mm right of the plan (top at MPos Z −40). */
  const homedAt = (t: Awaited<ReturnType<typeof bedScene>>, dx: number) => {
    const g54 = [-277.2 + dx, -183, -40]
    t.push({
      ...OPEN,
      state: 'Idle',
      homed: true,
      envelope: base,
      mpos: [-150, -100, -20],
      wpos: [-150 - g54[0]!, -100 - g54[1]!, -20 - g54[2]!],
      workZero: g54 as [number, number, number],
    })
  }
  const solidX = (scene: RunScene | null, id: string) => {
    const xs = scene?.workholding?.solids
      .filter((x) => x.itemId === id)
      .flatMap((x) => x.outline.map((p) => p[0]))
    return xs === undefined || xs.length === 0
      ? undefined
      : +((Math.min(...xs) + Math.max(...xs)) / 2).toFixed(3)
  }

  it('Plan: the holes carrying a bolt filled', async () => {
    await bolted()
    await waitFor(() => expect(probe.plan?.bed?.filled).toHaveLength(2))
    expect(probe.plan!.bed!.filled!.map(r3)).toEqual([
      [34, 33],
      [14, 13],
    ])
  })

  it('Run: the stock 6 mm right of the plan: the bolts stay at their holes, the clamp moves', async () => {
    const t = await bolted()
    act(() => t.shell.ui.getState().setMode('run'))
    await waitFor(() => expect(probe.run).not.toBeNull())
    // where planned: the bolt in B2 at (14, 13) in the WCS, the clamp where entered
    homedAt(t, 0)
    await waitFor(() => expect(solidX(probe.run, 'wh2')).toBe(14))
    const clampAt = solidX(probe.run, 'wh3')
    // the filled holes in the machine frame, as the rings
    expect(probe.run!.bed!.filled!.map(r3)).toEqual([
      [34, 33],
      [14, 13],
    ])
    // zeroed on the stock 6 mm further right: the bolt 6 mm further left in the WCS, the clamp
    // (fixed to the stock) unmoved in it
    homedAt(t, 6)
    await waitFor(() => expect(solidX(probe.run, 'wh2')).toBe(8))
    expect(solidX(probe.run, 'wh1')).toBe(28)
    expect(solidX(probe.run, 'wh3')).toBe(clampAt)
    expect(probe.run!.bed!.filled!.map(r3)).toEqual([
      [28, 33],
      [8, 13],
    ])
    // the guard checks the same prisms
    const run = runStoreOf(t.bridge)
    await waitFor(() =>
      expect(
        run.getState().guardSetup?.setup.prisms.find((p) => p.itemId === 'wh2')?.footprint,
      ).toMatchObject({ kind: 'circle', center: [expect.closeTo(8, 6), expect.closeTo(13, 6)] }),
    )
    // not homed: as planned (outlined)
    t.push({ homed: false })
    await waitFor(() => expect(probe.run?.workholding?.outlined).toBe(true))
    expect(solidX(probe.run, 'wh2')).toBe(14)
  })

  it("the setup-change dialog lists the setup's bolts by hole", async () => {
    const t = await bolted()
    act(() => t.shell.ui.getState().setMode('run'))
    homedAt(t, 0)
    act(() => runStoreOf(t.bridge).getState().openSetupChange(t.planId, t.setupId))
    const dialog = await screen.findByRole('dialog', { name: /^Setup change: setup 1/ })
    const bolts = dialog.querySelector('[data-bed-bolts]')
    expect(bolts).toHaveTextContent(/^B2, C3$/)
    expect(bolts?.previousElementSibling).toHaveTextContent('Bed bolts')
    await expectNoAxeViolations()
  })
})
