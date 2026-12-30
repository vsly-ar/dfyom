// Hardening DF247 in the built app (user bug 2026-12-07: "the run progress isn't showing
// anything, stuck at Up next"): a pocket with Clearing and Walls cloned once (one plan operation,
// "Pocket 1 × 2", cut instance by instance: Clearing, Walls, Clearing, Walls) runs on the virtual
// machine. The Passes card follows the executing line: "Pass 1 of 2 · Pocket 1 × 2 · Clearing"
// with its progress moving, then Walls, then Clearing again; never "Up next" once a pass started;
// both rows running, both done at the end. DF248: the card's levels name the operation over both
// passes and the copy ("1/2 · Pocket 1 clones"), each with its bar. With DFYOM_RENDERS=1 light
// and dark renders of the card go to design/features/renders/df248-run-levels-*.png.
// Windows stay hidden (fixture).
// Doc: docs/modes/run-operations.md#passes-cut-in-turns-df247, #levels-on-the-card-df248
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, GO_ON, jogToStart, test, zeroXyz } from './app.fixture'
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
const rendersDir = resolve(__dirname, '../design/features/renders')

async function render(page: Page, name: string): Promise<void> {
  if (!RENDERS) return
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
    await page.screenshot({ path: `${rendersDir}/${name}-${theme}.png` })
  }
}

/** A pocket (Clearing and Walls) for one flat end mill, cloned once along X, and the plan. */
async function clonedPocketPlan(
  page: Page,
): Promise<{ readonly stock: string; readonly machine: string }> {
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
          stepdown: '0.5',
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
  await call('project.create', { name: 'Passes in turns', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Plate',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['30', '30'],
      length: '24',
      width: '16',
      cornerRadius: '4',
    },
    depth: '1',
  })
  await call('design.clones.add', {
    partId,
    source: { operationIds: ['pocket1'] },
    rows: [{ kind: 'offset', count: 1, du: '40', dv: '0' }],
  })
  await call('project.apply', {})
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
  return { stock: stock.id, machine: machine.id }
}

test('run: a clone group’s passes cut in turns, the card follows the executing line (DF247) @run', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await clonedPocketPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  // before connecting: the plan's two passes
  const section = navigator.getByRole('region', { name: 'Passes' })
  await expect(
    section.getByRole('button', { name: /^Pocket 1 × 2 T\d+ Clearing\b.*, Pending/ }),
  ).toBeVisible()
  await expect(
    section.getByRole('button', { name: /^Pocket 1 × 2 T\d+ Walls\b.*, Pending/ }),
  ).toBeVisible()

  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText('Simulation · 10×')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await jogToStart(page)
  await zeroXyz(page)
  // the first pocket's walls held as they start, from the status pushes: polled from the test,
  // the list was read after the run had moved on, on a software renderer (DF437)
  const wallsHeld = await atProgress(dfyom.app, page, 'Pocket 1 × 2 · Walls', 0, [
    { name: 'job.pause', args: 'job' },
  ])
  // DF667: the clearing at real time while the card is read (at 10× it ended between the poll that
  // saw "Pass 1 of 2" and the next check on CI, run 48982269561; at 2× in a throttled window); 10×
  // again once it is read
  await atProgress(dfyom.app, page, 'Pocket 1 × 2 · Clearing', 0, [
    { name: 'run.timeScale.set', args: { scale: 1 } },
  ])
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  await page
    .getByRole('dialog', { name: 'Start run?' })
    .getByRole('button', { name: 'Start simulation' })
    .click()

  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const continueWait = async (): Promise<void> => {
    if (!(await waits().isVisible())) return
    const title = (await waits().getByRole('heading').first().textContent()) ?? ''
    await waits().getByRole('button', { name: GO_ON }).click()
    await expect(page.getByRole('dialog', { name: title })).toBeHidden()
  }
  const list = navigator.getByRole('list', { name: 'Passes' })
  const card = page.getByRole('region', { name: 'Current operation' })
  const cardText = async () => {
    await continueWait()
    return (await card.textContent().catch(() => '')) ?? ''
  }
  // the first pocket's clearing: pass 1 of 2, cutting, its progress moving
  await expect
    .poll(
      async () => {
        const text = await cardText()
        return text.includes('Pass 1 of 2') && (await card.getAttribute('data-cutting')) !== null
      },
      { timeout: 120_000 },
    )
    .toBe(true)
  await expect(card).toContainText('Pocket 1 × 2 · Clearing')
  await expect(card.getByRole('progressbar', { name: 'Operation progress' })).toBeVisible()
  const percent = async () =>
    Number(
      (
        (await card
          .getByText(/^\d+ %$/)
          .first()
          .textContent()
          .catch(() => '0')) ?? '0'
      ).split(' ')[0],
    )
  const p0 = await percent()
  await expect.poll(percent, { timeout: 60_000 }).toBeGreaterThan(p0)
  // DF248: the levels: the operation over both passes, the first copy, each with its bar
  const levels = card.locator('[aria-label="Levels"]')
  // its name is in the pass's (DF1674)
  await expect(levels).toContainText(/^Operation\d+ %/)
  await expect(levels).toContainText(/Copy1\/2 · /)
  await expect(card.getByRole('progressbar', { name: 'Operation level progress' })).toBeVisible()
  await expect(card.getByRole('progressbar', { name: 'Copy level progress' })).toBeVisible()
  await page.mouse.move(0, 0)
  await render(page, 'df248-run-levels')
  // the first pocket's walls: pass 2 of 2; the clearing started, so never pending nor "Up next"
  const seen: string[] = []
  await bridgeCall(page, 'run.timeScale.set', { scale: 10 })
  await untilFired(page, wallsHeld)
  await expect(machine.getByRole('button', { name: 'Resume', exact: true })).toBeEnabled()
  await expect(card).toContainText('Pocket 1 × 2 · Walls')
  seen.push(await cardText())
  await expect(
    list.getByRole('button', { name: /^Pocket 1 × 2 T\d+ Clearing .*, Running/ }),
  ).toBeVisible()
  await machine.getByRole('button', { name: 'Resume', exact: true }).click()
  // the second pocket's clearing: pass 1 of 2 again
  await expect
    .poll(
      async () => {
        const text = await cardText()
        seen.push(text)
        return text.includes('Pocket 1 × 2 · Clearing')
      },
      { timeout: 180_000, intervals: [200] },
    )
    .toBe(true)
  expect(seen.filter((t) => t.includes('Up next'))).toEqual([])

  const complete = page.getByText(/^Run complete: \d+ lines in/)
  for (;;) {
    await expect(waits().or(complete)).toBeVisible({ timeout: 180_000 })
    if (await complete.isVisible()) break
    await continueWait()
  }
  await expect(list.getByRole('button', { name: / Done(,|$)/ })).toHaveCount(2)
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})

