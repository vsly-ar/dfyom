// Hardening DF226 RO2 in the built app (the e2e's watch part): a plan with two tools (a pocket
// and its chamfer) runs on the virtual machine; the Run navigator's Operations section shows the
// operations (DF228 RL3; the Run group before): the current-operation card (count, label, tool in bold,
// progress, time left) in machining order with the list's rows, the first one done once the run
// is in the second; a row's click opens the gCode panel at the operation's first line; after the
// run every row is done. With DFYOM_RENDERS=1 light and dark renders go to
// design/features/renders/df226-run-operations-*.png; with DFYOM_SHOTS=<dir> to
// <dir>/ro2-run-operations-{light,dark}.png. RO3 (the record's part): Stop mid-operation, the
// list says the operation stopped with its percentage and the line it stopped at; with
// DFYOM_SHOTS=<dir> to <dir>/ro3-list-after-stop-{light,dark}.png. Windows stay hidden (fixture).
// RO4: "Stop and start next" in the first operation: the confirmation, the stop, the second
// operation's start waiting at its tool; the list says the first one stopped with its line; with
// DFYOM_SHOTS=<dir> to <dir>/ro4-{button,confirm,list-after-skip}-{light,dark}.png.
// RO5: after a Stop the row's "Resume … from where it stopped…" opens the pre-flight at the stop
// line's resume point; "Then: Stop after" runs the pocket to its end and the lead-out; the pocket
// is done, the chamfer skipped; with DFYOM_SHOTS=<dir> to
// <dir>/ro5-{row,resume-from,stop-after}-{light,dark}.png.
// DF228 RL3: the card and the list sit at the top of the navigator (the Operations section); the
// card keeps its box after the run (where it ended); the section keeps its height while the run
// streams from one operation into the next; before connecting the list is the plan's. With
// DFYOM_SHOTS=<dir> to <dir>/rl3-{disconnected,running,stopped}-{1280,1920}-{light,dark}.png.
// DF228 RL2: the tool panels are dock tabs (Probing first, gCode never the default, Simulation
// selected at the first simulation), each with its reason chip, and the jog pad keeps its place
// while the dock's tab changes; with DFYOM_SHOTS=<dir> to
// <dir>/rl2-{disconnected,simulating,running,simulation}-{1280,1920}-{light,dark}.png.
// DF1187: a pocket's roughing marked as cut from Plan's pass list and from Run's list: it stays in
// the list as Cut, the pre-flight says "Counts as cut", and the program starts with the finish;
// with DFYOM_SHOTS=<dir> to <dir>/df1187-{plan,run,preflight}-{light,dark}.png. DF1238: then a new
// piece is refused in the finalized plan until Clear marks (df1238-{new-piece,cleared}).
// Selectors are roles and accessible names.
// Doc: docs/modes/run-operations.md#implementation-ro2, #implementation-ro3, #implementation-ro4,
// #implementation-ro5, docs/modes/run-layout.md#1-operations-at-the-top-of-the-navigator
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, GO_ON, jogToStart, samePiece, test, zeroXyz } from './app.fixture'
import { atProgress, untilFired } from './run-pace'
import { chooseCut } from './run-start'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const RENDERS = process.env['DFYOM_RENDERS'] === '1'
const SHOTS = process.env['DFYOM_SHOTS']
const rendersDir = resolve(__dirname, '../design/features/renders')

