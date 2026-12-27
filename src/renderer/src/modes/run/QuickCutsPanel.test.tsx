// @module-tag heavy
// Quick cuts (hardening DF219) against the fake bridge: the fields make the spec, Preview checks
// it and the viewport previews the checked program, Start waits for a connected, homed machine
// with a work zero and a travel check, then runs the cut to its end; a library tool fills Ø and
// its preset, the drill's helix fields, a typed non-number refused at the field; axe. A check still
// on its way when Start is pressed no longer brings the preview back after the run (the old flake).
// Spec: docs/modes/run-quick-cuts.md#ui
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { flat6, planSetup } from '../../../../core/plan/plan.fixture'
import { feed, len, libraryInput, rpm } from '../../../../core/library/library.fixture'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import type { CallReply } from '../../../../shared/preload-api'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { QuickCutsPanel } from './QuickCutsPanel'
import { NO_PLAN, runStoreOf } from './run-store'

const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })
const envelope = { travel: [800, 600, 100] as const, homingMask: 0, pullOff: 1, softLimits: true }

const checked = (over: object = {}) => ({
  lines: ['G90', 'G0 Z5', 'X3 Y3', 'G1 Z-0.5 F300', 'X27', 'M30'],
  summary: {
    kind: 'surface',
    title: 'a 30 × 20 mm area 0.5 mm deep',
    extent: { x: [0, 30], y: [0, 20] },
    bottom: -0.5,
    safeZ: 5,
    passes: 1,
    lines: 6,
    seconds: 80,
  },
  warnings: [],
  findings: [],
  travelChecked: false,
  ...over,
})

async function renderPanel(...tools: object[]) {
  const s = await planSetup()
  for (const tool of tools) await s.run('library.tool.add', { values: libraryInput(tool) })
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  let status: RunStatus = closedStatus()
  const push = (patch: Partial<RunStatus>) => {
    status = { ...status, ...patch }
    act(() => bridge.emitRunStatus(status))
  }
  bridge.handle('run.status.get', () => ok(status))
  let check: object = checked()
  bridge.handle('run.quickCut.check', () => ok(check))
  bridge.handle('run.quickCut.start', () => ok({ jobId: 'qc-1' }))
  bridge.handle('job.get', () => ok({ state: 'running', progress: { done: 3, total: 6 } }))
  bridge.handle('job.wait', () =>
    ok({ state: 'finished', outcome: { ok: true, value: { lines: 6, toolChanges: 0 } } }),
  )
  const shell = createShell(bridge)
  const r = renderUi(
    <ShellProvider shell={shell}>
      <QuickCutsPanel />
    </ShellProvider>,
  )
  const callsOf = (name: string) => bridge.calls.filter((c) => c.name === name).map((c) => c.args)
  const panel = () => screen.getByRole('region', { name: 'Quick cuts' })
  const field = (name: string) => within(panel()).getByRole('combobox', { name })
  const setCheck = (c: object) => {
    check = c
  }
  return {
    ...r,
    planId,
    machineId: s.machineId,
    remove: (kind: string, id: string) =>
      s.run(`library.${kind}.remove`, { id, confirm: true, revision: 1 }),
    bridge,
    push,
    callsOf,
    panel,
    field,
    setCheck,
    store: () => runStoreOf(bridge),
  }
}

type T = Awaited<ReturnType<typeof renderPanel>>

/** The summary's travel value. */
const travel = (t: T) => t.panel().querySelector('[data-summary] [data-travel]')

async function type(t: T, name: string, text: string) {
  const f = t.field(name)
  await t.user.clear(f)
  await t.user.type(f, text)
  // typing commits when the field is left
  await t.user.tab()
}

