// Spec: docs/architecture/commands.md#kept-per-plan-record (hardening DF1212)
import { describe, expect, it } from 'vitest'
import type { CallReply } from '../shared/preload-api'
import { tagToolpath } from './toolpath-tags'

const reply = (toolpath: unknown): CallReply => ({
  ok: true,
  value: { toolpath, stale: true },
  revision: 3,
})

describe('tagToolpath', () => {
  it('leaves a toolpath the window holds out, and sends any other', () => {
    const a = { passes: [] }
    const first = tagToolpath(reply(a), undefined)
    expect(first).toMatchObject({ value: { toolpath: a, stale: true } })
    const tag = first.ok ? first.toolpathTag : undefined
    expect(tag).toBeDefined()
    expect(tagToolpath(reply(a), tag)).toEqual({
      ok: true,
      value: { toolpath: null, stale: true },
      revision: 3,
      toolpathTag: tag,
      toolpathKept: true,
    })
    // another toolpath, equal or not, is another tag
    const b = { passes: [] }
    const other = tagToolpath(reply(b), tag)
    expect(other).toMatchObject({ value: { toolpath: b } })
    expect(other.ok && other.toolpathKept).toBeUndefined()
  })

  it('passes a missing toolpath and an error on', () => {
    expect(tagToolpath(reply(null), 'tp1')).toEqual(reply(null))
    const error = { ok: false, error: {}, retryable: false } as unknown as CallReply
    expect(tagToolpath(error, 'tp1')).toBe(error)
  })
})
