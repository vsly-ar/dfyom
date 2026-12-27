// Hardening DF694 in the built app, on the virtual machine: a run of a facing and a pocket is
// stopped in the pocket; Resume from… at the pocket counts on the facing, so the pre-flight shows
// "Piece" with Same as the last run chosen (DF1223). New piece is refused with the advice to start
// at the facing; Same as the last run starts, and the pocket runs to its end. With DFYOM_SHOTS=<dir>
// to <dir>/df694-{asked,new}-{light,dark}.png. Windows stay hidden (fixture).
// A second test (DF1186): a start at the pocket with nothing cut is refused; "Everything before this
// start is cut" lets it start, and is not remembered for the next pre-flight.
// Selectors are roles and accessible names.
// Doc: docs/modes/run-operations.md#the-same-piece-or-a-new-one-hardening-df694
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, jogToStart, samePiece, test, zeroXyz } from './app.fixture'
import { atProgress, untilFired } from './run-pace'
import { chooseCut } from './run-start'

const SHOTS = process.env['DFYOM_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' })
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${SHOTS}/df694-${name}-${theme}.png` })
  }
  await page.emulateMedia({ colorScheme: null })
}

/**
 * A 2 mm facing and a pocket in the faced surface, both for one end mill, and the plan. The pocket
 * is cleared in one level (DF1252): near a level's start there is no near point, and by the
 * programmed feeds this one has one from 14 s to 76 s of its 80 s.
 */
async function facedPocketPlan(page: Page): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '60',
      width: '40',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '600',
          plungeRate: '150',
          stepdown: '3',
          stepover: '2.4',
        },
      ],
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
  await call('project.create', { name: 'Piece', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  await call('design.facing.add', { partId, depth: '2' })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['30', '20'],
      length: '50',
      width: '30',
      cornerRadius: '4',
    },
    depth: '3',
  })
  await call('project.apply', {})
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
}

test('run: a start after a stopped run is on the same piece; a new one is sent back to the facing (DF694) @run', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1600, height: 1000 })
  await facedPocketPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await jogToStart(page)
  await zeroXyz(page)

  // ── a first start has no piece; stopped in the pocket ───────────────────────────────────────
  // ≈ 20 s into the clearing real time, ≈ 24 s the pause: each may come 2 s late (DF1252)
  await atProgress(dfyom.app, page, 'Pocket 1 · Clearing', 0.25, [
    { name: 'run.timeScale.set', args: { scale: 1 } },
  ])
  const held = await atProgress(dfyom.app, page, 'Pocket 1 · Clearing', 0.3, [
    { name: 'job.pause', args: 'job' },
  ])
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const first = page.getByRole('dialog', { name: 'Start run?' })
  const go = first.getByRole('button', { name: 'Start simulation' })
  await expect(go).toBeEnabled({ timeout: 60_000 })
  await expect(first.getByRole('radiogroup', { name: 'Piece' })).toHaveCount(0)
  await go.click()
  // at 10×: at 100× a slow renderer's pause comes after the pocket has ended (DF437, seen in CI)
  await untilFired(page, held)
  await machine.getByRole('button', { name: 'Stop' }).click()
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 30_000 })

  // ── the pocket counts on the facing: the same piece ───────────────────────────────────────────
  await inspector.getByRole('button', { name: 'Resume from…' }).click()
  const resume = page.getByRole('dialog', { name: 'Resume run?' })
  // DF1222: near the stop comes first and is chosen; its pass and the operations follow
  const at = resume.getByRole('combobox', { name: 'Resume at' })
  await expect(at).toHaveText(/^Near where it stopped · line [\d,]+$/, { timeout: 60_000 })
  const piece = resume.getByRole('radiogroup', { name: 'Piece' })
  await expect(piece).toBeVisible({ timeout: 60_000 })
  await samePiece(resume)
  await expect(resume.locator('[data-piece]')).toContainText(/Facing 1 finished.*, \d\d:\d\d/)
  const start = resume.getByRole('button', { name: 'Resume run' })
  await expect(start).toBeEnabled({ timeout: 60_000 })
  await shots(page, 'asked')
  await at.click()
  await expect(page.getByRole('option').first()).toHaveText(/^Near where it stopped/)
  await expect(page.getByRole('option', { name: /^Facing 1/ }).first()).toBeVisible()
  await shots(page, 'near-list')
  await page.keyboard.press('Escape')

  // ── a new one: start at the facing ──────────────────────────────────────────────────────────
  await piece.getByRole('radio', { name: 'New piece' }).click()
  await expect(resume.getByRole('alert').getByText('Earlier operation not finished')).toBeVisible({
    timeout: 60_000,
  })
  await expect(start).toBeDisabled()
  await shots(page, 'new')
  // the way out is under its (i)
  await resume.getByRole('button', { name: 'About Earlier operation not finished' }).click()
  await expect(page.getByText(/start at Facing 1 instead of a line/).last()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(resume).toBeVisible()

  // ── at the stop line: asked too, and a new piece cannot go on there ─────────────────────────
  await resume.getByRole('button', { name: 'Cancel' }).click()
  await navigator
    .getByRole('list', { name: 'Passes' })
    .getByRole('button', { name: /^Resume Pocket 1.* from where it stopped…$/ })
    .click()
  const line = page.getByRole('dialog', { name: 'Start run?' })
  await line
    .getByRole('button', { name: /^Start at line [\d,]+ where it stopped$/ })
    .click({ timeout: 60_000 })
  await expect(line.locator('[data-piece]')).toContainText(/Pocket 1.* stopped/, {
    timeout: 60_000,
  })
  const atLine = line.getByRole('button', { name: /^Start (at line [\d,]+|simulation)$/ })
  await samePiece(line)
  await expect(atLine).toBeEnabled({ timeout: 60_000 })
  await line.getByRole('radio', { name: 'New piece' }).click()
  await expect(line.getByRole('alert').getByText('Cannot start at this line')).toBeVisible({
    timeout: 60_000,
  })
  await expect(atLine).toBeDisabled()
  await line.getByRole('button', { name: 'Cancel' }).click()

  // ── the same one: the pocket to its end ─────────────────────────────────────────────────────
  // opened again: the default again
  await inspector.getByRole('button', { name: 'Resume from…' }).click()
  await samePiece(resume)
  await expect(start).toBeEnabled({ timeout: 60_000 })
  // DF1234: the zero moved since the stop: said, never refused; back again: nothing
  const moveX = async (by: number) => {
    const { wpos } = await bridgeCall<{ wpos: number[] }>(page, 'run.status.get')
    await bridgeCall(page, 'run.workZero.set', { axes: ['x'], values: [wpos[0]! - by, 0, 0] })
  }
  const differs = resume.getByText('Work zero differs from the run')
  await expect(differs).toHaveCount(0)
  await moveX(2.5)
  await expect(differs).toBeVisible({ timeout: 60_000 })
  await expect(resume.getByText(/^Moved X \+2\.50* mm$/)).toBeVisible()
  await expect(start).toBeEnabled({ timeout: 60_000 })
  await shots(page, 'zero-moved')
  await moveX(-2.5)
  await expect(differs).toHaveCount(0, { timeout: 60_000 })
  await expect(start).toBeEnabled({ timeout: 60_000 })
  await start.click()
  await expect(resume).toBeHidden()
  const complete = page.getByText(/^Run complete: [\d,]+ lines in/)
  await bridgeCall(page, 'run.timeScale.set', { scale: 100 })
  await untilFired(page, () => complete.isVisible())
  await expect(
    navigator.getByRole('list', { name: 'Passes' }).getByRole('button', {
      name: /^Pocket 1 T\d+ Clearing Done/,
    }),
  ).toBeVisible()
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})

test('run: “Everything before this start is cut” starts where nothing is known (DF1186) @run', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1600, height: 1000 })
  await facedPocketPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await jogToStart(page)
  await zeroXyz(page)

  const dialog = page.getByRole('dialog', { name: 'Start run?' })
  const cut = dialog.getByRole('checkbox', { name: 'Everything before this start is cut' })
  const go = dialog.getByRole('button', { name: /^Start (at line [\d,]+|simulation)$/ })
  const atPocket = async () => {
    await inspector.getByRole('button', { name: 'Start run' }).click()
    await chooseCut(page)
    await expect(go).toBeEnabled({ timeout: 60_000 })
    await expect(cut).toHaveCount(0)
    await dialog.getByRole('combobox', { name: 'Start at' }).click()
    await page
      .getByRole('option', { name: /Pocket 1/ })
      .first()
      .click()
    await expect(cut).toBeVisible({ timeout: 60_000 })
    await expect(cut).not.toBeChecked()
    await expect(go).toBeDisabled()
  }
  await atPocket()
  await shots(page, 'refused')
  await cut.click()
  await expect(go).toBeEnabled({ timeout: 60_000 })
  await expect(cut).toBeChecked()
  await shots(page, 'cut')
  // taken back: refused again
  await cut.click()
  await expect(go).toBeDisabled()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  // for that start only
  await atPocket()
  await cut.click()
  await expect(go).toBeEnabled({ timeout: 60_000 })
  await go.click()
  await expect(dialog).toBeHidden()
  await bridgeCall(page, 'run.timeScale.set', { scale: 100 })
  await untilFired(page, () => page.getByText(/^Run complete: [\d,]+ lines in/).isVisible())
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})
