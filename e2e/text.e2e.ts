// Texts in the real app (docs/modes/text.md): Add › Text puts a single-line text on the face, the
// text box changes it while typing, its engraving is planned and exported; then a font file picked
// in the font picker makes it outline letters, pocketed, and the program clears inside the letters
// and leaves the middle of the O standing. The font is built by the test (no font of the computer).
// With DFYOM_SHOTS=<dir>: <dir>/text-{engrave,picker,pocket,long,plan}-{light,dark}.png; with
// DFYOM_PERF=1 the time of a keystroke in a 500 character text is printed.
// Windows stay hidden (fixture). Doc: docs/modes/text.md#testing, docs/conventions/testing.md
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import type { FeatureDTO } from '../src/core/design/feature.dto'
import { fixtureFontBytes } from '../src/core/text/font.fixture'
import { DIALOG_TITLES } from '../src/main/dialog-titles'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, openInspectorGroup, test } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const SHOTS = process.env['DFYOM_SHOTS']

async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.mouse.move(640, 700) // no tip of what the pointer rested on
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/text-${name}-${theme}.png` })
  }
}

/** The native "Choose font" dialog answers with `file`. */
async function stubFontDialog(app: ElectronApplication, file: string): Promise<void> {
  await app.evaluate(
    ({ dialog }, { title, file }) => {
      dialog.showOpenDialog = ((...args: unknown[]) => {
        const o = (args.at(-1) ?? {}) as { title?: string }
        return Promise.resolve(
          o.title === title
            ? { canceled: false, filePaths: [file] }
            : { canceled: true, filePaths: [] },
        )
      }) as typeof dialog.showOpenDialog
    },
    { title: DIALOG_TITLES.chooseFont, file },
  )
}

/** A 100 × 60 × 12 board, a 2 mm flat and a 60° V-bit, and a machine. */
async function board(page: Page): Promise<{ partId: string; machineId: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '12',
      material: { name: 'Birch ply', class: 'sheetGood' },
    },
  })
  const preset = {
    name: 'Ply',
    materialClass: 'sheetGood',
    spindleSpeed: '18000',
    feedRate: '900',
    plungeRate: '300',
    stepdown: '1',
    stepover: '0.8',
  }
  await call('library.tool.add', {
    values: {
      name: 'Flat 2',
      type: 'flatEndMill',
      diameter: '2',
      fluteLength: '8',
      overallLength: '40',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [preset],
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'V 60',
      type: 'chamferMill',
      diameter: '6',
      angle: '60',
      tipDiameter: '0',
      fluteLength: '5',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [preset],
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
  await call('project.create', { name: 'Sign', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Board',
    stockLibraryItemId: stock.id,
  })
  return { partId, machineId: machine.id }
}

/** Every point the program cuts at, with its height, from its text alone. */
function cuts(program: string): { x: number; y: number; z: number }[] {
  const at = { X: NaN, Y: NaN, Z: NaN }
  const out: { x: number; y: number; z: number }[] = []
  let motion = 0
  for (const line of program.replace(/\([^)]*\)|;.*/g, '').split('\n')) {
    for (const [, axis, v] of line.matchAll(/([XYZ])(-?[\d.]+)/g)) at[axis as 'X'] = +v!
    motion = +(/\bG0?([0123])\b/.exec(line)?.[1] ?? motion) // the motion mode stays on
    if (motion > 0 && /[XYZ]/.test(line)) out.push({ x: at.X, y: at.Y, z: at.Z })
  }
  return out
}

test('text: typed, engraved, edited, then pocketed in a font from a file @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { partId, machineId } = await board(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const text = async () => {
    const r = await bridgeCall<{ part: { features?: (FeatureDTO & Record<string, unknown>)[] } }>(
      page,
      'design.part.get',
      { partId },
    )
    return r.part.features?.find((f) => f.id === 'text1')
  }

  // ── Add › Text, typed over while the view follows ───────────────────────────────────────────
  await page.keyboard.press('ControlOrMeta+1')
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('group', { name: 'Features' })
    .getByRole('menuitem', { name: 'Text', exact: true })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Text 1' })).toBeVisible()
  const box = inspector.getByRole('textbox', { name: 'Text', exact: true })
  await expect(box).toHaveValue('Text')
  await box.fill('Oak & Ash')
  await box.press('End')
  await box.pressSequentially('\nNo. 12')
  await expect.poll(async () => (await text())?.['text']).toBe('Oak & Ash\nNo. 12')
  await expect(inspector.locator('[data-text-readout]')).toHaveText('2 lines · 12 characters')
  const font = inspector.getByRole('button', { name: /^Font/ })
  await expect(font).toContainText('Hershey Sans')
  await expect(inspector.getByRole('radio', { name: 'Pocket' })).toBeDisabled()
  await page.getByRole('button', { name: /^Apply/ }).click()
  await expect(page.getByText('Evaluation failed')).toHaveCount(0)
  await box.scrollIntoViewIfNeeded()
  await shots(page, 'engrave')

  // ── The engraving in the program, on the strokes at its depth ───────────────────────────────
  const { planId } = await bridgeCall<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machineId,
  })
  const program = async (name: string): Promise<string> => {
    await page.getByRole('radio', { name: 'Plan', exact: true }).click()
    await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
    await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
    await shots(page, name)
    const target = join(dfyom.dataDir, `${name}.nc`)
    await bridgeCall(page, 'plan.export', { planId, target })
    return readFileSync(target, 'utf8')
  }
  const engraved = await program('plan-engrave')
  expect(engraved).toMatch(/engrave: Oak & Ash/)
  const engraving = cuts(engraved)
  expect(Math.min(...engraving.map((c) => c.z))).toBe(-0.5)
  expect(engraving.filter((c) => c.z === -0.5).length).toBeGreaterThan(100)

  // ── A font file: outline letters, pocketed ──────────────────────────────────────────────────
  await page.getByRole('radio', { name: 'Design', exact: true }).click()
  // the text is still the selected one
  await expect(inspector.getByRole('heading', { name: 'Text 1' })).toBeVisible()
  await box.fill('HOX')
  await expect.poll(async () => (await text())?.['text']).toBe('HOX')
  const file = join(dfyom.dataDir, 'Shop Sans.otf')
  writeFileSync(file, fixtureFontBytes('Shop Sans'))
  await stubFontDialog(dfyom.app, file)
  await font.click()
  const search = page.getByRole('combobox', { name: 'Search fonts' })
  await expect(search).toBeFocused()
  // searched first: Playwright takes up to half a minute to name every row of a machine with
  // 2,310 fonts (DF1141)
  await search.fill('hershey sans')
  const fonts = page.getByRole('listbox', { name: 'Font' })
  await expect(fonts.getByRole('option', { name: /Hershey Sans Single-line/ })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await shots(page, 'picker')
  await page.getByRole('button', { name: 'Font file…' }).click()
  await expect(font).toContainText('Shop Sans Bold')
  await expect(inspector.getByRole('radio', { name: 'Pocket' })).toBeChecked()
  const layout = await openInspectorGroup(inspector, 'Layout')
  const height = layout.getByRole('combobox', { name: 'Height' })
  await height.fill('28')
  await height.press('Enter')
  await expect.poll(async () => JSON.stringify((await text())?.['height'])).toContain('28')
  // the font is now one of the project's
  await font.click()
  await search.fill('shop')
  await expect(fonts.getByRole('option', { name: /Shop Sans Bold/ }).first()).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await page.keyboard.press('Escape')
  await bridgeCall(page, 'project.apply')
  await expect(page.getByText('Evaluation failed')).toHaveCount(0)
  await box.scrollIntoViewIfNeeded()
  await shots(page, 'pocket')

  // ── The program clears inside the letters; the middle of the O stands ───────────────────────
  // the fixture's letters in font units (cap height 700): H 100–500, O 700–1100 with its
  // 800–1000 × 200–500; the ink is centred on the 100 × 60 face
  const pocketed = cuts(await program('plan-pocket'))
  const deep = Math.min(...pocketed.map((c) => c.z))
  const floor = pocketed.filter((c) => c.z < deep + 0.01)
  const k = 28 / 700
  const xs = floor.map((c) => c.x)
  const mid = (Math.min(...xs) + Math.max(...xs)) / 2
  expect(Math.abs(mid - 50)).toBeLessThan(0.2)
  const left = Math.min(...xs) - 1
  const hole = { x: left + (900 - 100) * k, y: 30, rx: 100 * k, ry: 150 * k }
  expect(
    floor.filter(
      (c) => Math.abs(c.x - hole.x) < hole.rx - 0.01 && Math.abs(c.y - hole.y) < hole.ry - 0.01,
    ),
    'nothing cut in the middle of the O',
  ).toEqual([])
  expect(floor.filter((c) => c.y < 16 + 0.97 || c.y > 44 - 0.97)).toEqual([])
  expect(floor.length).toBeGreaterThan(20)

  // ── A long text stays quick to type in ──────────────────────────────────────────────────────
  await page.getByRole('radio', { name: 'Design', exact: true }).click()
  // the text is still the selected one
  await expect(inspector.getByRole('heading', { name: 'Text 1' })).toBeVisible()
  await bridgeCall(page, 'design.text.set', {
    partId,
    featureId: 'text1',
    font: 'hershey-sans',
    height: '2',
    text: 'The quick brown fox jumps over the lazy dog 0123456789\n'.repeat(10).slice(0, 490),
  })
  await expect(inspector.locator('[data-text-readout]')).toContainText('9 lines')
  await box.click()
  await box.evaluate((el) => {
    const t = el as unknown as { value: string; setSelectionRange(a: number, b: number): void }
    t.setSelectionRange(t.value.length, t.value.length)
  })
  const started = Date.now()
  await box.pressSequentially('0123456789')
  await expect(box).toHaveValue(/0123456789$/)
  const typed = Date.now() - started
  await expect.poll(async () => String((await text())?.['text']).slice(-10)).toBe('0123456789')
  if (process.env['DFYOM_PERF'] !== undefined)
    console.log(
      `10 keys in a 500 character text: shown in ${typed} ms, stored in ${Date.now() - started} ms`,
    )
  await shots(page, 'long')
  expect(dfyom.rendererErrors).toEqual([])
})
