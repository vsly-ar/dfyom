// The closed Start run? dialog holds still (hardening DF906): a status push does not work its
// checks out, and it shows the machine as it is when it opens.
// Doc: docs/modes/run-v0.1.md#the-windows-pace-df690
import { act, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { connectAndHome, renderRun } from './run-mode.fixture'
import { runStoreOf } from './run-store'

const renders = vi.hoisted(() => ({ count: 0 }))
// a hook only the plan's pre-flight calls, once per render
vi.mock('./finalize-start', async (original) => {
  const real = await original<typeof import('./finalize-start')>()
  return {
    ...real,
    useFinalizeAndStart: (o: Parameters<typeof real.useFinalizeAndStart>[0]) => {
      renders.count++
      return real.useFinalizeAndStart(o)
    },
  }
})

it('the closed pre-flight does not render on a status push; opened it is up to date (DF906)', async () => {
  const t = await renderRun()
  await connectAndHome(t)
  const before = renders.count
  expect(before).toBeGreaterThan(0)
  for (let i = 1; i <= 5; i++) t.machine.push({ mpos: [-i, -i, -i], workZero: [-i, -i, -i] })
  expect(renders.count).toBe(before)
  act(() => runStoreOf(t.bridge).getState().setPreflightOpen(true))
  const preflight = screen.getByRole('dialog', { name: 'Start run?' })
  expect(within(preflight).getByText('-5.000 · -5.000 · -5.000 mm')).toBeVisible()
  t.machine.push({ workZero: [-6, -6, -6] })
  expect(within(preflight).getByText('-6.000 · -6.000 · -6.000 mm')).toBeVisible()
})
