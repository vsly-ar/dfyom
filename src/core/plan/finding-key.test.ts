// DF1403: the places of a dismissed finding. Doc: docs/conventions/ui.md#warnings-and-dfm
import { describe, expect, it } from 'vitest'
import type { PlanWarning } from './checks'
import { findingKey, findingScope, placeToken, restored, splitDismissed } from './finding-key'

const finding = (places: string[]): PlanWarning => ({
  code: 'plan.restMaterial',
  rule: 'restMaterial',
  severity: 'warning',
  message: '',
  planOperationId: 'op1',
  field: 'tool',
  params: places.length === 0 ? {} : { scope: findingScope(places) },
})
const places = (n: number) => Array.from({ length: n }, (_, i) => placeToken([i * 10, 5]))
const isActive = (f: PlanWarning, keys: string[]) => splitDismissed([f], keys).active.length === 1

describe('the places of a finding', () => {
  it('a rounding error does not move a place, a millimetre does', () => {
    for (const v of [0, 0.5, 12.5, 20, 25.4, -7.5]) {
      expect(placeToken([v + 1e-9])).toBe(placeToken([v]))
      expect(placeToken([v - 1e-9])).toBe(placeToken([v]))
      expect(placeToken([v + 1])).not.toBe(placeToken([v]))
    }
  })

  it('their order does not matter', () => {
    const p = places(5)
    expect(findingKey(finding(p))).toBe(findingKey(finding([...p].reverse())))
  })

  it('a finding without places keeps its key', () => {
    expect(findingKey(finding([]))).toBe('plan.restMaterial|restMaterial|op1|tool|')
    expect(isActive(finding([]), [findingKey(finding([]))])).toBe(false)
  })

  it('one place dismissed leaves the others, also of the same operation', () => {
    const [a, b] = places(2)
    const keys = [findingKey(finding([a!]))]
    expect(isActive(finding([a!]), keys)).toBe(false)
    expect(isActive(finding([b!]), keys)).toBe(true)
    expect(isActive(finding([a!, b!]), [...keys, findingKey(finding([b!]))])).toBe(false)
  })

  it('hundreds of places stay a short key, that any change makes new', () => {
    const key = findingKey(finding(places(500)))
    expect(key.length).toBeLessThan(80)
    expect(isActive(finding(places(500)), [key])).toBe(false)
    expect(isActive(finding(places(501)), [key])).toBe(true)
    expect(restored([key], [key])).toEqual([])
  })
})
