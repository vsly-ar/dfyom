// DF180 in the built app: an M5 bolt hole, Type → Hex nut recess in the inspector; the Sizes group
// shows the nut's across flats and depth, the rotation, the corner radius and the "Main tool
// first" switch; after Apply the Tools group has a main tool and a corner tool; the plan cuts the
// hexagon with the 1/4" and then the 1/16", whose toolpath stays in the six corners. Windows stay
// hidden (fixture). With DFYOM_RENDERS=1 it writes hex-recess-{inspector,plan}-{light,dark}.png to
// DFYOM_RENDERS_DIR (default design/features/renders).
// Docs: docs/modes/hex-recess.md#ui, docs/modes/hex-recess.md#tests
import { resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const RENDERS = process.env['DFYOM_RENDERS'] === '1'
const rendersDir =
  process.env['DFYOM_RENDERS_DIR'] ?? resolve(__dirname, '../design/features/renders')

async function render(page: Page, name: string): Promise<void> {
  if (!RENDERS) return
  const settings = page.getByRole('dialog', { name: 'Settings' })
  for (const theme of ['light', 'dark'] as const) {
    await page.getByRole('button', { name: 'Settings' }).click()
    await settings.getByRole('radio', { name: theme === 'light' ? 'Light' : 'Dark' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await settings.getByRole('button', { name: 'Done' }).click()
    await expect(settings).toBeHidden()
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${rendersDir}/${name}-${theme}.png` })
  }
}

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const input = (scope: Locator, label: string) =>
  scope.getByLabel(label, { exact: true }).and(scope.locator('input'))

const preset = (values: Record<string, string>) => [
  { name: 'Alu', materialClass: 'aluminum', spindleSpeed: '18000', ...values },
]
const flat = (name: string, diameter: string, stepdown: string) => ({
  name,
  type: 'flatEndMill',
  diameter,
  fluteLength: '12',
  overallLength: '38',
  fluteCount: '2',
  toolMaterial: 'carbide',
  presets: preset({ feedRate: '600', plungeRate: '150', stepdown, stepover: '0.5' }),
})

interface Plan {
  setups: { operations: { id: string; designOperationIds: string[]; tool?: string }[] }[]
}
type Move = { kind: string; to?: [number, number, number] }

test('hex nut recess: M5 bolt hole, 1/4" main tool, 1/16" only in the corners (DF180)', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (RENDERS) await page.setViewportSize({ width: 1280, height: 860 })
  const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Aluminium',
      shape: 'block',
      length: '60',
      width: '40',
      thickness: '10',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const machine = await bridgeCall<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await bridgeCall(page, 'library.tool.add', { values: flat('Flat 1/4', '1/4"', '1') })
  await bridgeCall(page, 'library.tool.add', { values: flat('Flat 1/16', '1/16"', '0.4') })
  await bridgeCall(page, 'library.tool.add', {
    values: {
      name: 'Drill 5.5',
      type: 'drill',
      diameter: '5.5',
      fluteLength: '30',
      overallLength: '66',
      fluteCount: '2',
      pointAngle: '118',
      presets: preset({ feedRate: '150', plungeRate: '150' }),
    },
  })
  await bridgeCall(page, 'project.create', { name: 'Nut plate', unitSystem: 'mm' })
  const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
    name: 'Nut plate',
    stockLibraryItemId: stock.id,
  })
  await bridgeCall(page, 'design.hole.add', { partId, center: ['30', '20'], fastener: 'M5' })

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await navigator.getByRole('button', { name: /^Bolt hole 1, / }).click()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await expect(inspector.getByRole('heading', { name: 'Bolt hole 1' })).toBeVisible()
  const type = inspector.getByRole('radio', { name: 'Hex nut recess' })
  await type.click()
  await expect(type).toHaveAttribute('aria-checked', 'true')
  const sizes = inspector.getByRole('region', { name: 'Sizes' })
  await expect(input(sizes, 'Across flats')).toHaveValue('8.2 mm')
  await expect(input(sizes, 'Recess depth')).toHaveValue('4.9 mm')
  await expect(input(sizes, 'Hex rotation')).toHaveValue('0°')
  await expect(input(sizes, 'Corner radius')).toHaveValue('0.8 mm')
  await expect(sizes.getByRole('switch', { name: 'Main tool first' })).toBeChecked()
  await expect(inspector.getByRole('img', { name: /^Section:/ })).toHaveAccessibleName(
    'Section: Ø 5.5 mm through; hex nut recess 8.2 mm across flats, 4.9 mm deep; M5 nut 0.2 mm below the face.',
  )

  // Apply: the main tool and the corner tool
  await page.keyboard.press('ControlOrMeta+Enter')
  const tools = inspector.getByRole('region', { name: 'Tools' })
  await expect(tools.getByRole('combobox', { name: 'Hex main tool' })).toHaveText(/Flat 1\/4/)
  await expect(tools.getByRole('combobox', { name: 'Hex corners' })).toHaveText(/Flat 1\/16/)
  await expect(tools.getByText('Corners only', { exact: true })).toBeVisible()
  await expect(
    tools.getByRole('button', { name: 'About Corners only' }),
  ).toHaveAccessibleDescription('Cuts only the corners the main tool cannot reach.')
  await inspector.getByRole('region', { name: 'Type' }).scrollIntoViewIfNeeded()
  await render(page, 'hex-recess-inspector')

  // the plan: the drill, the 1/4" roughing, the 1/16" corners
  const { planId } = await bridgeCall<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  await page.getByRole('radio', { name: 'Plan' }).click()
  const ops = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await expect(ops.getByRole('button', { name: /^Bolt hole 1 · drill Drill 5\.5/ })).toBeVisible()
  await expect(
    ops.getByRole('button', { name: /^Bolt hole 1 · hex recess roughing Flat 1\/4/ }),
  ).toBeVisible()
  await expect(
    ops.getByRole('button', { name: /^Bolt hole 1 · hex recess Flat 1\/16/ }),
  ).toBeVisible()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 30_000 })
  await render(page, 'hex-recess-plan')

  // two end mills; the 1/16" cuts only within 2 mm of a hexagon corner, and less than the 1/4"
  const { plan } = await bridgeCall<{ plan: Plan }>(page, 'plan.get', { planId })
  const planOps = plan.setups.flatMap((s) => s.operations)
  const path = async (role: string) => {
    const op = planOps.find((o) => o.designOperationIds.includes(`hole1_${role}`))!
    const r = await bridgeCall<{ toolpath: { passes: { moves: Move[] }[] } }>(
      page,
      'plan.toolpath.get',
      { planId, planOperationId: op.id },
    )
    return r.toolpath.passes
      .flatMap((p) => p.moves)
      .filter((m) => (m.kind === 'line' || m.kind === 'arc') && m.to![2] < -1e-6)
      .map((m) => m.to!)
  }
  const corner = await path('hex')
  const main = await path('hex_roughing')
  expect(corner.length).toBeGreaterThan(0)
  const R = (8.2 + 1.6 * (1 - Math.sqrt(3) / 2)) / Math.sqrt(3)
  const corners = [0, 1, 2, 3, 4, 5].map((k) => [
    30 + R * Math.cos((k * Math.PI) / 3),
    20 + R * Math.sin((k * Math.PI) / 3),
  ])
  const far = corner.filter(
    (p) => Math.min(...corners.map(([x, y]) => Math.hypot(p[0] - x!, p[1] - y!))) > 2,
  )
  expect(far).toEqual([])
  // the 1/4" reaches the middle; the 1/16" never does
  expect(main.some((p) => Math.hypot(p[0] - 30, p[1] - 20) < 1.5)).toBe(true)
  expect(corner.some((p) => Math.hypot(p[0] - 30, p[1] - 20) < 3)).toBe(false)
  expect(dfyom.rendererErrors).toEqual([])
})

// DF182: the developer's cloned M5 nut traps with a 1/16" whose 5 mm flutes are too short: the
// Clones inspector's Findings show the flute warning once for the group, its instances on request
test('cloned hex recesses: one grouped finding for the clone group (DF182)', async ({ dfyom }) => {
  test.setTimeout(60_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Aluminium',
      shape: 'block',
      length: '100',
      width: '40',
      thickness: '10',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const sixteenth = await bridgeCall<{ id: string }>(page, 'library.tool.add', {
    values: { ...flat('Flat 1/16', '1/16"', '0.4'), fluteLength: '5', shankDiameter: '3/16"' },
  })
  await bridgeCall(page, 'project.create', { name: 'Nut plate', unitSystem: 'mm' })
  const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
    name: 'Nut plate',
    stockLibraryItemId: stock.id,
  })
  await bridgeCall(page, 'design.hole.add', {
    partId,
    center: ['15', '20'],
    fastener: 'M5',
    type: 'hexRecess',
  })
  await bridgeCall(page, 'design.operation.tool.set', {
    partId,
    operationId: 'hole1_hex',
    tool: { kind: 'specific', toolLibraryItemId: sixteenth.id },
  })
  await bridgeCall(page, 'design.clones.add', {
    partId,
    source: { featureId: 'hole1' },
    rows: [{ kind: 'offset', count: 4, du: '17', dv: '0' }],
  })

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await navigator.getByRole('button', { name: /^Clones 1, ×/ }).click()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const findings = inspector.getByRole('list', { name: 'Warnings' })
  const group = findings.getByRole('listitem').filter({
    has: page.getByRole('button', { name: 'Bolt hole 1 · hex recess — 4 instances' }),
  })
  await expect(group).toBeVisible()
  await expect(findings.getByText(/has 5 mm flutes/)).toHaveCount(1)
  await group.getByRole('button', { name: 'Show the 4 instances' }).click()
  await expect(
    group.getByRole('list', { name: 'Instances of Bolt hole 1 · hex recess' }).getByRole('button'),
  ).toHaveText([
    'Bolt hole 1 · hex recess · 2',
    'Bolt hole 1 · hex recess · 3',
    'Bolt hole 1 · hex recess · 4',
    'Bolt hole 1 · hex recess · 5',
  ])
  expect(dfyom.rendererErrors).toEqual([])
})