test('run: a walls pass that cuts nothing has no row and no section in the program (DF1160) @run', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const lib = await clonedPocketPlan(page)
  await call('library.tool.add', {
    values: {
      name: 'V 90',
      type: 'chamferMill',
      diameter: '6',
      angle: '90°',
      fluteLength: '10',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [],
    },
  })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Wedge',
    stockLibraryItemId: lib.stock,
  })
  // a slope open at its low side and both ends: it has no vertical wall
  await call('design.plane.set', { partId, hinge: 'vMax', angle: '45°' })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '6'],
      length: '110',
      width: '12.02',
      cornerRadius: '4',
    },
    depth: '1',
    slope: 'plane1',
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '40'],
      length: '24',
      width: '16',
      cornerRadius: '4',
    },
    depth: '1',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: lib.machine,
  })
  type Setup = {
    id: string
    operations: { id: string; designOperationIds: string[] }[]
    passes: { id: string }[]
  }
  const setupNow = async () =>
    (await call<{ plan: { setups: Setup[] } }>('plan.get', { planId })).plan.setups[0]!
  const first = await setupNow()
  const [open, flat] = first.operations.map((o) => o.id) as [string, string]
  const feeds = { overrides: { spindleSpeed: '18000', feedRate: '1200', plungeRate: '300' } }
  await call('plan.operation.update', {
    planId,
    planOperationId: open,
    passes: [
      { type: 'clear', feeds: { overrides: { ...feeds.overrides, stepdown: '2' } } },
      { type: 'slope', enabled: true, feeds },
    ],
  })
  const { id: setupId, passes } = await setupNow()
  const apart = [`${open}.clear`, `${flat}.clear`, `${open}.walls`, `${flat}.walls`]
  await call('plan.setup.update', {
    planId,
    setupId,
    passOrder: [...apart, ...passes.map((p) => p.id).filter((id) => !apart.includes(id))],
  })
  const target = test.info().outputPath('wedge.nc')
  await call('plan.export', { planId, setupId, target, confirm: true })
  const text = await readFile(target, 'utf8')
  expect(text).toContain('(Pocket 2 - Walls)')
  expect(text).not.toContain('(Pocket 1 - Walls)')

  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const list = page
    .getByRole('navigation', { name: 'Navigator' })
    .getByRole('region', { name: 'Passes' })
  await list.getByRole('combobox', { name: 'Plan', exact: true }).click()
  await page.getByRole('option', { name: /Wedge/ }).click()
  await expect(list.getByRole('button', { name: /^Pocket 2 T\d+ Walls\b/ })).toBeVisible()
  await expect(list.getByRole('button', { name: /^Pocket 1 T\d+ Clearing\b/ })).toBeVisible()
  await expect(list.getByRole('button', { name: /^Pocket 1 T\d+ Walls\b/ })).toHaveCount(0)
  const shots = process.env['DFYOM_SHOTS']
  if (shots !== undefined) await page.screenshot({ path: `${shots}/run-no-idle-pass.png` })
})
