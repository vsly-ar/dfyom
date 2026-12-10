// Already cut on Clones (hardening, user report TG 2026-12-06 "30x10 holes") in the built app: a
// pocket marked already cut, then cloned to two more positions (built through the bridge, as a run
// marks the pocket and the user then clones it); a second plain pocket stays to cut. In Design the
// Clones row's inspector reads Partly cut, and its Already cut switch (refused silently before the
// fix) marks every instance; the export then holds no cutting of the cloned pockets, only Pocket 2.
// Switching it off brings them back. Windows stay hidden (app.fixture.ts).
// Docs: docs/modes/cut-state.md#marks-on-clones, docs/conventions/testing.md#end-to-end
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** The library, a part with Pocket 1 (cut) cloned twice and Pocket 2, and its plan. */
async function clonedPocketPlan(page: Page): Promise<{ partId: string; planId: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '120',
      width: '60',
      thickness: '12',
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '25',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Wood',
          materialClass: 'hardwood',
          spindleSpeed: '18000',
          feedRate: '1000',
          plungeRate: '300',
          stepdown: '1.5',
          stepover: '2.5',
        },
      ],
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '30000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: '30x10 holes', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Board',
    stockLibraryItemId: stock.id,
  })
  const pocket = (x: string) => ({
    partId,
    shape: { kind: 'rectangle', center: [x, '20'], length: '30', width: '10', cornerRadius: '3' },
    depth: '4',
  })
  await call('design.pocket.add', pocket('20'))
  // the run cut Pocket 1 and marked it; then the user cloned it
  await call('design.part.update', { partId, alreadyCut: ['pocket1'] })
  await call('design.clones.add', {
    partId,
    source: { operationIds: ['pocket1'] },
    rows: [{ kind: 'offset', count: 2, du: '40', dv: '0' }],
  })
  await call('design.pocket.add', {
    ...pocket('60'),
    shape: { ...pocket('60').shape, center: ['60', '45'] },
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return { partId, planId }
}

test('Already cut on a Clones marks every instance; the export skips them @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const { partId, planId } = await clonedPocketPlan(page)
  const exportProgram = async (name: string): Promise<string> => {
    const target = join(dfyom.dataDir, name)
    await bridgeCall(page, 'plan.export', { planId, target })
    return readFileSync(target, 'utf8')
  }
  const before = await exportProgram('before.nc')
  expect(before).toContain('(Pocket 2)')
  expect(before).toMatch(/\(Pocket 1/)

  await page.getByRole('radio', { name: 'Design' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await navigator.getByRole('button', { name: /^Pocket 1 clones/ }).click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1 clones' })).toBeVisible()
  const cut = inspector.getByRole('switch', { name: 'Already cut' })
  await expect(cut).not.toBeChecked()
  await expect(inspector.getByRole('button', { name: 'About Partly cut' })).toBeVisible()
  await cut.click()
  await expect(cut).toBeChecked()
  await expect(inspector.getByRole('button', { name: 'About Not marked' })).toHaveCount(0)
  const part = async () =>
    (await bridgeCall<{ part: { alreadyCut?: string[] } }>(page, 'design.part.get', { partId }))
      .part
  expect((await part()).alreadyCut).toEqual(['clones1'])

  // the plan follows on Apply: no cutting of the cloned pockets, Pocket 2 only
  await bridgeCall(page, 'project.apply', {})
  const after = await exportProgram('after.nc')
  expect(after).toContain('(Pocket 2)')
  expect(after).not.toMatch(/\(Pocket 1/)

  // off: every instance back in the program
  await cut.click()
  await expect(cut).not.toBeChecked()
  await bridgeCall(page, 'project.apply', {})
  expect(await exportProgram('again.nc')).toMatch(/\(Pocket 1/)
})

/** The G-code of one instance: from `(Pocket 1 clones #n)` to the next heading. */
function instance(program: string, n: number): string {
  const at = program.indexOf(`(Pocket 1 clones #${n})`)
  expect(at, `instance #${n}`).toBeGreaterThanOrEqual(0)
  const rest = program.slice(at + 1)
  const end = rest.search(/^\((?:Pocket|DFYOM|Tool)/m)
  return end < 0 ? rest : rest.slice(0, end)
}

/** The Z of every rapid (modal G0) below the deepest Z an earlier feed of the text cut to. */
function rapidsBelowCut(text: string): number[] {
  let mode = 'G0'
  let cut = 0
  const out: number[] = []
  for (const line of text.split('\n')) {
    const g = /^G([0-3])\b/.exec(line)
    if (g !== null) mode = `G${g[1]}`
    const z = /Z(-?[\d.]+)/.exec(line)
    if (z === null) continue
    const v = Number(z[1])
    if (mode !== 'G0') cut = Math.min(cut, v)
    else if (v < cut - 1e-9) out.push(v)
  }
  return out
}

/** The Z of every rapid (modal G0) below the stock face. */
function rapidsBelowFace(text: string): number[] {
  let mode = 'G0'
  const out: number[] = []
  for (const line of text.split('\n')) {
    const g = /^G([0-3])\b/.exec(line)
    if (g !== null) mode = `G${g[1]}`
    const z = /Z(-?[\d.]+)/.exec(line)
    if (mode === 'G0' && z !== null && Number(z[1]) < -1e-9) out.push(Number(z[1]))
  }
  return out
}

// DF250 (docs/modes/cut-state.md#as-cut-placement-frozen-df250): a copy added to a run-marked
// Clones after the run was never cut, whatever the Clones says now; the run's copies keep the
// places it cut them at
test('Clones cut by a run, then a copy added and deepened: the new copy is cut from the top @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const { partId, planId } = await clonedPocketPlan(page)
  const exportProgram = async (name: string): Promise<string> => {
    const target = join(dfyom.dataDir, name)
    await bridgeCall(page, 'plan.export', { planId, target })
    return readFileSync(target, 'utf8')
  }
  // the run cut the three pockets (x 20, 60, 100 at y 20) and marked the Clones, as Run sends it
  await bridgeCall(page, 'design.part.update', {
    partId,
    alreadyCut: ['clones1'],
    cutByRun: planId,
  })
  await bridgeCall(page, 'project.apply', {})
  // a fourth copy at (20, 45) beside Pocket 2, and every pocket 5 deep instead of 4
  await bridgeCall(page, 'design.clones.update', {
    partId,
    featureId: 'clones1',
    rows: [
      { kind: 'offset', count: 2, du: '40', dv: '0' },
      { kind: 'point', u: '20', v: '45' },
    ],
  })
  await bridgeCall(page, 'design.pocket.update', { partId, operationId: 'pocket1', depth: '5' })
  await bridgeCall(page, 'project.apply', {})
  const program = await exportProgram('more-copies.nc')
  // the run's three: a rapid down to the rework margin (the old floor −4, + 0.5), then the feed
  for (const n of [1, 2, 3])
    expect(instance(program, n), `instance #${n}`).toMatch(/^Z-3\nG1 Z-3\.5( F[\d.]+)?$/m)
  // the new copy: cut from the top down to the new floor; no rapid below the face before its own
  // roughing reached that depth (DF272: the walls entry rapids to 0.5 mm above the walls level
  // over the copy's own roughing, Z-4.5 after the floor at -5)
  const added = instance(program, 4)
  expect(rapidsBelowCut(added)).toEqual([])
  expect(rapidsBelowFace(added)).toEqual([-4.5])
  const z = [...added.matchAll(/Z(-?[\d.]+)/g)].map((m) => Number(m[1]))
  expect(z.some((v) => v <= 0 && v > -1.6)).toBe(true)
  expect(Math.min(...z)).toBeCloseTo(-5, 6)
})
