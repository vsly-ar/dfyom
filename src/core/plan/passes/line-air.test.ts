// @module-tag heavy
// SL12: a Line whose material an earlier operation took cuts only air, and the plan says so.
// Doc: docs/modes/safe-links.md#standing-material-df1115
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { createInProcessWorkers } from '../../commands/jobs'
import { uiSource } from '../../commands/testing'
import { createToolpathCache } from '../../toolpath/cache'
import { ball, port, sloped } from './slope.fixture'

describe('a Line over what an earlier cut took (SL12)', () => {
  const line = async (v: string, depth: string) => {
    const p = await sloped(
      [{ center: ['40', '25'], length: '60', width: '40', depth: '2', angle: '15°' }],
      [ball('6')],
      async (s) => {
        await s.run('design.line.add', {
          partId: s.partId,
          on: 'stock.top',
          paths: [{ segment: { start: ['25', v], end: ['55', v] } }],
          depth,
        })
      },
      {
        toolpaths: createToolpathCache(),
        workers: createInProcessWorkers({ region2d: () => Ok(port) }),
        region2d: port,
      },
    )
    for (const o of p.ops()) await p.update(o.id, { passes: [{ feeds: p.feeds }] })
    const job = expectOk(
      await p.s.d.dispatch('plan.toolpath.generate', { planId: p.planId }, uiSource()),
    )
    expectOk(await p.s.d.job((job.value as { jobId: string }).jobId).unwrap().result)
    return p.warnings().filter((w) => w.rule === 'cutsAir')
  }

  it('on the stock top over a slope: it cuts only air', async () => {
    expect(await line('35', '1')).toMatchObject([{ code: 'plan.check', severity: 'warning' }])
  })

  it('deep enough to reach the slope: no finding', async () => {
    expect(await line('10', '4')).toEqual([])
  })
})
