// The selected operation in Plan's 3D view (hardening DF1124, proposal-part-at-step.md PS1) in the
// built app, hidden like every window: a synthetic bracket (a roughed pocket, a cloned hole, an
// edge break of the pocket's rim and the outline's edge). Selecting a row outlines its surfaces in
// the selection colour, so amber appears in the 3D view and goes with the selection. With
// DFYOM_DF1124_SHOTS=<dir> it writes captures of each case in light and dark (1440 × 900).
// Doc: docs/conventions/ui.md#selection-and-picking
import type { ElectronApplication, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { elementShot, expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_DF1124_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function bracketPlan(page: Page): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length: '120',
      width: '80',
      thickness: '12',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const mill = { fluteLength: '25', overallLength: '60', fluteCount: '2', toolMaterial: 'carbide' }
  for (const values of [
    { ...mill, name: 'Flat 6', type: 'flatEndMill', diameter: '6' },
    { ...mill, name: 'Flat 3', type: 'flatEndMill', diameter: '3' },
    {
      name: 'Drill 6',
      type: 'drill',
      diameter: '6',
      fluteLength: '40',
      overallLength: '80',
      fluteCount: '2',
      pointAngle: '118',
      presets: [
        {
          name: 'Alu drill',
          materialClass: 'aluminum',
          spindleSpeed: '8000',
          feedRate: '150',
          plungeRate: '150',
        },
      ],
    },
    { ...mill, name: 'V-bit 90° × 6', type: 'chamferMill', diameter: '6', angle: '90' },
  ])
    await call('library.tool.add', { values })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000', minSpeed: '8000', power: '800' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Bracket', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Bracket',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['60', '40'],
      length: '50',
      width: '30',
      cornerRadius: '5',
    },
    depth: '7',
  })
  await call('design.hole.add', { partId, center: ['24', '20'], diameter: '6' })
  await call('design.clones.add', {
    partId,
    source: { featureId: 'hole1' },
    rows: [{ kind: 'offset', count: 1, du: '72', dv: '0' }],
  })
  await call('design.profile.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['60', '40'],
      length: '100',
      width: '60',
      cornerRadius: '6',
    },
    slotWidth: '6',
    tabs: { count: '4', width: '8', thickness: '3' },
  })
  await call('design.edgeBreak.add', {
    partId,
    width: '1.5',
    targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'profile1' }],
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const { plan } = await call<{
    plan: { setups: { operations: { id: string; designOperationIds: string[] }[] }[] }
  }>('plan.get', { planId })
  const pocket = plan.setups
    .flatMap((s) => s.operations)
    .find((o) => o.designOperationIds.includes('pocket1'))!
  await call('plan.operation.update', {
    planId,
    planOperationId: pocket.id,
    passes: [{ type: 'rough' }],
  })
}

/** The selection-coloured pixels of the 3D view (the outline: `--vp-selected`), under its controls. */
async function amber(app: ElectronApplication, page: Page): Promise<number[]> {
  const png = await elementShot(page.getByRole('main'))
  return app.evaluate(({ nativeImage }, data) => {
    const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
    const { width, height } = image.getSize()
    const px = image.crop({ x: 0, y: 100, width, height: height - 100 }).toBitmap() // BGRA
    const at: number[] = []
    for (let i = 0; i < px.length; i += 4)
      if (px[i]! < 70 && px[i + 1]! > 140 && px[i + 1]! < 200 && px[i + 2]! > 200) at.push(i)
    return at
  }, png.toString('base64'))
}

async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { dataset: Record<string, string> } }
        }
      ).document.documentElement.dataset['theme'] = t
    }, theme)
    await page.waitForTimeout(700)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

test('DF1124: Plan’s 3D view marks the selected operation @plan', async ({ dfyom }) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  await bracketPlan(page)
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const list = page
    .getByRole('navigation', { name: 'Navigator' })
    .getByRole('list', { name: 'Plan operations in machining order' })
  const row = (name: RegExp) => list.getByRole('button', { name })
  const count = async () => (await amber(dfyom.app, page)).length
  await expect(row(/^Pocket 1/)).toBeVisible()
  // the canvas control shows with a selection; the 3D view stays chosen
  await row(/^Pocket 1/).click()
  await page.getByRole('radio', { name: '3D', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(row(/^Pocket 1/)).toHaveAttribute('aria-pressed', 'false')
  await page.mouse.move(720, 890)
  await page.waitForTimeout(1000)
  const none = await count()
  await shots(page, '0-nothing')

  const cases = [
    ['1-pocket-with-roughing', /^Pocket 1/],
    ['2-hole-group', /× 2/],
    ['3-edge-break', /^Chamfer 1/],
    ['4-profile', /^Profile 1/],
  ] as const
  // without toolpaths the view does not move: what is amber for every operation is the touch-off
  // spot, the rest the operation's own outline
  const marked: number[][] = []
  for (const [, r] of cases) {
    await row(r).click()
    await expect(row(r)).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(count).toBeGreaterThan(none)
    await page.mouse.move(720, 890)
    await page.waitForTimeout(700) // the pulse
    marked.push(await amber(dfyom.app, page))
  }
  const sets = marked.map((m) => new Set(m))
  const own = marked.map((m) => m.filter((i) => !sets.every((s) => s.has(i))).length)
  for (const [i, [name]] of cases.entries()) expect(own[i], name).toBeGreaterThan(60)
  // hovering another row previews it and leaves the selection marked
  await row(/^Pocket 1/).hover()
  await expect.poll(count).toBeGreaterThan(none + 100)
  await shots(page, '5-profile-selected-pocket-hovered')
  await page.mouse.move(720, 890)

  // cleared: no operation marked
  await page.keyboard.press('Escape')
  await expect(row(/^Profile 1/)).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(count).toBeLessThanOrEqual(none + 20)

  if (SHOTS === undefined) return
  await page.getByRole('button', { name: 'Generate toolpaths' }).first().click()
  await expect(page.getByText('All toolpaths up to date')).toBeVisible({ timeout: 60_000 })
  for (const [name, r] of cases) {
    await row(r).click()
    await page.mouse.move(720, 890)
    await shots(page, name)
  }
  await row(/× 2/).locator('[data-chevron]').click()
  const copies = page.getByRole('list', { name: /^Instances of / }).getByRole('button')
  await copies.nth(1).click()
  await page.mouse.move(720, 890)
  await copies.nth(1).blur()
  await shots(page, '6-one-copy')
})
