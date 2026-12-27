// @module-tag heavy
// `dfyom batch` opens a project whose mirrored copies an earlier version misplaced (saved by
// 6a4a51483, e2e/fixtures/old-mirrored-copies.dfyom): its plan does not export until it is put right.
// Spec: docs/modes/clones-mirror.md#copies-placed-by-an-earlier-version
import { copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { tempDir } from '../host/host.fixture'
import { spawnCli } from './cli.fixture'
import { agentSession, type CallResult } from './exit-criteria.fixture'

const t = tempDir('dfyom-old-copies-')
afterAll(() => t.cleanup())

it('the CLI does not export copies in the wrong place, until they are placed again', async () => {
  const file = join(t.dir, 'old.dfyom')
  copyFileSync(new URL('../../../e2e/fixtures/old-mirrored-copies.dfyom', import.meta.url), file)
  const cli = spawnCli(['batch'], t.dir)
  const call = async (name: string, args: object = {}): Promise<CallResult> => {
    cli.send({ name, args })
    return (await cli.next()) as unknown as CallResult
  }
  const { ok, waitJob } = agentSession(call)
  await ok('project.open', { file })
  const { plans } = (await ok<{ plans: { id: string }[] }>('plan.list')).value
  const planId = plans[0]!.id
  const { parts } = (await ok<{ parts: { id: string }[] }>('design.part.list')).value
  const partId = parts[0]!.id
  const generate = async () => {
    const { jobId } = (await ok<{ jobId: string }>('plan.toolpath.generate', { planId })).value
    await waitJob(jobId)
  }
  const target = join(t.dir, 'old.nc')
  await generate()
  const refused = await call('plan.export', { planId, target })
  expect(JSON.stringify(refused)).toContain('misplacedCopies')
  expect(existsSync(target)).toBe(false)

  const { value: said } = await ok<object>('design.warning.list', { partId })
  expect(JSON.stringify(said)).toContain('dfm.cloneMisplaced')
  await ok('design.clones.update', {
    partId,
    featureId: 'clones1',
    rows: [{ kind: 'mirror', flip: 'u', about: 'engraving1' }],
  })
  await generate()
  await ok('plan.export', { planId, target })
  expect(existsSync(target)).toBe(true)
}, 120_000)
