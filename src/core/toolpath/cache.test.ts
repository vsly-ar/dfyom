// Spec: docs/architecture/workers.md#toolpath-cache
import { NO_CLASS_STATS } from './stats'
import { describe, expect, it } from 'vitest'
import {
  asideCache,
  CLAMPS_STATED,
  createToolpathCache,
  MOVE_BYTES,
  toolpathBytes,
  withoutClampsMark,
} from './cache'
import type { Toolpath } from './model'

const tp = (id: string, moves: number): Toolpath => ({
  planOperationId: id,
  tool: 'snapshot-1',
  spindleSpeed: 10000,
  passes: [
    {
      kind: 'rough',
      moves: Array.from({ length: moves }, (_, i) => ({
        kind: 'rapid',
        to: [i, 0, 10],
        role: 'traverse',
      })),
    },
  ],
  stats: { cutLength: 0, rapidLength: moves, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
})

describe('asideCache (DF1155)', () => {
  it('reads the shared cache, and neither evicts from it nor leaves anything in it', () => {
    const shared = createToolpathCache(10 * MOVE_BYTES)
    const mine = tp('op', 10)
    shared.set('plan', 'op', 'a', mine)
    const { version, bytes } = shared
    const aside = asideCache(shared.pinned(), 20 * MOVE_BYTES)
    expect(aside.get('a')).toBe(mine)
    for (let i = 0; i < 5; i++) aside.set('trial', 'op', `t${i}`, tp('op', 10))
    aside.setFailed('f')
    aside.keepContent('c', tp('op', 1))
    expect(aside.has('t4')).toBe(true)
    expect(aside.failed('f')).toBe(true)
    expect(aside.bytes).toBeLessThanOrEqual(20 * MOVE_BYTES)
    expect(shared.get('a')).toBe(mine)
    expect([shared.version, shared.bytes]).toEqual([version, bytes])
    expect(shared.generated('trial') || shared.has('t4') || shared.failed('f')).toBe(false)
    expect(shared.content('c')).toBeUndefined()
  })

  it('in another mode (`aside`, DF1121) it reads that mode of the shared cache and still writes to itself', () => {
    const shared = createToolpathCache()
    const trusted = tp('op', 3)
    shared.aside(true).set('plan', 'op', 'a', trusted)
    const { version, bytes } = shared
    const trials = asideCache(shared.pinned())
    const aside = trials.aside(true)
    expect([aside.trustSetup, trials.trustSetup]).toEqual([true, false])
    expect(aside.get('a')).toBe(trusted)
    expect(trials.get('a')).toBeUndefined()
    aside.set('plan', 'op', 'b', tp('op', 2))
    aside.remember('plan', 'op', 'a')
    expect([aside.has('b'), trials.has('b')]).toEqual([true, false])
    expect(trials.last('plan', 'op')).toBeUndefined()
    expect(shared.aside(true).has('b')).toBe(false)
    expect([shared.version, shared.bytes]).toEqual([version, bytes])
  })
})

describe('ToolpathCache', () => {
  it('DF1259: the version rises with whatever changes an answer, also through a pinned view', () => {
    const c = createToolpathCache(10 * MOVE_BYTES)
    const seen = [c.version]
    const rises = (change: () => void) => {
      change()
      expect(c.version).toBeGreaterThan(seen.at(-1)!)
      seen.push(c.version)
    }
    rises(() => c.set('plan-1', 'op-1', 'h1', tp('op-1', 3)))
    rises(() => c.pinned().set('plan-1', 'op-2', 'h2', tp('op-2', 9))) // evicts h1
    expect(c.has('h1')).toBe(false)
    rises(() => c.remember('plan-2', 'op-1', 'h2'))
    rises(() => c.clear())
    expect([c.get('h2'), c.has('h2'), c.last('plan-1', 'op-1')]).toEqual([
      undefined,
      false,
      undefined,
    ])
    expect(c.version).toBe(seen.at(-1))
  })

  it('keys toolpaths by input hash and remembers the last one per plan operation', () => {
    const c = createToolpathCache()
    expect(c.get('h1')).toBeUndefined()
    expect(c.last('plan-1', 'op-1')).toBeUndefined()
    const a = tp('op-1', 3)
    c.set('plan-1', 'op-1', 'h1', a)
    expect(c.get('h1')).toBe(a)
    expect(c.last('plan-1', 'op-1')).toEqual({ inputHash: 'h1', toolpath: a })
    // a duplicated plan with the same inputs hits the same entry
    c.remember('plan-2', 'op-1', 'h1')
    expect(c.last('plan-2', 'op-1')?.toolpath).toBe(a)
    // a newer toolpath of the operation replaces its "last" one; the old one stays cached
    const b = tp('op-1', 4)
    c.set('plan-1', 'op-1', 'h2', b)
    expect(c.last('plan-1', 'op-1')).toEqual({ inputHash: 'h2', toolpath: b })
    expect(c.get('h1')).toBe(a)
    expect(c.bytes).toBe(7 * MOVE_BYTES)
  })

  it('estimates size as moves × 64 B and replaces an entry under the same hash', () => {
    expect(toolpathBytes(tp('op', 10))).toBe(640)
    expect(toolpathBytes(tp('op', 0))).toBe(MOVE_BYTES)
    const c = createToolpathCache()
    c.set('p', 'op', 'h', tp('op', 10))
    c.set('p', 'op', 'h', tp('op', 2))
    expect(c.bytes).toBe(2 * MOVE_BYTES)
  })

  it('evicts least recently used entries beyond the size cap', () => {
    const c = createToolpathCache(10 * MOVE_BYTES)
    c.set('p', 'a', 'ha', tp('a', 4))
    c.set('p', 'b', 'hb', tp('b', 4))
    c.get('ha') // a is now more recent than b
    c.set('p', 'c', 'hc', tp('c', 4))
    expect(c.get('hb')).toBeUndefined()
    expect(c.get('ha')).toBeDefined()
    expect(c.get('hc')).toBeDefined()
    expect(c.bytes).toBe(8 * MOVE_BYTES)
    // an evicted toolpath is no longer the operation's "last" one
    expect(c.last('p', 'b')).toBeUndefined()
    // a single entry above the cap is kept (eviction only costs a regeneration)
    c.set('p', 'd', 'hd', tp('d', 20))
    expect(c.get('hd')).toBeDefined()
    expect(c.get('ha')).toBeUndefined()
  })

  it('clear drops everything', () => {
    const c = createToolpathCache()
    c.set('p', 'a', 'ha', tp('a', 1))
    c.clear()
    expect(c.get('ha')).toBeUndefined()
    expect(c.last('p', 'a')).toBeUndefined()
    expect(c.bytes).toBe(0)
  })

  it('counts a toolpath cached under two keys once (SM-13: a generation and its served toolpath)', () => {
    const c = createToolpathCache()
    const a = tp('op-1', 10)
    c.set('plan-1', 'op-1', 'gen', a)
    const one = c.bytes
    c.set('plan-1', 'op-1', 'served', a)
    expect(c.bytes).toBe(one)
    // the generation replaced by another object: both count
    c.set('plan-1', 'op-1', 'gen', tp('op-1', 10))
    expect(c.bytes).toBe(2 * one)
  })

  it('keeps trusted toolpaths under their own keys, a pinned view in one mode (DF1157)', () => {
    let on = false
    const c = createToolpathCache(undefined, () => on)
    const [a, b] = [tp('op', 3), tp('op', 4)]
    c.set('p', 'op', 'h', a)
    const off = c.pinned()
    on = true
    expect(c.trustSetup).toBe(true)
    expect(c.has('h')).toBe(false)
    // outdated, still there to draw
    expect(c.last('p', 'op')?.toolpath).toBe(a)
    c.set('p', 'op', 'h', b)
    expect(c.get('h')).toBe(b)
    expect(off.trustSetup).toBe(false)
    expect(off.get('h')).toBe(a)
    // a stated clamp height: as with the setting off
    expect(c.get(`h${CLAMPS_STATED}`)).toBe(a)
    on = false
    expect(c.get('h')).toBe(a)
    expect(withoutClampsMark(`h${CLAMPS_STATED}`)).toBe('h')
  })
})
