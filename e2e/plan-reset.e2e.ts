// The scoped plan reset in the real app (Plan workbench PW4): a project file whose plan was saved
// in the former flat shape (no setup passes) opens with "Reset plans of …?" naming only that plan;
// "Reset plans" opens the project with the design and the other plan unchanged and the old plan
// rebuilt with default passes, and the file is saved at once. Windows stay hidden (fixture).
// Doc: docs/architecture/persistence.md#open, docs/conventions/ui.md#project-files
import type { Page } from '@playwright/test'
import { join } from 'node:path'
import { nodeFs } from '../src/main/persistence/fs'
import { readArchive, writeArchive } from '../src/main/persistence/archive'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, launchApp, test } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

interface PlanRecord {
  name: string
  setups: { passes?: unknown[]; operations: Record<string, unknown>[] }[]
}

/** Rewrites `plans/<planId>.json` of the archive at `file` as an earlier version wrote it. */
async function toOldShape(file: string, planId: string): Promise<void> {
  const read = (await readArchive(nodeFs, file)).unwrap()
  const files = new Map(read.files)
  const plan = JSON.parse(files.get(`plans/${planId}.json`)!) as PlanRecord
  for (const setup of plan.setups) {
    delete setup.passes
    for (const op of setup.operations) {
      op['strategy'] = {}
      op['overrides'] = {}
    }
  }
  files.set(`plans/${planId}.json`, JSON.stringify(plan))
  const { projectId, appVersion, savedAt, revision } = read.manifest
  ;(
    await writeArchive(nodeFs, file, files, [], { projectId, appVersion, savedAt, revision })
  ).unwrap()
}

test('a plan of an earlier version resets alone after confirmation; the design stays @plan', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Alu block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061', class: 'aluminum' },
    },
  })
  await call('project.create', { name: 'Bracket', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Bracket',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: { kind: 'rectangle', center: ['50', '30'], length: '40', width: '25' },
    depth: '4',
  })
  await call('project.apply', {})
  const keep = (await call<{ planId: string }>('plan.create', { partId, name: 'Keep' })).planId
  const old = (await call<{ planId: string }>('plan.create', { partId, name: 'Old' })).planId
  const before = await call<{ plan: unknown }>('plan.get', { planId: keep })
  const file = join(dfyom.dataDir, 'Bracket.dfyom')
  await call('project.save', { target: file })
  await call('project.close', {})
  await dfyom.app.close()
  await toOldShape(file, old)

  const again = await launchApp(dfyom.dataDir, [file])
  try {
    const win = await again.app.firstWindow()
    const dialog = win.getByRole('alertdialog', { name: 'Reset plans of “Bracket.dfyom”?' })
    await expect(dialog).toBeVisible({ timeout: 20_000 })
    await expect(dialog).toContainText('“Old”')
    await expect(dialog).not.toContainText('“Keep”')
    await dialog.getByRole('button', { name: 'Reset plans' }).click()
    await expect(win).toHaveTitle('Bracket')
    const plans = await bridgeCall<{ plans: { id: string; name: string }[] }>(win, 'plan.list', {})
    expect(plans.plans.map((p) => p.name).sort()).toEqual(['Keep', 'Old'])
    expect(await bridgeCall(win, 'plan.get', { planId: keep })).toEqual(before)
    const rebuilt = await bridgeCall<{ plan: { setups: { passes: { id: string }[] }[] } }>(
      win,
      'plan.get',
      { planId: old },
    )
    expect(rebuilt.plan.setups.flatMap((x) => x.passes).length).toBeGreaterThan(0)
    // the design is kept
    const parts = await bridgeCall<{ parts: { id: string }[] }>(win, 'design.part.list', {})
    expect(parts.parts.map((p) => p.id)).toEqual([partId])
    // saved at once: the file loads without asking again
    const reread = (await readArchive(nodeFs, file)).unwrap()
    const record = JSON.parse(reread.files.get(`plans/${old}.json`)!) as PlanRecord
    expect(record.setups.every((x) => Array.isArray(x.passes))).toBe(true)
    expect(again.rendererErrors).toEqual([])
  } finally {
    await again.app.close()
  }
})