async function capture(page: Page, shot = 'ro2-run-operations', render = true): Promise<void> {
  if ((!RENDERS || !render) && SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(300)
    if (RENDERS && render)
      await page.screenshot({ path: `${rendersDir}/df226-run-operations-${theme}.png` })
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/${shot}-${theme}.png` })
  }
  // back to the app's theme
  await page.evaluate(() =>
    (
      globalThis as unknown as {
        document: { documentElement: { removeAttribute(n: string): void } }
      }
    ).document.documentElement.removeAttribute('data-theme'),
  )
}

/** DF228 RL3: light and dark at 1280 × 800 and 1920 × 1080, back to 1280 × 800 after. */
async function captureSizes(page: Page, state: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const [w, h] of [
    [1280, 800],
    [1920, 1080],
  ] as const) {
    await page.setViewportSize({ width: w, height: h })
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => {
        const doc = (
          globalThis as unknown as {
            document: { documentElement: { setAttribute(n: string, v: string): void } }
          }
        ).document
        doc.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(300)
      await page.screenshot({ path: `${SHOTS}/rl3-${state}-${w}-${theme}.png` })
    }
  }
  await page.evaluate(() =>
    (
      globalThis as unknown as {
        document: { documentElement: { removeAttribute(n: string): void } }
      }
    ).document.documentElement.removeAttribute('data-theme'),
  )
  await page.setViewportSize({ width: 1280, height: 800 })
}

const ALU = {
  name: 'Alu',
  materialClass: 'aluminum',
  spindleSpeed: '18000',
  feedRate: '600',
  plungeRate: '150',
  stepdown: '0.5',
  stepover: '2.4',
}

/**
 * A pocket for a flat end mill and its chamfer for a chamfer mill, and the plan. PW7: the run's
 * rows are passes; without `walls` the pocket's walls pass is off (one row per operation).
 */
async function twoToolPlan(page: Page, walls = false): Promise<void> {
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
        presets: [ALU],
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
  await call('project.create', { name: 'Operations', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '50',
      width: '30',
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
  if (walls) return
  const { operations } = await call<{ operations: { id: string; kind: string }[] }>(
    'plan.operation.list',
    { planId },
  )
  const pocket = operations.find((o) => o.kind === 'pocket')!
  await call('plan.operation.update', {
    planId,
    planOperationId: pocket.id,
    passes: [{ id: `${pocket.id}.walls`, enabled: false }],
  })
}

/**
 * Run mode, the virtual machine at 10×, homed and zeroed, the plan's run started. `disconnected`
 * runs in Run mode before connecting (RL3: the plan's operations).
 */
async function startRun(
  page: Page,
  disconnected?: (navigator: ReturnType<Page['getByRole']>) => Promise<void>,
  beforeStart?: () => Promise<void>,
  walls = false,
) {
  await page.waitForLoadState('domcontentloaded')
  // 1600 × 1000: 1280 × 800 at the old 13 px root; the dock's pane minimums are in rem, so at the
  // designed 16 px root (DF393) a 1280 px window folds its second pane
  await page.setViewportSize({ width: 1600, height: 1000 })
  await twoToolPlan(page, walls)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  if (disconnected !== undefined) await disconnected(navigator)

  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText('Simulation · 10×')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await jogToStart(page)
  await zeroXyz(page)
  if (beforeStart !== undefined) await beforeStart()
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  await page
    .getByRole('dialog', { name: 'Start run?' })
    .getByRole('button', { name: 'Start simulation' })
    .click()
  return { navigator, inspector, machine }
}

/**
 * DF228 RL2: light and dark at 1280 × 800 and 1920 × 1080 with the dock's `tab` selected (each
 * window size class keeps its own layout, so the tab is chosen at each size), back to 1280 × 800.
 */
async function captureDock(page: Page, state: string, tab: RegExp): Promise<void> {
  if (SHOTS === undefined) return
  const dock = page.getByRole('region', { name: 'Dock' })
  for (const [w, h] of [
    [1280, 800],
    [1920, 1080],
  ] as const) {
    await page.setViewportSize({ width: w, height: h })
    await dock.getByRole('tab', { name: tab }).click()
    await page.mouse.move(0, 0)
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => {
        const doc = (
          globalThis as unknown as {
            document: { documentElement: { setAttribute(n: string, v: string): void } }
          }
        ).document
        doc.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(300)
      await page.screenshot({ path: `${SHOTS}/rl2-${state}-${w}-${theme}.png` })
    }
  }
  await page.evaluate(() =>
    (
      globalThis as unknown as {
        document: { documentElement: { removeAttribute(n: string): void } }
      }
    ).document.documentElement.removeAttribute('data-theme'),
  )
  await page.setViewportSize({ width: 1280, height: 800 })
}

test('run: the navigator shows the operations, the current one as a card (DF226 RO2, DF228 RL3) @run', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  // the pocket at real time (≈ 7 min) until the checks under it are done: at 10× it ended after
  // 43 s, and on a slow runner its tool change's modal then hid the dock from role queries (DF687)
  const { navigator, inspector } = await startRun(page, undefined, () =>
    bridgeCall(page, 'run.timeScale.set', { scale: 1 }),
  )

  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const continueWait = async (): Promise<void> => {
    if (!(await waits().isVisible())) return
    const title = (await waits().getByRole('heading').first().textContent()) ?? ''
    await waits().getByRole('button', { name: GO_ON }).click()
    await expect(page.getByRole('dialog', { name: title })).toBeHidden()
  }
  // DF228 RL3: at the top of the navigator, the card above the list
  const list = navigator.getByRole('list', { name: 'Passes' })
  const card = navigator.getByRole('region', { name: 'Current operation' })

  // past the start's waits: the first operation cuts, the card in its place, the next pending
  await expect
    .poll(
      async () => {
        await continueWait()
        return (await card.isVisible()) && (await card.getAttribute('data-cutting')) !== null
      },
      { timeout: 120_000 },
    )
    .toBe(true)
  await expect(card).toContainText('Pass 1 of 2')
  // RL3: the Operations section's height while the run streams and after it (DF34: what is under
  // it, the jog pad, keeps its place; the sections between change with the run's state)
  const section = navigator.getByRole('region', { name: 'Passes' })
  const opsHeight = async () => (await section.boundingBox())?.height
  const opsAt = await opsHeight()
  await expect(card.locator('strong[data-tool-name]')).toHaveText(/^Flat 6/)
  await expect(card.getByRole('progressbar', { name: 'Operation progress' })).toBeVisible()
  await expect(card).toContainText(/(About \d+ min|Under a minute) left/)
  const next = list.getByRole('button', { name: /, Pending, / })
  await expect(next).toHaveCount(1)
  await expect(next).toHaveAttribute('aria-label', /Tool 2: Chamfer 6/)
  // the program's time left beside the elapsed time
  await expect(inspector.getByText(/ · (About \d+ min|Under a minute) left$/)).toBeVisible()
  // progress by estimated time moves on
  const percent = async () =>
    Number(
      (
        (await card
          .getByText(/^\d+ %$/)
          .first()
          .textContent()) ?? '0'
      ).split(' ')[0],
    )
  const p0 = await percent()
  await expect.poll(percent, { timeout: 60_000 }).toBeGreaterThan(p0)
  await page.mouse.move(0, 0)
  // the Run group in view (runs in the renderer; no DOM lib here, hence the cast)
  await list.evaluate((e) =>
    (e as unknown as { scrollIntoView(o: object): void }).scrollIntoView({ block: 'center' }),
  )
  await capture(page)

  // a row's click shows the dock's gCode tab at the operation's first line (DF228 RL1: it expands
  // a collapsed dock)
  const dock = page.getByRole('region', { name: 'Dock' })
  await page.keyboard.press('ControlOrMeta+Shift+J')
  await expect(dock.getByRole('button', { name: 'Dock', exact: true })).toHaveAttribute(
    'aria-expanded',
    'false',
  )
  await next.click()
  await expect(next).toHaveAttribute('aria-pressed', 'true')
  const panel = dock.getByRole('tabpanel', { name: 'gCode' })
  await expect(dock.getByRole('button', { name: 'Dock', exact: true })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await expect(panel.getByRole('button', { name: 'Follow' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  await expect(panel.locator('[data-revealed]')).toBeInViewport()
  await next.click()
  await expect(next).toHaveAttribute('aria-pressed', 'false')
  // the first operation's rest at 100× (DF437, a shard's 30 min); the chamfer at 10× and a 10 %
  // feed from its tool change: at 10× and 100 % it could end before one row read Done on CI (a
  // hold from the status pushes fired in the tool change's wait, where a hold is refused; at 1×
  // its spin-up and lead-in outlasted the Done check)
  await bridgeCall(page, 'run.timeScale.set', { scale: 100 })

  const continueSlowed = async (): Promise<void> => {
    if (!(await waits().isVisible())) return
    await bridgeCall(page, 'run.timeScale.set', { scale: 10 })
    await bridgeCall(page, 'run.override.set', { feed: 10 })
    await continueWait()
  }

  // in the second operation (after its tool change) the first one is done
  await expect
    .poll(
      async () => {
        // one look: the wait can open between two, and continued unslowed (CI run 48561922098)
        await continueSlowed()
        const text = await card.textContent().catch(() => '')
        // DF667: the card reads Pass 2 from the tool change's line, before its wait opens; the
        // wait's modal then hid the list from the a11y tree (CI run 48969551505)
        return (await waits().isVisible()) ? '' : text
      },
      { timeout: 180_000 },
    )
    .toContain('Pass 2 of 2')
  // the card can read Pass 2 just before the wait opens: its modal then empties the rows' names
  await expect
    .poll(
      async () => {
        await continueSlowed()
        return list.getByRole('button', { name: / Done(,|$)/, includeHidden: true }).count()
      },
      { timeout: 60_000 },
    )
    .toBe(1)
  await expect(card.locator('strong[data-tool-name]')).toHaveText(/^Chamfer 6/)
  expect(await opsHeight()).toBe(opsAt)
  await bridgeCall(page, 'run.override.set', { feed: 100 })
  await bridgeCall(page, 'run.timeScale.set', { scale: 100 })

  const complete = page.getByText(/^Run complete: \d+ lines in/)
  for (;;) {
    await expect(waits().or(complete)).toBeVisible({ timeout: 180_000 })
    if (await complete.isVisible()) break
    await continueWait()
  }
  // after the run: every operation done; RL3: the card keeps its box, on the last one, done
  await expect(list.getByRole('button', { name: / Done(,|$)/ })).toHaveCount(2)
  await expect(card).toHaveAttribute('data-phase', 'rest')
  await expect(card).toContainText('Done')
  expect(await opsHeight()).toBe(opsAt)
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})

test('run: a stopped operation keeps its percentage and stop line in the list (DF226 RO3) @run', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  const { navigator, machine } = await startRun(page, async (nav) => {
    // DF228 RL3: before connecting, the plan's operations, all pending, no card
    const section = nav.getByRole('region', { name: 'Passes' })
    await expect(section.getByRole('combobox', { name: 'Plan' })).toBeVisible()
    await expect(section.getByRole('button', { name: /, Pending/ })).toHaveCount(2)
    await expect(section.getByRole('region', { name: 'Current operation' })).toHaveCount(0)
    await page.mouse.move(0, 0)
    await captureSizes(page, 'disconnected')
  })
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  // DF228 RL3: at the top of the navigator, the card above the list
  const list = navigator.getByRole('list', { name: 'Passes' })
  const card = navigator.getByRole('region', { name: 'Current operation' })
  // past the start's waits, the first operation cuts past a few percent
  await expect
    .poll(
      async () => {
        if (await waits().isVisible()) await waits().getByRole('button', { name: GO_ON }).click()
        if (!(await card.isVisible()) || (await card.getAttribute('data-cutting')) === null)
          return 0
        const text =
          (await card
            .getByText(/^\d+ %$/)
            .first()
            .textContent()) ?? '0'
        return Number(text.split(' ')[0])
      },
      { timeout: 120_000 },
    )
    .toBeGreaterThan(5)
  await page.mouse.move(0, 0)
  await captureSizes(page, 'running')
  // Stop: hold, standstill, reset; the record says where it stopped
  await machine.getByRole('button', { name: 'Stop' }).click()
  const stopped = list.getByRole('button', {
    name: /^Pocket \d+ .*(· stopped|Completed \(stopped\))/,
  })
  await expect(stopped).toBeVisible({ timeout: 30_000 })
  await expect(stopped).toContainText(/\d+ % · stopped|Completed \(stopped\)/)
  await expect(stopped).toContainText(/Line [\d,]+/)
  await expect(stopped).toHaveAttribute('aria-label', /Stopped at line [\d,]+/)
  await expect(list.getByRole('button', { name: /, Pending, / })).toHaveCount(1)
  // RL3: the card keeps its box, on where it stopped, with its line
  await expect(card).toHaveAttribute('data-phase', 'rest')
  await expect(card).toContainText(/Stopped|Completed \(stopped\)/)
  await expect(card).toContainText(/Line [\d,]+/)
  await page.mouse.move(0, 0)
  await captureSizes(page, 'stopped')
  await list.evaluate((e) =>
    (e as unknown as { scrollIntoView(o: object): void }).scrollIntoView({ block: 'center' }),
  )
  await capture(page, 'ro3-list-after-stop', false)
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  // DF85: the plan's duplicate (how an inUse plan is changed), chosen in Run, offers the resume
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await expect(inspector.getByRole('button', { name: 'Resume from…' })).toBeVisible()
  const { lastRun } = await bridgeCall<{ lastRun?: { planId?: string } }>(page, 'run.status.get')
  await bridgeCall(page, 'plan.duplicate', { planId: lastRun?.planId })
  const choose = navigator.getByRole('combobox', { name: 'Plan' })
  await choose.click()
  await page.getByRole('option', { name: /\(copy\)$/ }).click()
  await expect(choose).toHaveText(/\(copy\)$/)
  await expect(inspector.getByRole('button', { name: 'Resume from…' })).toBeVisible()
  expect(dfyom.rendererErrors).toEqual([])
})

test('run: a stopped operation resumes from where it stopped and stops after it (DF226 RO5) @run', async ({
  dfyom,
}) => {
  test.setTimeout(420_000)
  const page = await dfyom.app.firstWindow()
  const { navigator, machine } = await startRun(page)
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  // DF228 RL3: at the top of the navigator, the card above the list
  const list = navigator.getByRole('list', { name: 'Passes' })
  const card = navigator.getByRole('region', { name: 'Current operation' })
  await expect
    .poll(
      async () => {
        if (await waits().isVisible()) await waits().getByRole('button', { name: GO_ON }).click()
        if (!(await card.isVisible()) || (await card.getAttribute('data-cutting')) === null)
          return 0
        const text =
          (await card
            .getByText(/^\d+ %$/)
            .first()
            .textContent()) ?? '0'
        return Number(text.split(' ')[0])
      },
      { timeout: 120_000 },
    )
    .toBeGreaterThan(20)
  // "Stop and start next" is off (DF693)
  await expect(card.getByText('Stop and start next')).toHaveCount(0)
  await machine.getByRole('button', { name: 'Stop' }).click()
  // the stopped row's entry, once no job runs
  const resume = list.getByRole('button', { name: /^Resume Pocket \d+ from where it stopped…$/ })
  await expect(resume).toBeVisible({ timeout: 30_000 })
  await page.mouse.move(0, 0)
  await list.evaluate((e) =>
    (e as unknown as { scrollIntoView(o: object): void }).scrollIntoView({ block: 'center' }),
  )
  await capture(page, 'ro5-row', false)
  await resume.click()
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  // stopped on a pass's own first line, the note has no second line number (DF783)
  await expect(preflight.locator('[data-stop-note]')).toContainText(
    /lines? before where it stopped \(line [\d,]+\)\.|\(line [\d,]+\), where it stopped\./,
  )
  const start = preflight.getByRole('button', { name: /^Start at line [\d,]+$/ })
  // DF694: the pocket resumes at the level it stopped in (DF699 CM4), over what the run cut before
  await samePiece(preflight)
  await expect(start).toBeEnabled({ timeout: 60_000 })
  await capture(page, 'ro5-resume-from', false)
  // the chamfer is still pending: Continue by default; Stop after the pocket
  const then = preflight.getByRole('radiogroup', { name: 'Then' })
  await expect(then.getByRole('radio', { name: 'Continue with the program' })).toBeChecked()
  await then.getByRole('radio', { name: /^Stop after Pocket \d+$/ }).click()
  const leadIn = preflight.getByRole('region', { name: 'Lead-in' })
  await expect(leadIn).toContainText(/to the end of Pocket \d+\./)
  await expect(leadIn).toContainText('the program ends.')
  await expect(start).toBeEnabled({ timeout: 60_000 })
  await capture(page, 'ro5-stop-after', false)
  await start.click()
  // the resumed pocket at 100× (DF437, a shard's 30 min)
  await bridgeCall(page, 'run.timeScale.set', { scale: 100 })
  // the lead-in waits at the pocket's tool; the pocket runs to its end, then the lead-out
  const complete = page.getByText(/^Run complete: \d+ lines in/)
  for (;;) {
    await expect(waits().or(complete)).toBeVisible({ timeout: 180_000 })
    if (await complete.isVisible()) break
    const go = (await waits().getByRole('button', { name: GO_ON }).elementHandle())!
    await go.click()
    // this dialog gone before the next one is looked for: a closing one took the click (CI)
    await go.waitForElementState('hidden')
  }
  // ended with the spindle off, the pocket done, the chamfer left out (skipped)
  await expect(list.getByRole('button', { name: /^Pocket \d+ .*Done/ })).toBeVisible()
  await expect(list.getByRole('button', { name: /^Chamfer \d+ .*Skipped/ })).toBeVisible()
  await expect(machine.getByText('Idle')).toBeVisible()
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})

test('run: the tool panels are tabs of the dock; the jog pad never moves (DF228 RL2) @run', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  const dock = page.getByRole('region', { name: 'Dock' })
  // DF228 RL6: at 1600 (startRun) two panes, [Probing, Calibration, Quick cuts] · [Spindle, gCode]
  const selected = dock.getByRole('tablist').first().getByRole('tab', { selected: true })
  const isSelected = (name: string) =>
    expect(dock.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
  const { navigator } = await startRun(
    page,
    async (nav) => {
      // the navigator keeps no tab strip; the dock opens on Probing, never on gCode
      await expect(nav.getByRole('tablist')).toHaveCount(0)
      await expect(dock.getByRole('tab')).toHaveText([
        'Probing',
        'Calibration',
        'Quick cuts',
        'Machine settings',
        'Spindle',
        'gCode',
        'Console',
      ])
      await isSelected('Spindle')
      await expect(selected).toHaveText('Probing')
      const probing = dock.getByRole('tabpanel', { name: 'Probing' })
      await expect(probing.getByText('Not connected', { exact: true })).toBeVisible()
      await expect(probing.getByRole('button', { name: 'Set X/Y zero…' })).toBeDisabled()
      // the jog pad keeps its place whatever the dock shows
      const jog = nav.getByRole('button', { name: 'Jog X+' })
      // its settled box (the window's first layout may still be moving in; the mode switch's
      // slide-in, DF30, barely ticks in a hidden window: end it)
      await nav.evaluate((e) => {
        const side = e.closest('[data-side]') as unknown as {
          getAnimations(o: object): { finish(): void }[]
        } | null
        side?.getAnimations({ subtree: true }).forEach((a) => a.finish())
      })
      let at = await jog.boundingBox()
      await expect
        .poll(async () => {
          const was = at
          at = await jog.boundingBox()
          return JSON.stringify(at) === JSON.stringify(was)
        })
        .toBe(true)
      for (const name of [
        'Calibration',
        'Spindle',
        'Quick cuts',
        'gCode',
        'Console',
        'Machine settings',
        'Probing',
      ]) {
        await dock.getByRole('tab', { name }).click()
        await isSelected(name)
        expect(await jog.boundingBox()).toEqual(at)
      }
      await captureDock(page, 'disconnected', /^Probing/)
    },
    async () => {
      // the first simulation with a stock showed its tab (selected once, first in the strip)
      await expect(dock.getByRole('tab').first()).toHaveText('Simulation')
      await expect(selected).toHaveText('Simulation')
      await captureDock(page, 'simulating', /^Probing/)
      // captureDock picks Probing only when DFYOM_SHOTS is set
      await dock.getByRole('tab', { name: /^Probing/ }).click()
      await expect(selected).toHaveText('Probing')
      await expect(
        dock.getByRole('tabpanel', { name: 'Probing' }).getByText('Ready', { exact: true }),
      ).toBeVisible()
    },
  )
  // while the run streams (past the start's waits): the Spindle tab with its dot
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const card = navigator.getByRole('region', { name: 'Current operation' })
  await expect
    .poll(
      async () => {
        if (await waits().isVisible()) {
          const title = (await waits().getByRole('heading').first().textContent()) ?? ''
          await waits().getByRole('button', { name: GO_ON }).click()
          await expect(page.getByRole('dialog', { name: title })).toBeHidden()
        }
        return (await card.isVisible()) && (await card.getAttribute('data-cutting')) !== null
      },
      { timeout: 120_000 },
    )
    .toBe(true)
  const spindle = dock.getByRole('tab', { name: /^Spindle\s*, on$/ })
  await expect(spindle).toBeVisible()
  await spindle.click()
  await expect(
    dock.getByRole('tabpanel', { name: /^Spindle\s*, on$/ }).getByText('Run in progress'),
  ).toBeVisible()
  await captureDock(page, 'running', /^Spindle/)
  // the Simulation tab with the stock being cut
  await expect
    .poll(
      async () =>
        Number.parseFloat((await dock.locator('[data-sim-removed]').first().textContent()) ?? '0'),
      { timeout: 120_000 },
    )
    .toBeGreaterThan(0)
  await captureDock(page, 'simulation', /^Simulation/)
  await page.getByRole('group', { name: 'Machine' }).getByRole('button', { name: 'Stop' }).click()
  await expect(navigator.getByRole('button', { name: 'Stop simulation' })).toBeEnabled({
    timeout: 30_000,
  })
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})

test('run: the Passes list shows the pocket roughed, its walls, the chamfer; a stop keeps the pass (PW7) @run', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  // DF437: polled from the test, the walls pass (≈ 2 s at 10×) ran out before the Stop on a
  // software renderer; held as it starts from the status pushes instead, the roughing at 100× and
  // its end at real time
  const scale = (s: number) => ({ name: 'run.timeScale.set', args: { scale: s } })
  let held: () => Promise<boolean> = async () => false
  const { navigator, machine } = await startRun(
    page,
    undefined,
    async () => {
      await atProgress(dfyom.app, page, 'Pocket 1 · Clearing', 0, [scale(100)])
      await atProgress(dfyom.app, page, 'Pocket 1 · Clearing', 0.8, [scale(10)])
      await atProgress(dfyom.app, page, 'Pocket 1 · Clearing', 0.97, [scale(1)])
      held = await atProgress(dfyom.app, page, 'Pocket 1 · Walls', 0, [
        { name: 'job.pause', args: 'job' },
      ])
    },
    true,
  )
  const list = navigator.getByRole('list', { name: 'Passes' })
  const card = navigator.getByRole('region', { name: 'Current operation' })
  await expect(list.getByRole('button')).toHaveCount(3)
  await expect(list.getByRole('button').nth(0)).toHaveAttribute(
    'aria-label',
    /^Pocket 1 T\d+ Clearing\b/,
  )
  await expect(list.getByRole('button').nth(1)).toHaveAttribute(
    'aria-label',
    /^Pocket 1 T\d+ Walls\b/,
  )
  await expect(list.getByRole('button').nth(2)).toHaveAttribute('aria-label', /^Chamfer 1 /)
  // the pocket's passes: the operation's name, the pass's under it, neither cut short
  const walls = list.getByRole('button').nth(1)
  await expect(walls).toHaveAttribute('data-pass-row', '')
  await expect(walls.locator('[data-op-pass]')).toHaveText('Walls')
  await expect(list.getByRole('button').nth(2)).not.toHaveAttribute('data-pass-row', '')
  for (const el of await list.locator('[data-op-pass], [class*="opLabel"]').all())
    expect(await el.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
  // into the walls pass, held: the roughing done
  await untilFired(page, held)
  await expect(machine.getByRole('button', { name: 'Resume', exact: true })).toBeEnabled()
  await expect(card).toContainText('Pass 2 of 3')
  await expect(list.getByRole('button', { name: /^Pocket 1 T\d+ Clearing Done/ })).toBeVisible()
  await capture(page, 'pw7-passes-running', false)
  await machine.getByRole('button', { name: 'Stop' }).click()
  await expect(
    list.getByRole('button', { name: /^Pocket 1 T\d+ Walls .*(· stopped|Completed \(stopped\))/ }),
  ).toBeVisible({ timeout: 30_000 })
  await capture(page, 'pw7-passes-stopped', false)
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})

test('plan: the setup’s pass order lists the passes; the chamfer never before the walls it bevels (PW7) @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await twoToolPlan(page, true)
  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('list', { name: 'Setups in machining order' })
    .getByRole('button', { name: /^Top/ })
    .click({ position: { x: 64, y: 12 } })
  const order = inspector.getByRole('list', { name: /^Passes of .* in machining order$/ })
  const rows = order.getByRole('listitem')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(1)).toContainText('Pocket 1 · Walls')
  await rows.nth(1).getByRole('button', { name: 'Move later' }).click()
  // the chamfer starts from the pocket's edge: refused, the order kept
  // on screen a short label, the sentence under its (i)
  const refusal = inspector.locator('[data-refusal]')
  await expect(refusal.getByText('Needs Pocket 1 first', { exact: true })).toBeVisible()
  await expect(refusal.getByTestId('refusal-info')).toBeVisible()
  await expect(rows.nth(1)).toContainText('Pocket 1 · Walls')
  await expect(inspector.getByRole('button', { name: 'By operation' })).toHaveCount(0)
  await order.scrollIntoViewIfNeeded()
  await capture(page, 'pw7-pass-order', false)
  expect(dfyom.rendererErrors).toEqual([])
})

test('run: a pass marked as cut leaves the program and stays in the list as Cut (DF1187) @run @plan', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1600, height: 1000 })
  await twoToolPlan(page, true)
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const { id: toolId } = await call<{ id: string }>('library.tool.add', {
    values: {
      name: 'Flat 8',
      type: 'flatEndMill',
      diameter: '8',
      fluteLength: '20',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [{ ...ALU, stepover: '3.2' }],
    },
  })
  const { plans } = await call<{ plans: { id: string }[] }>('plan.list')
  const planId = plans[0]!.id
  const { operations } = await call<{ operations: { id: string; kind: string }[] }>(
    'plan.operation.list',
    { planId },
  )
  const pocket = operations.find((o) => o.kind === 'pocket')!.id
  await call('plan.operation.update', {
    planId,
    planOperationId: pocket,
    passes: [{ type: 'rough', tool: toolId }],
  })

  // Plan: the pass row's menu
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan', exact: true })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('button', { name: /Generate/ })
    .first()
    .click()
  await navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^Pocket 1/ })
    .click()
  const passes = inspector.getByRole('list', { name: 'Passes of the operation' })
  const roughing = passes.getByRole('button', { name: /^Roughing/ })
  await roughing.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^Mark as cut/ }).click()
  await expect(roughing).toHaveAccessibleName(/, Cut$/)
  await expect(navigator.getByText('Roughing cut')).toBeVisible()
  await page.mouse.move(0, 0)
  await capture(page, 'df1187-plan', false)

  // Run: in the list as Cut; undone and marked again there
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run', exact: true })).toBeChecked()
  const list = navigator.getByRole('list', { name: 'Passes' })
  const cutRow = list.locator('button[data-cut]')
  await expect(cutRow).toHaveCount(1)
  await cutRow.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Mark as not cut' }).click()
  await expect(cutRow).toHaveCount(0)
  await list.getByRole('button').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^Mark as cut/ }).click()
  await expect(cutRow).toHaveCount(1)
  await page.mouse.move(0, 0)
  await capture(page, 'df1187-run', false)

  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText('Simulation · 10×')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await jogToStart(page)
  await zeroXyz(page)
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  await expect(preflight.getByText('Counts as cut', { exact: true })).toBeVisible()
  await expect(preflight.getByText(/Pocket 1 · Roughing/)).toBeVisible()
  await capture(page, 'df1187-preflight', false)
  const held = await atProgress(dfyom.app, page, 'Chamfer 1', 0.3, [
    { name: 'job.pause', args: 'job' },
  ])
  await preflight.getByRole('button', { name: 'Start simulation' }).click()
  // the run's own list: the finish and the chamfer, no roughing
  await expect(navigator.getByRole('region', { name: 'Current operation' })).toBeVisible()
  await expect(list.getByRole('button', { name: /Flat 6/ })).not.toHaveCount(0)
  await expect(list.getByRole('button', { name: /Flat 8/ })).toHaveCount(0)
  await expect(cutRow).toHaveCount(0)

  // DF1238: stopped in the chamfer, the plan finalized, then a new blank: New piece is refused
  // while the mark is there, and Clear marks beside the warning puts the roughing back
  await untilFired(page, held)
  await machine.getByRole('button', { name: 'Stop' }).click()
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 30_000 })
  for (const status of ['settledDesign', 'finalized'])
    await call('plan.status.set', { planId, status })
  await inspector.getByRole('button', { name: 'Resume from…' }).click()
  const resume = page.getByRole('dialog', { name: 'Resume run?' })
  // so few lines into the chamfer the pocket is offered first: choose the chamfer
  await resume.getByRole('combobox', { name: 'Resume at' }).click()
  await page.getByRole('option', { name: /^Chamfer 1/ }).click()
  await samePiece(resume)
  const marked = resume.getByRole('region', { name: 'Marked as cut' })
  await expect(marked).toBeVisible()
  await resume.getByRole('radio', { name: 'New piece' }).click()
  // said at the top (UXR8), and again by the button
  const refusal = resume.getByRole('alert').getByText('Marked as cut on a new piece')
  await expect(refusal).toBeVisible({ timeout: 60_000 })
  await expect(resume.getByRole('button', { name: 'Resume run' })).toBeDisabled()
  await marked.scrollIntoViewIfNeeded()
  await page.mouse.move(0, 0)
  await capture(page, 'df1238-new-piece', false)
  await marked.getByRole('button', { name: 'Clear marks' }).click()
  await expect(marked).toHaveCount(0)
  await expect(refusal).toHaveCount(0, { timeout: 60_000 })
  await capture(page, 'df1238-cleared', false)
  await resume.getByRole('button', { name: 'Cancel' }).click()
  const { plans: after } = await call<{ plans: { status: string }[] }>('plan.list')
  expect(after[0]!.status).toBe('finalized')
  // from the beginning, whole again
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  await expect(preflight.getByText(/Flat 8/).first()).toBeVisible()
  await expect(preflight.getByRole('button', { name: 'Start simulation' })).toBeEnabled({
    timeout: 60_000,
  })
})
