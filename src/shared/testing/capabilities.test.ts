// The CI skip guard's allowlist matching and the capability skips. Doc: docs/conventions/testing.md#skips
import { describe, expect, it } from 'vitest'
import {
  capability,
  CI_ALLOWED,
  need,
  SKIP,
  skipGuardMessage,
  unexpectedSkips,
  type Skipped,
} from './capabilities'

describe('unexpectedSkips', () => {
  const skip = (reason: string | undefined, name = 'a.test.ts > t'): Skipped => ({ name, reason })

  it('accepts the allowlisted reasons', () => {
    expect(unexpectedSkips(CI_ALLOWED.map((r) => skip(r)))).toEqual([])
    expect(CI_ALLOWED).toEqual([SKIP.macOrWindows, SKIP.devBuild, SKIP.reviewDir, SKIP.perfRun])
  })

  it('rejects an unlisted reason, a missing worker bundle among them', () => {
    const s = [skip(SKIP.workerBundle), skip(SKIP.allLinkSeeds), skip('flaky on CI')]
    expect(unexpectedSkips(s)).toEqual(s)
  })

  it('rejects a skip without a reason (it.skip, skipIf)', () => {
    expect(unexpectedSkips([skip(undefined)])).toHaveLength(1)
  })

  it('matches the reason exactly, not by prefix', () => {
    expect(unexpectedSkips([skip(`${SKIP.macOrWindows} (and more)`)])).toHaveLength(1)
  })

  it('accepts a todo only with a plan row id in its name', () => {
    const todo = (name: string): Skipped => ({ name, reason: undefined, todo: true })
    expect(
      unexpectedSkips([todo('x > DF123: later'), todo('x > SM-7 bands'), todo('TT4')]),
    ).toEqual([])
    expect(unexpectedSkips([todo('x > some day')])).toHaveLength(1)
  })

  it('takes another allowlist', () => {
    expect(unexpectedSkips([skip(SKIP.workerBundle)], [SKIP.workerBundle])).toEqual([])
  })

  it('names each unexpected skip and its reason in the message', () => {
    const m = skipGuardMessage([
      skip(SKIP.workerBundle, 'w.test.ts > built'),
      skip(undefined, 'b.test.ts > bare'),
      { name: 't.test.ts > later', reason: undefined, todo: true },
    ])
    expect(m).toContain(`w.test.ts > built: ${SKIP.workerBundle}`)
    expect(m).toContain('b.test.ts > bare: no reason given')
    expect(m).toContain('t.test.ts > later: todo without a plan row id')
  })
})

describe('need', () => {
  const calls = () => {
    const seen: [boolean, string | undefined][] = []
    return { seen, ctx: { skip: (c: boolean, note?: string) => void seen.push([c, note]) } }
  }

  it('skips with the fixed reason when the capability is missing', () => {
    const { seen, ctx } = calls()
    need(ctx, capability('workerBundle', false))
    expect(seen).toEqual([[true, SKIP.workerBundle]])
  })

  it('runs the test when the capability is there', () => {
    const { seen, ctx } = calls()
    need(ctx, capability('devBuild', true))
    expect(seen).toEqual([[false, SKIP.devBuild]])
  })
})
