// The label column that fits a field list's labels (v0.7 PW11): at least the default, the widest
// natural label where the narrowest field leaves the input its minimum, else that room.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw11
import { describe, expect, it } from 'vitest'
import { LABEL_WIDTH, labelWidth, MIN_INPUT } from './useFieldLabelWidth'

const row = (field: number, natural: number) => ({
  field,
  label: LABEL_WIDTH,
  text: LABEL_WIDTH - 60,
  textNatural: natural - 60,
})

describe('labelWidth (PW11)', () => {
  it('keeps the default for short labels and without fields', () => {
    expect(labelWidth([])).toBe(LABEL_WIDTH)
    expect(labelWidth([row(300, 90), row(300, 110)])).toBe(LABEL_WIDTH)
  })

  it('widens to the widest natural label where the field has the room', () => {
    expect(labelWidth([row(320, 90), row(320, 139.2)])).toBe(140)
  })

  it('never leaves an input narrower than its minimum', () => {
    // 283 px field: 283 − 32 (lock and gaps) − 112 = 139 px for the label
    expect(labelWidth([row(283, 170)])).toBe(283 - 32 - MIN_INPUT)
    // never below the default, even in a narrower field (the narrow-container rule takes over)
    expect(labelWidth([row(200, 170)])).toBe(LABEL_WIDTH)
  })
})
