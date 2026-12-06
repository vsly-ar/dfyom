// PW8 close: a plan saved before roughing left Design machines its design copy's roughing as a
// plan operation of its own. At load it becomes a Roughing pass on its owner with the same tool,
// stock to leave and place, so the program is unchanged and holds one roughing; Design's
// roughing is dropped as before. The fixture is a project file written by the pre-PW8 core
// (commit 172e1e93): a walnut lid, a 60 × 40 pocket with Design roughing (wall 0.3, Ø 8), its plan.
// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw8
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { machiningDTO } from '../plan/passes/roughing'
import { PlanDtoSchema, type PlanDTO } from '../plan/plan.dto'
import { hashPart } from '../plan/snapshot'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { ProjectDoc } from './document'
import { loadProjectFilesReset } from './layout'
import { convertPlanRoughing } from './roughing-drop'

const FIXTURE = new URL('../../../e2e/fixtures/pre-pw8-design-roughing-plan.dfyom', import.meta.url)

/** The fixture's records (core stays environment-neutral: node's fs via the test's process). */
function files(): Map<string, string> {
  const proc = (
    globalThis as unknown as {
      process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL): Uint8Array } }
    }
  ).process
  const z = unzipSync(proc.getBuiltinModule('node:fs').readFileSync(FIXTURE))
  return new Map(
    Object.entries(z)
      .filter(([n]) => n !== 'manifest.json')
      .map(([n, b]) => [n, strFromU8(b)]),
  )
}

const region2d = nodeRegion2d()
const services = () => ({
  region2d,
  toolpaths: createToolpathCache(),
  workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
})

/** The program of the plan's only setup. */
async function program(doc: ProjectDoc, planId: string): Promise<string> {
  const out = expectOk(await exportPlan(doc, planId, services() as never))
  return out.text
}

describe('pre-PW8 plan roughing becomes a Roughing pass at load', () => {
  it('drops the roughing operation, adds a rough pass with its tool and stock; lists the plan', () => {
    const { doc, roughingDropped } = expectOk(loadProjectFilesReset(files()))
    const plan = Object.values(doc.plans)[0]!
    expect(roughingDropped).toEqual([
      expect.objectContaining({ partId: 'part-3', plans: [{ planId: plan.id, name: plan.name }] }),
    ])
    const ops = plan.setups[0]!.operations
    expect(ops.map((o) => o.designOperationIds)).toEqual([['pocket1']])
    expect(plan.design.part.operations.map((o) => o.id)).toEqual(['pocket1'])
    expect(plan.design.taken.operations.map((o) => o.id)).toEqual(['pocket1'])
    // the copy matches the design again (not stale); its hash follows it
    expect(plan.design.taken).toEqual(doc.parts['part-3'])
    expect(plan.design.hash).toBe(hashPart(plan.design.taken))
    const passes = plan.setups[0]!.passes
    expect(passes.map((p) => p.type)).toEqual(['rough', 'clear', 'walls'])
    const rough = passes[0]!
    expect(rough.targets).toEqual([{ op: ops[0]!.id }])
    expect((rough.params['stockRadial'] as { source: string }).source).toBe('0.3')
    const tool = plan.snapshots.find((s) => s.id === rough.tool)
    expect((tool?.values as { name?: string }).name).toBe('Flat 8')
    // the machining view: one roughing operation, before the pocket
    const view = machiningDTO(plan).setups[0]!.operations
    expect(view.map((o) => o.designOperationIds)).toEqual([['pocket1_roughing'], ['pocket1']])
  })

  it('the program is the one the old plan made, with one roughing section', async () => {
    const f = files()
    const { doc } = expectOk(loadProjectFilesReset(f))
    const plan = Object.values(doc.plans)[0]!
    // the old plan as it was (its roughing operation machined as a plan operation)
    const raw = JSON.parse(f.get(`plans/${plan.id}.json`)!) as unknown
    const old = PlanDtoSchema.parse(raw) as PlanDTO
    const before = await program({ ...doc, plans: { [plan.id]: old } } as ProjectDoc, plan.id)
    const after = await program(doc, plan.id)
    expect(after).toBe(before)
    expect(after.split('(Pocket 1 - roughing)').length - 1).toBe(1)
    expect(after.indexOf('(Pocket 1 - roughing)')).toBeLessThan(after.indexOf('(Pocket 1)'))
  })

  it('never two roughings: a rough pass beside an unconverted roughing operation adds none', () => {
    const f = files()
    const { doc } = expectOk(loadProjectFilesReset(f))
    const plan = Object.values(doc.plans)[0]!
    const old = PlanDtoSchema.parse(JSON.parse(f.get(`plans/${plan.id}.json`)!)) as PlanDTO
    const owner = old.setups[0]!.operations.find((o) => o.designOperationIds[0] === 'pocket1')!
    const both: PlanDTO = {
      ...old,
      setups: [
        {
          ...old.setups[0]!,
          passes: [
            {
              id: `${owner.id}.rough`,
              type: 'rough',
              targets: [{ op: owner.id }],
              enabled: true,
              params: {},
              tool: old.setups[0]!.operations[0]!.tool!,
            },
            ...old.setups[0]!.passes,
          ],
        },
      ],
    }
    const machined = machiningDTO(both)
      .setups[0]!.operations.flatMap((o) => o.designOperationIds)
      .filter((d) => d === 'pocket1_roughing')
    expect(machined).toHaveLength(1)
  })

  it('a plan without design roughing is left alone', () => {
    expect(convertPlanRoughing({ design: { part: { operations: [{ id: 'a' }] } } })).toBe(undefined)
  })
})