describe('Quick cuts panel (DF219)', () => {
  it('previews a surface cut, gates Start and runs it to the end', async () => {
    const t = await renderPanel()
    const start = () => within(t.panel()).getByRole('button', { name: 'Start' })
    const preview = () => within(t.panel()).getByRole('button', { name: 'Preview' })
    // the corners empty: nothing to check yet
    expect(preview()).toBeDisabled()
    expect(start()).toHaveAccessibleDescription('Fix the fields first.')
    await type(t, 'Corner 1 X', '0')
    await type(t, 'Corner 1 Y', '0')
    await type(t, 'Corner 2 X', '30')
    await type(t, 'Corner 2 Y', '20')
    await t.user.click(preview())
    // the check with the spec in mm; the viewport previews the checked program
    await waitFor(() => expect(t.callsOf('run.quickCut.check').length).toBeGreaterThan(0))
    expect(t.callsOf('run.quickCut.check').at(-1)).toMatchObject({
      cut: {
        kind: 'surface',
        corners: [
          [0, 0],
          [30, 20],
        ],
        depth: 0.5,
        stepdown: 1,
        stepover: 40,
        pattern: 'x',
        direction: 'climb',
        tool: { diameter: 6 },
        spindleSpeed: 18000,
        feedRate: 1000,
        plungeRate: 300,
        safeZ: 5,
      },
    })
    expect(await within(t.panel()).findByText('a 30 × 20 mm area 0.5 mm deep')).toBeVisible()
    expect(within(t.panel()).getByText(/^6 lines · ≈/)).toBeVisible()
    // the summary's rows are labels and values; the travel's sentence is behind its (i)
    expect(travel(t)).toHaveTextContent('Not checked')
    expect(t.store().getState().quickCutPreview).toHaveLength(6)
    expect(start()).toHaveAccessibleDescription('Connect to a machine first.')
    // connected and homed without a work zero: refused before the check matters
    t.push({
      connection: { state: 'open', target: 'virtual', timeScale: 1 },
      state: 'Idle',
      homed: true,
      envelope: { ...envelope, travel: [...envelope.travel] },
      mpos: [-400, -300, -1],
      wpos: [-400, -300, -1],
    })
    await waitFor(() =>
      expect(start()).toHaveAccessibleDescription(
        'Set the work zero first: a quick cut runs at G54.',
      ),
    )
    // a work zero, the travel checked: Start
    t.setCheck(checked({ travelChecked: true }))
    t.push({ workZero: [-410, -310, -50], wpos: [10, 10, 49] })
    await waitFor(() => expect(start()).toBeEnabled())
    expect(travel(t)).toHaveTextContent('Inside')
    // "Here" fills a corner with the work X and Y
    await t.user.click(within(t.panel()).getByRole('button', { name: 'Corner 2: Here' }))
    expect(t.field('Corner 2 X')).toHaveValue('10')
    const before = t.callsOf('run.quickCut.check').length
    await type(t, 'Corner 2 X', '30')
    await type(t, 'Corner 2 Y', '20')
    // the check of the corners as typed (0.2 s after the last key), not just Start enabled: the
    // check from before "Here" (the same spec) may still enable it
    await waitFor(() => {
      const after = t.callsOf('run.quickCut.check').slice(before)
      expect(after.at(-1)).toMatchObject({
        cut: {
          corners: [
            [0, 0],
            [30, 20],
          ],
        },
      })
      expect(start()).toBeEnabled()
    })
    await expectNoAxeViolations()

    await t.user.click(start())
    await waitFor(() => expect(t.callsOf('run.quickCut.start')).toHaveLength(1))
    expect(t.callsOf('run.quickCut.start')[0]).toMatchObject({ cut: { kind: 'surface' } })
    expect(await within(t.panel()).findByText('Done')).toBeVisible()
    // the run's end has cleared the preview, and no check still on its way brings it back (the
    // next test makes that race happen every time)
    expect(t.store().getState().quickCutPreview).toBeUndefined()
  })

  it('a check still on its way when Start is pressed does not bring the preview back', async () => {
    // The flake of the test above under load (DF219 follow-up): a re-check fired just before Start
    // whose reply landed after the run's end had cleared the preview, but before React applied
    // that end, set the preview again for good. Here the slow side is slow on purpose: the reply
    // is held until the run's end clears the preview, then lands at once.
    const t = await renderPanel()
    const start = () => within(t.panel()).getByRole('button', { name: 'Start' })
    await type(t, 'Corner 1 X', '0')
    await type(t, 'Corner 1 Y', '0')
    await type(t, 'Corner 2 X', '30')
    await type(t, 'Corner 2 Y', '20')
    t.setCheck(checked({ travelChecked: true }))
    t.push({
      connection: { state: 'open', target: 'virtual', timeScale: 1 },
      state: 'Idle',
      homed: true,
      envelope: { ...envelope, travel: [...envelope.travel] },
      workZero: [-410, -310, -50],
      mpos: [-400, -300, -1],
      wpos: [10, 10, 49],
    })
    await t.user.click(within(t.panel()).getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(start()).toBeEnabled())
    // the next check's reply waits for the run's end to clear the preview
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    t.bridge.handle('run.quickCut.check', async () => {
      await held
      return ok(checked({ travelChecked: true }))
    })
    const off = t.store().subscribe((s) => {
      if (s.quickCutPreview === undefined) release()
    })
    // a new work zero: the same cut checked again, Start stays enabled meanwhile
    const before = t.callsOf('run.quickCut.check').length
    t.push({ workZero: [-410, -310, -49] })
    await waitFor(() => expect(t.callsOf('run.quickCut.check').length).toBeGreaterThan(before))
    expect(start()).toBeEnabled()
    await t.user.click(start())
    expect(await within(t.panel()).findByText('Done')).toBeVisible()
    await act(async () => {
      await held
    })
    off()
    expect(t.store().getState().quickCutPreview).toBeUndefined()
  })

  // alpha UXR13: an aluminium part on the machine got softwood feeds
  it('Suggest feeds asks for the plan’s stock material until the user chooses another', async () => {
    const t = await renderPanel()
    t.bridge.handle('feedsSpeeds.suggest', () =>
      ok({ spindleSpeed: null, feedRate: null, plungeRate: null, stepdown: null }),
    )
    act(() => t.store().getState().setPlan(t.planId))
    await t.user.click(within(t.panel()).getByRole('combobox', { name: 'Tool' }))
    const flat = (await screen.findAllByRole('option')).find((o) => /flat/i.test(o.textContent))!
    await t.user.click(flat)
    const suggest = () => within(t.panel()).getByRole('button', { name: 'Suggest feeds' })
    const asked = () => t.callsOf('feedsSpeeds.suggest').at(-1)
    await t.user.click(suggest())
    await waitFor(() => expect(asked()).toMatchObject({ materialClass: 'aluminum' }))
    await t.user.click(within(t.panel()).getByRole('combobox', { name: 'Material' }))
    await t.user.click(await screen.findByRole('option', { name: /plastic/i }))
    await waitFor(() => expect(suggest()).toBeEnabled())
    await t.user.click(suggest())
    await waitFor(() => expect(asked()).toMatchObject({ materialClass: 'plastic' }))
  })

  // docs/modes/run-quick-cuts.md#tool-and-feeds
  it('a plan’s machine the library no longer has: its copy’s limits are used (DF1509)', async () => {
    const t = await renderPanel()
    act(() => t.store().getState().setPlan(t.planId))
    await act(async () => {
      await t.remove('machine', t.machineId)
    })
    await t.user.click(within(t.panel()).getByRole('combobox', { name: 'Tool' }))
    const flat = (await screen.findAllByRole('option')).find((o) => /flat/i.test(o.textContent))!
    await t.user.click(flat)
    const suggest = within(t.panel()).getByRole('button', { name: 'Suggest feeds' })
    await waitFor(() => expect(suggest).toBeEnabled())
    await type(t, 'Spindle', '1')
    await t.user.click(suggest)
    // the machine's 30 000 rpm at most
    await waitFor(() => expect(Number(t.field('Spindle').getAttribute('value'))).toBeGreaterThan(1))
    expect(Number(t.field('Spindle').getAttribute('value'))).toBeLessThanOrEqual(30_000)
    expect(within(t.panel()).queryByText('No machine')).toBeNull()
  })

  it('a library tool fills Ø and its preset; the helix fields; a non-number refused', async () => {
    const t = await renderPanel()
    await t.user.click(within(t.panel()).getByRole('radio', { name: 'Drill' }))
    await type(t, 'Hole at X', '10')
    await type(t, 'Hole at Y', '10')
    // the library's tools in the Tool select
    await t.user.click(within(t.panel()).getByRole('combobox', { name: 'Tool' }))
    const options = await screen.findAllByRole('option')
    const flat = options.find((o) => /flat/i.test(o.textContent ?? ''))!
    await t.user.click(flat)
    // no preset and no machine: the feeds wait to be typed (UXR13)
    await type(t, 'Spindle', '18000')
    await type(t, 'Feed', '500')
    await type(t, 'Plunge', '200')
    // the Ø field gives way to the tool's own
    expect(within(t.panel()).queryByRole('combobox', { name: 'Tool Ø' })).toBeNull()
    expect(within(t.panel()).getByRole('button', { name: 'Suggest feeds' })).toBeVisible()
    await t.user.click(within(t.panel()).getByRole('radio', { name: 'Helix' }))
    await type(t, 'Hole Ø', '10')
    await t.user.click(within(t.panel()).getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(t.callsOf('run.quickCut.check')).toHaveLength(1))
    expect(t.callsOf('run.quickCut.check')[0]).toMatchObject({
      cut: {
        kind: 'drill',
        at: [10, 10],
        method: 'helix',
        holeDiameter: 10,
        pitch: 0.5,
        direction: 'climb',
        tool: { type: 'flatEndMill' },
      },
    })
    // a non-number: the field says so and nothing is checked
    await type(t, 'Pitch per turn', 'abc')
    expect(t.field('Pitch per turn')).toHaveAttribute('aria-invalid', 'true')
    expect(within(t.panel()).getByRole('button', { name: 'Start' })).toHaveAccessibleDescription(
      'Fix the fields first.',
    )
    await expectNoAxeViolations()
  })

  it('the fields have the adjust steps and expressions of the inspectors (DF1475)', async () => {
    const t = await renderPanel()
    await t.user.click(within(t.panel()).getByRole('radio', { name: 'Surface' }))
    for (const [name, text] of [
      ['Corner 1 X', '0'],
      ['Corner 1 Y', '0'],
      ['Corner 2 X', '10 + 20'],
      ['Corner 2 Y', '1in'],
      ['Per pass', '1'],
      ['Spindle', '18000'],
      ['Feed', '1000'],
      ['Plunge', '300'],
    ] as const)
      await type(t, name, text)
    expect(t.field('Corner 2 X')).toHaveValue('10 + 20')
    expect(t.field('Corner 2 Y')).toHaveValue('1in')
    await t.user.click(t.field('Depth'))
    const steps = await screen.findByRole('dialog', { name: /Depth/ })
    expect(steps).toBeVisible()
    await t.user.keyboard('{ArrowUp}')
    expect(t.field('Depth')).toHaveValue('0.6')
    await t.user.click(within(t.panel()).getByRole('button', { name: 'Preview' }))
    await waitFor(() =>
      expect(t.callsOf('run.quickCut.check').at(-1)).toMatchObject({
        cut: {
          corners: [
            [0, 0],
            [30, 25.4],
          ],
          depth: 0.6,
        },
      }),
    )
    // a stepped feed is the user's own, as a typed one
    await t.user.click(t.field('Feed'))
    await t.user.keyboard('{ArrowUp}')
    expect(t.field('Feed')).toHaveValue('1100')
    await expectNoAxeViolations()
  })

  // docs/modes/run-quick-cuts.md#whose-feeds-alpha-uxr13
  describe('whose feeds (UXR13)', () => {
    const preset = (materialClass: string, f: string) => ({
      name: materialClass,
      materialClass,
      spindleSpeed: rpm('18000'),
      feedRate: feed(f),
      plungeRate: feed('200'),
      stepdown: len('1'),
    })
    const F = 'Feed'
    /** A large tool with an aluminium and a plastic preset chosen, a small one with wood's only. */
    async function twoTools(answer: 'known' | 'refused') {
      const big = { ...flat6(), name: 'Big one' }
      const t = await renderPanel(
        { ...big, presets: [preset('aluminum', '800'), preset('plastic', '1200')] },
        { ...big, name: 'Small one', diameter: len('1'), presets: [preset('softwood', '1500')] },
      )
      const of = (value: number) => ({ value })
      t.bridge.handle('feedsSpeeds.suggest', () =>
        answer === 'known'
          ? ok({
              spindleSpeed: of(20000),
              feedRate: of(90),
              plungeRate: of(30),
              stepdown: of(0.1),
            })
          : {
              ok: false,
              error: { code: 'command.unknown', message: 'No data', issues: [], frames: [] },
              retryable: false,
            },
      )
      act(() => t.store().getState().setPlan(t.planId))
      // another free choice does not matter: the plan's machine cuts
      act(() => t.store().setState({ machineId: 'other' }))
      const pick = async (box: string, name: string | RegExp) => {
        await t.user.click(within(t.panel()).getByRole('combobox', { name: box }))
        await t.user.click(await screen.findByRole('option', { name }))
      }
      await pick('Tool', /Big one/)
      await pick('Material', /alumin/i)
      await waitFor(() => expect(t.field(F)).toHaveValue('800'))
      return { ...t, pick }
    }

    it('a small tool without a preset for the material gets the calculator’s, not the large one’s', async () => {
      const t = await twoTools('known')
      await t.pick('Tool', /Small one/)
      await waitFor(() => expect(t.field(F)).toHaveValue('90'))
      expect(t.field('Plunge')).toHaveValue('30')
      expect(t.field('Spindle')).toHaveValue('20000')
      expect(t.callsOf('feedsSpeeds.suggest').at(-1)).toMatchObject({
        materialClass: 'aluminum',
        machineLibraryItemId: t.machineId,
      })
      // no plan and no machine: no spindle limit to suggest within, so nothing is filled
      act(() => t.store().setState({ planId: NO_PLAN, machineId: undefined }))
      await waitFor(() => expect(t.field(F)).toHaveValue(''))
      // DF1497: nor on request, and the button says what it waits for
      const suggest = within(t.panel()).getByRole('button', { name: 'Suggest feeds' })
      expect(suggest).toBeDisabled()
      expect(suggest).toHaveAccessibleDescription(/^Choose a library machine first/)
      expect(within(t.panel()).getByText('No machine')).toBeVisible()
      act(() => t.store().setState({ machineId: 'other' }))
      await waitFor(() => expect(suggest).toBeEnabled())
      await waitFor(() => expect(t.field(F)).toHaveValue('90'))
      expect(t.callsOf('feedsSpeeds.suggest').at(-1)).toMatchObject({
        machineLibraryItemId: 'other',
      })
      t.unmount()
    })

    it('no answer: the feeds are marked as not set and the cut waits; so for a typed tool', async () => {
      const t = await twoTools('refused')
      const start = () => within(t.panel()).getByRole('button', { name: 'Start' })
      for (const name of [/Small one/, /^Other tool/]) {
        await t.pick('Tool', /Big one/)
        await waitFor(() => expect(t.field(F)).toHaveValue('800'))
        await t.pick('Tool', name)
        await waitFor(() => expect(t.field(F)).toHaveValue(''))
        expect(within(t.panel()).getAllByText('Not set').length).toBeGreaterThanOrEqual(3)
        expect(start()).toBeDisabled()
        expect(start()).toHaveAccessibleDescription('Fix the fields first.')
      }
      await expectNoAxeViolations()
      t.unmount()
    })

    it('another Material fills again, but not over a value typed since the tool was chosen', async () => {
      const t = await twoTools('known')
      await type(t, 'Plunge', '77')
      await t.pick('Material', /plastic/i)
      await waitFor(() => expect(t.field(F)).toHaveValue('1200'))
      expect(t.field('Plunge')).toHaveValue('77')
      await t.pick('Material', /softwood/i)
      await waitFor(() => expect(t.field(F)).toHaveValue('90'))
      expect(t.field('Plunge')).toHaveValue('77')
      // choosing a tool starts over
      await t.pick('Tool', /Small one/)
      await waitFor(() => expect(t.field(F)).toHaveValue('1500'))
      expect(t.field('Plunge')).toHaveValue('200')
      t.unmount()
    })
  })
})
