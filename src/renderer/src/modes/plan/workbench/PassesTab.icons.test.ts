// DF644 (UX audit 2026-12-12 M4): a fillet group's pass shows the round, a chamfer's the bevel.
// Spec: docs/conventions/ui.md#edge-break-inspector-eb2 (Fillet)
import { describe, expect, it } from 'vitest'
import { ICON_SET } from '../../../ui/icons/iconSet'
import { passIcon, passName } from './PassesTab'

describe('pass icons (DF644)', () => {
  it('a fillet pass is the edge round, a chamfer pass the bevel', () => {
    expect([
      passIcon('chamfer', 'chamfer', 'fillet'),
      passName('chamfer', 'chamfer', 'fillet'),
    ]).toEqual(['edge-fillet', 'Fillet'])
    expect(passIcon('chamfer', 'chamfer')).toBe('chamfer')
  })

  it('the chamfer and the edge fillet differ in their accent stroke only', () => {
    const accent = (id: 'chamfer' | 'edge-fillet') =>
      (ICON_SET[id].parts as readonly { a?: boolean }[]).filter((p) => p.a === true)
    const rest = (id: 'chamfer' | 'edge-fillet') =>
      (ICON_SET[id].parts as readonly { a?: boolean }[]).filter((p) => p.a !== true)
    expect(rest('chamfer')).toEqual(rest('edge-fillet'))
    expect(accent('chamfer')).not.toEqual(accent('edge-fillet'))
  })
})
