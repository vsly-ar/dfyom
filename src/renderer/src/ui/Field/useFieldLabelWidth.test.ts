// The label column that fits a field list's labels (v0.7 PW11): at least the default, the widest
// natural label where the narrowest field leaves the input its minimum, else that room.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw11
import { describe, expect, it } from 'vitest'
import { LABEL_WIDTH, labelWidth, MIN_INPUT, MIN_LABEL } from './useFieldLabelWidth'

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
    expect(labelWidth([row(340, 90), row(340, 169.2)])).toBe(170)
  })

  it('never leaves an input narrower than its minimum', () => {
    // 320 px field: 320 − 32 (lock and gaps) − 112 = 176 px for the label
    expect(labelWidth([row(320, 200)])).toBe(320 - 32 - MIN_INPUT)
    // never below the default, even in a narrower field (the narrow-container rule takes over)
    expect(labelWidth([row(200, 170)])).toBe(LABEL_WIDTH)
  })

  it('leaves a segmented control its width (DF896)', () => {
    // 360 px field, four options 170 px wide: 360 − 32 − 170 = 158 px for the label
    expect(labelWidth([{ ...row(360, 200), input: 170 }])).toBe(158)
  })

  it('narrows below the default for a control the default column leaves no room (U9)', () => {
    // 360 px field, four toggles 200 px wide: 360 − 32 − 200 = 128 px, under the default 152
    expect(labelWidth([row(360, 120), { ...row(360, 120), input: 200 }])).toBe(128)
    // never under MIN_LABEL
    expect(labelWidth([{ ...row(300, 120), input: 200 }])).toBe(MIN_LABEL)
  })

  it('takes the default column in px from the caller (9.5 rem at the root font, DF393)', () => {
    expect(LABEL_WIDTH).toBe(152)
    expect(labelWidth([row(300, 90)], 123.5)).toBe(124)
  })
})
