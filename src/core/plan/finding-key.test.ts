// DF1403: the places of a dismissed finding. Doc: docs/conventions/ui.md#warnings-and-dfm
import { describe, expect, it } from 'vitest'
import type { PlanWarning } from './checks'
import { findingKey, findingScope, placeToken, restored, splitDismissed } from './finding-key'
import { standingFinding } from './standing-material'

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

  it('material left standing: a patch more brings it back, a higher one does not (DF1407)', () => {
    type Box = [[number, number], [number, number]]
    const [a, b]: Box[] = [
      [
        [40, 10.5],
        [45, 29.5],
      ],
      [
        [52, 10.5],
        [55, 29.5],
      ],
    ]
    const found = (patches: Box[], height = 1.5) =>
      standingFinding('s1', { planOperationId: 'op1', operations: [] } as never, {
        index: 0,
        kind: 'floor',
        blocks: false,
        height,
        at: [42.25, 20.25, height - 6],
        excess: height,
        area: 95,
        box: patches[0]!,
        patches,
      })
    const keys = [findingKey(found([a!]))]
    expect(isActive(found([a!]), keys)).toBe(false)
    expect(isActive(found([a!], 1.8), keys)).toBe(false)
    expect(isActive(found([b!]), keys)).toBe(true)
    expect(isActive(found([a!, b!]), keys)).toBe(true)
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
