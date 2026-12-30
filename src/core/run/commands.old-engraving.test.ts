// @module-tag heavy
// Projects of the version before mirrored copies of engravings, marks and finishes were put right
// (6a4a51483), in Run. Runs of a mirrored engraving it stopped: plan and setup are the same, the program is another one. The fixtures are the
// project and its run record as that version left them: stopped inside the engraving (`middle`) and
// in the line after it (`after`). The old program can never go on, and what it cut does not count.
// Spec: docs/modes/clones-mirror.md#copies-placed-by-an-earlier-version
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { planSetup, type PlanSetup } from '../plan/plan.fixture'
import { parseProjectDoc } from '../project/document'
import { loadProjectFiles } from '../project/layout'
import { closeClients, fs, setup } from './commands.fixture'
import { recordKey, type OperationRecord } from './operation-record'
import { runPlanHash } from './plan-hash'

afterEach(closeClients)

const [ENGRAVING, LINE] = ['planOp-13', 'planOp-15']

async function opened(which: 'middle' | 'after') {
  const url = new URL(`./__fixtures__/old-run-${which}.json`, import.meta.url)
  const old = JSON.parse(fs.readFileSync(url, 'utf8')) as {
    planId: string
    setupId: string
    record: OperationRecord
    doc: unknown
  }
  const doc = expectOk(parseProjectDoc(old.doc, 'test'))
  const own = await planSetup({ part: false })
  const s: PlanSetup = { ...own, d: { doc, revision: 1 } as PlanSetup['d'] }
  const t = await setup({
    made: { s, planId: old.planId, machineId: own.machineId },
    region2d: true,
    evaluations: true,
    evaluated: () => true,
    // the machine still has that run's record until the next job starts
    wrap: (client) =>
      new Proxy(client, {
        get(target, name) {
          if (name === 'status')
            return () => {
              const now = target.status()
              return { ...now, operationRecord: now.operationRecord ?? old.record }
            }
          if (name === 'cutLedger')
            return () => {
              const now = target.cutLedger()
              return now.records.length > 0 ? now : { ...now, records: [old.record] }
            }
          const value = Reflect.get(target, name) as unknown
          return typeof value === 'function' ? (value.bind(target) as unknown) : value
        },
      }),
  })
  expectOk(await t.open({ prepare: true }))
  const { planId, setupId } = old
  const { stopLine } = old.record.operations.find((o) => o.stopLine !== undefined)!
  return { ...t, old, doc, args: { planId, setupId }, stopLine: stopLine! }
}

/**
 * The plan saved with its pocket's copy about another line than the engraving's; settled, so that
 * Run's apply does not update it from the design (a draft's copies are right after an apply).
 */
async function misplaced() {
  const url = new URL('../design/clones/__fixtures__/old-about-engraving.json', import.meta.url)
  const files = JSON.parse(fs.readFileSync(url, 'utf8')) as Record<string, unknown>
  const doc = expectOk(
    loadProjectFiles(new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]))),
  )
  const plan = { ...Object.values(doc.plans)[0]!, status: 'settledDesign' as const }
  const settled = { ...doc, plans: { [plan.id]: plan } }
  const own = await planSetup({ part: false })
  const s: PlanSetup = { ...own, d: { doc: settled, revision: 1 } as PlanSetup['d'] }
  const t = await setup({
    made: { s, planId: plan.id, machineId: own.machineId },
    region2d: true,
    evaluations: true,
    evaluated: () => true,
  })
  expectOk(await t.open({ prepare: true }))
  return { ...t, args: { planId: plan.id, setupId: plan.setups[0]!.id } }
}

it('a start waits for Continue anyway while the copies are in the wrong place', async () => {
  const t = await misplaced()
  const checked = expectOk(await t.run('run.job.check', t.args)) as {
    warnings?: { rule?: string }[]
  }
  expect(checked.warnings?.map((w) => w.rule)).toContain('misplacedCopies')
  const refused = await (await t.job('run.job.start', t.args)).result
  expect(expectErrCode(refused, 'plan.overcut').issues).toMatchObject([
    { rule: 'misplacedCopies', params: { update: 1 } },
  ])
})

describe('a run of a mirrored engraving stopped by an earlier version', () => {
  it.each(['middle', 'after'] as const)('%s: does not go on at its line', async (which) => {
    const t = await opened(which)
    const { planId, setupId } = t.args
    // plan and setup alone would say that nothing changed
    const planHash = runPlanHash(t.doc.plans[planId]!, setupId)
    expect(recordKey({ plan: { planId, setupId }, planHash })).toBe(t.old.record.key)
    const job = await t.job('run.job.start', { ...t.args, fromLine: t.stopLine, piece: 'cut' })
    const e = expectErrCode(await job.result, 'input.malformed')
    expect(e.issues).toMatchObject([{ rule: 'programChanged' }])
  })

  it('the finished engraving counts as not cut, and it is said', async () => {
    const t = await opened('after')
    const said = async (from: string) =>
      (
        expectOk(await t.run('run.job.check', { ...t.args, from, piece: 'same' })) as {
          warnings?: { rule?: string; planOperationId?: string }[]
        }
      ).warnings?.map((w) => [w.rule, w.planOperationId])
    expect(await said(LINE)).toEqual([['cutChanged', ENGRAVING]])
    expect(await said(ENGRAVING)).toBeUndefined()
  })
})
