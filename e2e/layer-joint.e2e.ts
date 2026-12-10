// Layer joints DF185 in the built app: a tray (a cut-out profile round a pocket 6 mm in, set up
// through the bridge), Add → Features → Layer joint adds a ridge along the cut-out; the inspector
// reads out its height and inner glue flat; Side → Groove makes the V-bit Line on the bottom face.
// Windows stay hidden (app.fixture.ts).
// Doc: docs/modes/layer-joints.md#tests
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

test('layer joint: Add → Layer joint makes a ridge; Groove makes the V-bit Line (DF185) @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Ply',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '10',
      material: { name: 'Birch ply', class: 'sheetGood' },
    },
  })
  await bridgeCall(page, 'project.create', { name: 'Tray', unitSystem: 'mm' })
  const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
  })
  await bridgeCall(page, 'design.shape.add', {
    partId,
    items: [{ kind: 'obround', op: 'add', center: ['0', '0'], length: '80', width: '44' }],
  })
  await bridgeCall(page, 'design.shape.add', {
    partId,
    items: [{ kind: 'offset', op: 'add', shapeId: 'shape1', distance: '6', direction: 'inward' }],
  })
  const at = { center: ['50', '30'] }
  await bridgeCall(page, 'design.pocket.add', {
    partId,
    depth: '5',
    shape: { kind: 'named', shapeId: 'shape2', ...at },
  })
  await bridgeCall(page, 'design.profile.add', {
    partId,
    side: 'outside',
    shape: { kind: 'named', shapeId: 'shape1', ...at },
  })

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('group', { name: 'Features' })
    .getByRole('menuitem', { name: 'Layer joint' })
    .click()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await expect(inspector.getByRole('heading', { name: 'Layer joint 1' })).toBeVisible()
  await expect(inspector.locator('[data-joint-readout]')).toHaveText('Height 2 mm')
  // the inner wall: the cavity; the read-out adds the inner glue flat
  // by keyboard: a tall inspector can leave the select under the viewport's canvas
  await inspector.getByRole('combobox', { name: 'Inner wall' }).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('option', { name: 'Pocket 1' }).click()
  await expect(inspector.locator('[data-joint-readout]')).toHaveText(
    'Height 2 mm · inner glue flat 1 mm',
  )
  const ops = async () =>
    (
      await bridgeCall<{ operations: { id: string; on: string }[] }>(
        page,
        'design.operation.list',
        {
          partId,
        },
      )
    ).operations
  expect((await ops()).map((o) => o.id)).toEqual([
    'pocket1',
    'profile1',
    'joint1_outerStep',
    'joint1_innerStep',
    'joint1_outerBevel',
    'joint1_innerBevel',
  ])

  // Groove: one V-bit Line on the bottom face
  // the click goes to the radio itself (the canvas can sit over the inspector's lower half)
  await inspector.getByRole('radio', { name: 'Groove' }).dispatchEvent('click')
  // a groove shows its clearance (the field may sit below the panel's fold)
  await expect(
    inspector.getByLabel('Clearance', { exact: true }).and(inspector.locator('input')),
  ).toHaveValue('0.2 mm')
  await expect
    .poll(async () => (await ops()).filter((o) => o.id.startsWith('joint1')))
    .toEqual([expect.objectContaining({ id: 'joint1_groove', on: 'stock.bottom' })])
})
