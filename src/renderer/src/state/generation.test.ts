// Spec: docs/architecture/workers.md#the-trials-after-the-toolpaths-df1352
import { describe, expect, it } from 'vitest'
import type { ActionEvent } from '../../../core/commands/action-log'
import { findingsMade, toolpathsMade } from './generation'

const job = (state: string, outcome?: object, name = 'plan.toolpath.generate') =>
  ({ type: 'job', jobId: 'j', name, state, outcome }) as unknown as ActionEvent

describe('events of a generation', () => {
  it.each([
    ['started', job('started'), false, false],
    ['ready', job('ready'), true, true],
    ['its trials ended', job('finished', { ok: true, value: {} }), false, true],
    ['failed or cancelled before ready', job('finished', { ok: false, error: {} }), true, true],
    ['another job', job('finished', { ok: false, error: {} }, 'run.job.start'), false, false],
  ])('%s', (_name, event, toolpaths, findings) => {
    expect(toolpathsMade(event)).toBe(toolpaths)
    expect(findingsMade(event)).toBe(findings)
  })
})
