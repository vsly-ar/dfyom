// @module-tag heavy
// UX audit 3 (2026-12-10) H3/H4, end to end headless: the tray STEP → Recreate operations (as the
// dialog sends them) → Add starter tools → a plan with no errors. Hardening DF540–DF545.
// Doc: docs/modes/import.md#recognition-from-a-model-to-operations
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { evaluatePart } from '../geometry/evaluate'
import { libraryInput } from '../library/library.fixture'
import { starterTools } from '../library/starter-tools'
import { partGeometryInput } from './load'
import { region2d, testKernel } from './reference-compare.testing'
import type { RecognisedOperation } from './reference-operations'
import { importStep, stepSetup } from './reference-step.testing'
import { recreateOperations } from './reference-suggest'

const ui = { kind: 'ui', id: 'w' } as const

interface Warning {
  readonly code: string
  readonly severity: string
  readonly rule?: string
  readonly operation?: string
  readonly params?: Readonly<Record<string, unknown>>
}

describe('the recreated tray plans without errors (UX audit 3)', () => {
  it('tray.step on 110 × 70 × 22 plywood → Recreate → starter tools → no plan error', async () => {
    const s = await stepSetup({
      stock: {
        name: 'Ply',
        shape: 'block',
        length: '110',
        width: '70',
        thickness: '22',
        material: { name: 'Birch plywood', class: 'sheetGood' },
      },
    })
    const r = await importStep(s, 'tray')
    const found = expectOk(
      await s.d.queryAsync(
        'design.reference.find',
        { partId: s.partId, referenceId: r.referenceId, kind: 'operations' },
        ui,
      ),
    ).value as { operations: RecognisedOperation[] }
    expectOk(
      await recreateOperations(
        found.operations,
        new Set(found.operations.keys()),
        s.partId,
        async (c, a) => (await s.d.dispatch(c, a, ui)).map((o) => o.value),
      ),
    )

    // DF545: margin 5 < slot 6 on every side: no tabs, held from below (info), no "No tabs"
    const design = expectOk(s.d.query('design.warning.list', { partId: s.partId }, ui)).value as {
      warnings: Warning[]
    }
    expect(design.warnings.filter((w) => w.severity === 'warning')).toEqual([])
    expect(design.warnings).toContainEqual(
      expect.objectContaining({ code: 'dfm.slotLeavesStock', severity: 'info' }),
    )
    // DF544: the four stock-corner slivers are one finding
    const kernel = await testKernel()
    const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
    const ev = expectOk(kernel.withSolids((x) => evaluatePart(input, x, undefined, region2d)))
    const loose = ev.warnings.filter((w) => w.code === 'dfm.loosePiece')
    expect(loose).toHaveLength(1)
    expect(loose[0]!.params['count']).toBe(4)

    const machine = (await s.run('library.machine.add', {
      values: libraryInput({
        name: '3020',
        controller: 'grbl',
        travel: { x: '300', y: '200', z: '80' },
        maxFeedRate: { x: '3000', y: '3000', z: '1000' },
        spindle: { control: 'manual', maxSpeed: '12000' },
        rigidity: 'extrusion',
        programUnits: 'mm',
        toolChanger: 'none',
      }),
    })) as { id: string }
    const { planId } = (await s.run('plan.create', {
      partId: s.partId,
      machineLibraryItemId: machine.id,
    })) as { planId: string }
    const errors = () =>
      (
        expectOk(s.d.query('plan.warning.list', { planId }, ui)).value as { warnings: Warning[] }
      ).warnings.filter((w) => w.severity === 'error')
    // DF543: before the tools, only "No tool" per operation (no "No surface to touch off")
    expect(errors().every((w) => w.code === 'plan.check' && w.rule === 'noTool')).toBe(true)

    for (const t of starterTools('mm')) await s.run('library.tool.add', { values: t.values })
    await s.run('plan.rebuild', { planId })
    // DF540 drill presets, DF542 the 25 mm flute for the 20.5 mm outline
    expect(errors()).toEqual([])
  }, 120_000)
})
