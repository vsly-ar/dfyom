// Marks from Run in the built app (hardening DF135 C2): a pocket and a chamfer on its rim, planned
// through the bridge, run to the end on the virtual machine with the test seam
// DFYOM_TEST_VIRTUAL_CUT_MARKS=1 (the virtual machine counts as real for the marks; without it, it
// marks nothing). The run section says "Marked 2 operations as already cut in Design." with Undo;
// Design's rows show the run's Cut marker; an edit of the run-cut pocket turns it into "Changed".
// DF226 RO6 (OQ8): a Stop above 90 % of the pocket leaves it completed (stopped); the offer lists
// it not ticked with its percentage, the chamfer (never started) not at all; ticked, it is marked
// by run. DF248: the first test switches on Settings › Project › Mark as cut after a run; by
// default a run to the end marks nothing and offers its operations ticked with Mark cut, which
// marks them by run (with the as-cut fingerprint DF246's recut needs).
// With DFYOM_SHOTS=<dir> to <dir>/ro6-offer-light.png and df248-mark-cut-{light,dark}.png
// (1280 × 800).
// Windows stay hidden (fixture). Selectors are roles and accessible names.
// Docs: docs/modes/cut-state.md#marking, #implementation-c2,
// docs/modes/run-operations.md#implementation-ro6
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { PartDTO } from '../src/core/design/part.dto'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, launchApp, test, zeroXyz } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const ALU = {
  name: 'Alu',
  materialClass: 'aluminum',
  spindleSpeed: '18000',
  feedRate: '900',
  plungeRate: '300',
  stepdown: '1',
  stepover: '2.4',
}

/**
 * A block with a pocket and a chamfer on its rim. Returns the part and the plan. `slow` (RO6):
 * a larger pocket in half-millimetre steps, so its percentage moves slowly enough to stop above
 * 90 %.
 */
async function pocketPlan(page: Page, slow = false): Promise<{ partId: string; planId: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  for (const tool of [
    { name: 'Flat 6', type: 'flatEndMill', fluteLength: '20' },
    { name: 'Chamfer 6', type: 'chamferMill', angle: '90', fluteLength: '8' },
  ])
    await call('library.tool.add', {
      values: {
        diameter: '6',
        overallLength: '50',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [slow ? { ...ALU, feedRate: '600', stepdown: '0.5' } : ALU],
        ...tool,
      },
    })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Shapeoko',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Run marks', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: slow ? '50' : '40',
      width: slow ? '30' : '24',
      cornerRadius: '4',
    },
    depth: '3',
  })
  await call('design.chamfer.add', { partId, edgeOf: 'pocket1', width: '1' })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return { partId, planId }
}

/** Connects the virtual machine at 10×, sets the work zero and runs the plan to the end. */
async function runToTheEnd(page: Page) {
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText('Simulation · 10×')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await navigator.getByRole('radio', { name: '100 mm' }).click()
  for (const name of ['Jog X−', 'Jog Y−'])
    for (let i = 0; i < 4; i++) {
      await navigator.getByRole('button', { name }).click()
      await expect(machine.getByText('Idle')).toBeVisible()
    }
  await navigator.getByRole('radio', { name: '10 mm' }).click()
  for (let i = 0; i < 5; i++) {
    await navigator.getByRole('button', { name: 'Jog Z−' }).click()
    await expect(machine.getByText('Idle')).toBeVisible()
  }
  await zeroXyz(page)
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await page
    .getByRole('dialog', { name: 'Start run?' })
    .getByRole('button', { name: 'Start simulation' })
    .click()
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const complete = page.getByText(/^Run complete: \d+ lines in/)
  for (;;) {
    await expect(waits().or(complete)).toBeVisible({ timeout: 120_000 })
    if (await complete.isVisible()) break
    const title = (await waits().getByRole('heading').first().textContent()) ?? ''
    await waits().getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByRole('dialog', { name: title })).toBeHidden()
  }

  return { inspector, navigator }
}

test('run: a run to the end marks its operations already cut, by run; an edit shows Changed (DF135 C2) @run', async () => {
  test.setTimeout(240_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  // only this launch: the virtual machine's runs count as real for the marks (the test seam)
  process.env['DFYOM_TEST_VIRTUAL_CUT_MARKS'] = '1'
  const { app, rendererErrors } = await launchApp(dataDir).finally(() => {
    delete process.env['DFYOM_TEST_VIRTUAL_CUT_MARKS']
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const { partId } = await pocketPlan(page)
    // DF248: marks by itself only when the project says so (Settings › Project, off by default)
    await page.getByRole('button', { name: 'Settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    const markSetting = settings.getByRole('switch', { name: 'Mark as cut after a run' })
    await expect(markSetting).not.toBeChecked()
    await markSetting.click()
    await expect(markSetting).toBeChecked()
    await settings.getByRole('button', { name: 'Done' }).click()
    await expect(settings).toBeHidden()
    const part = async () =>
      (await bridgeCall<{ part: PartDTO }>(page, 'design.part.get', { partId })).part
    const navigator = page.getByRole('navigation', { name: 'Navigator' })

    // ── Run on the virtual machine to the end ────────────────────────────────────────────────
    expect((await part()).alreadyCut).toBeUndefined()
    const { inspector } = await runToTheEnd(page)

    // ── the marks: the notice with Undo, the design's list by run ────────────────────────────
    const notice = inspector.getByRole('status', { name: 'Already cut' })
    await expect(notice).toContainText('Marked 2 operations as already cut in Design.')
    await expect(notice).toContainText('Pocket 1, Chamfer 1')
    await expect(notice.getByRole('button', { name: 'Undo' })).toBeVisible()
    await expect.poll(async () => (await part()).alreadyCut).toEqual(['pocket1', 'chamfer1'])
    const marks = (await part()).alreadyCutMarks!
    expect(marks['pocket1']).toMatchObject({ by: 'run', fingerprint: expect.any(String) })
    expect(marks['chamfer1']).toMatchObject({ by: 'run' })
    await navigator.getByRole('button', { name: 'Stop simulation' }).click()

    // ── Design: the rows' Cut markers; editing the run-cut pocket shows Changed ─────────────────
    await page.keyboard.press('ControlOrMeta+1')
    await expect(page.getByRole('radio', { name: 'Design' })).toBeChecked()
    const rows = page.locator('[data-cut-marker="run"]')
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toContainText('Cut')
    await bridgeCall(page, 'design.pocket.update', { partId, operationId: 'pocket1', depth: '4' })
    // DF250: the chamfer stands on the pocket's edge, so its placement context changed too.
    const changed = page.locator('[data-cut-marker="run"][data-tone="warning"]')
    await expect(changed).toHaveCount(2)
    await expect(changed.first()).toContainText('Changed')
    await expect(changed.last()).toContainText('Changed')
    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('run: a Stop above 90 % offers the pocket not ticked, with its percentage (DF226 RO6) @run', async () => {
  test.setTimeout(300_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  process.env['DFYOM_TEST_VIRTUAL_CUT_MARKS'] = '1'
  const { app, rendererErrors } = await launchApp(dataDir).finally(() => {
    delete process.env['DFYOM_TEST_VIRTUAL_CUT_MARKS']
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 800 })
    const { partId } = await pocketPlan(page, true)
    const part = async () =>
      (await bridgeCall<{ part: PartDTO }>(page, 'design.part.get', { partId })).part
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    await page.keyboard.press('ControlOrMeta+3')
    await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
    const inspector = page.getByRole('complementary', { name: 'Inspector' })
    if (!(await inspector.isVisible()))
      await page.getByRole('button', { name: 'Inspector' }).click()
    const machine = page.getByRole('group', { name: 'Machine' })
    await navigator.getByRole('radio', { name: 'Simulation' }).click()
    await navigator.getByRole('combobox', { name: 'Time scale' }).click()
    await page.getByRole('option', { name: '10×' }).click()
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(machine.getByText('Simulation · 10×')).toBeVisible()
    await navigator.getByRole('button', { name: 'Home' }).click()
    await expect(machine.getByText('Idle')).toBeVisible()
    await navigator.getByRole('radio', { name: '100 mm' }).click()
    for (const name of ['Jog X−', 'Jog Y−'])
      for (let i = 0; i < 4; i++) {
        await navigator.getByRole('button', { name }).click()
        await expect(machine.getByText('Idle')).toBeVisible()
      }
    await navigator.getByRole('radio', { name: '10 mm' }).click()
    for (let i = 0; i < 5; i++) {
      await navigator.getByRole('button', { name: 'Jog Z−' }).click()
      await expect(machine.getByText('Idle')).toBeVisible()
    }
    await zeroXyz(page)
    await inspector.getByRole('button', { name: 'Start run' }).click()
    await page
      .getByRole('dialog', { name: 'Start run?' })
      .getByRole('button', { name: 'Start simulation' })
      .click()

    // ── the pocket cuts past 92 %, then Stop ──────────────────────────────────────────────────
    // read under a Feed hold: on a slow window the pass's last 8 % ran out between reading 92 %
    // and the Stop click (DF437, RO6); held, the percentage read is the one Stop sees
    const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
    const card = navigator.getByRole('region', { name: 'Current operation' })
    const resume = machine.getByRole('button', { name: 'Resume', exact: true })
    let slowed = false
    const percent = async () =>
      Number(
        (
          (await card
            .getByText(/^\d+ %$/)
            .first()
            .textContent()) ?? '0'
        ).split(' ')[0],
      )
    await expect
      .poll(
        async () => {
          if (await waits().isVisible())
            await waits().getByRole('button', { name: 'Continue' }).click()
          if (!(await card.isVisible()) || (await card.getAttribute('data-cutting')) === null)
            return 0
          // PW7: the pocket's last pass (its roughing done)
          if (!((await card.textContent()) ?? '').includes('Pocket 1 · Walls')) return 0
          if ((await percent()) < 85) return 0
          await page.getByRole('button', { name: 'Feed hold', exact: true }).click()
          await expect(resume).toBeEnabled()
          const held = (await card.textContent())?.includes('Pocket 1 · Walls')
            ? await percent()
            : 0
          if (held <= 91) {
            // the last 8 % at a tenth of the feed: on a slow window it ran out between two reads
            // (DF437); the override changes how fast the pass goes, not what it cuts
            if (!slowed) await bridgeCall(page, 'run.override.set', { feed: 10 })
            slowed = true
            await resume.click()
          }
          return held
        },
        { timeout: 180_000, intervals: [50] },
      )
      .toBeGreaterThan(91)
    await machine.getByRole('button', { name: 'Stop' }).click()
    const list = navigator.getByRole('list', { name: 'Passes' })
    await expect(
      list.getByRole('button', { name: /^Pocket 1 · Walls, Completed \(stopped\)/ }),
    ).toBeVisible({ timeout: 30_000 })

    // ── the offer: the pocket not ticked with its percentage, the chamfer not offered ──────────
    const offer = inspector.getByRole('group', { name: 'Already cut' })
    await offer.scrollIntoViewIfNeeded().catch(() => undefined)
    await page.mouse.move(0, 0)
    if (process.env['DFYOM_SHOTS'] !== undefined)
      await page.screenshot({ path: join(process.env['DFYOM_SHOTS'], 'ro6-offer-light.png') })
    const pocket = offer.getByRole('checkbox', { name: 'Pocket 1' })
    await expect(pocket).not.toBeChecked()
    await expect(offer).toContainText(/Completed \(stopped\) · (9\d|100) %/)
    await expect(offer.getByRole('checkbox')).toHaveCount(1)
    const mark = offer.getByRole('button', { name: 'Mark as already cut' })
    await expect(mark).toBeDisabled()
    expect((await part()).alreadyCut).toBeUndefined()
    await pocket.click()
    await mark.click()
    await expect(inspector.getByRole('status', { name: 'Already cut' })).toContainText(
      'Marked 1 operation as already cut in Design.',
    )
    await expect.poll(async () => (await part()).alreadyCut).toEqual(['pocket1'])
    expect((await part()).alreadyCutMarks?.['pocket1']).toMatchObject({ by: 'run' })
    await navigator.getByRole('button', { name: 'Stop simulation' }).click()
    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('run: by default a run to the end marks nothing; Mark cut marks its operations by run (DF248) @run', async () => {
  test.setTimeout(240_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  process.env['DFYOM_TEST_VIRTUAL_CUT_MARKS'] = '1'
  const { app, rendererErrors } = await launchApp(dataDir).finally(() => {
    delete process.env['DFYOM_TEST_VIRTUAL_CUT_MARKS']
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const { partId } = await pocketPlan(page)
    const part = async () =>
      (await bridgeCall<{ part: PartDTO }>(page, 'design.part.get', { partId })).part
    const { inspector, navigator } = await runToTheEnd(page)

    // ── the offer: every operation ticked, Mark cut; nothing marked yet ───────────────────────
    const offer = inspector.getByRole('group', { name: 'Already cut' })
    await expect(offer).toContainText(/^Cut: 2 operations/)
    await expect(offer.getByRole('checkbox')).toHaveCount(2)
    for (const box of await offer.getByRole('checkbox').all()) await expect(box).toBeChecked()
    expect((await part()).alreadyCut).toBeUndefined()
    const shots = process.env['DFYOM_SHOTS']
    if (shots !== undefined)
      for (const theme of ['dark', 'light'] as const) {
        await page.getByRole('button', { name: 'Settings' }).click()
        const settings = page.getByRole('dialog', { name: 'Settings' })
        await settings.getByRole('radio', { name: theme === 'light' ? 'Light' : 'Dark' }).click()
        await settings.getByRole('button', { name: 'Done' }).click()
        await expect(settings).toBeHidden()
        await offer.scrollIntoViewIfNeeded().catch(() => undefined)
        await page.mouse.move(0, 0)
        await page.waitForTimeout(500)
        await page.screenshot({ path: join(shots, `df248-mark-cut-${theme}.png`) })
      }
    await offer.getByRole('button', { name: 'Mark cut' }).click()
    await expect(inspector.getByRole('status', { name: 'Already cut' })).toContainText(
      'Marked 2 operations as already cut in Design.',
    )
    await expect.poll(async () => (await part()).alreadyCut).toEqual(['pocket1', 'chamfer1'])
    // the same marks as by itself: by run, with the as-cut fingerprint (DF246's recut margin)
    expect((await part()).alreadyCutMarks?.['pocket1']).toMatchObject({
      by: 'run',
      fingerprint: expect.any(String),
    })
    await navigator.getByRole('button', { name: 'Stop simulation' }).click()
    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
