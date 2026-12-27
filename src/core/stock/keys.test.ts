// DF1532 (A10): a round bar and a block of the same box keep separate stocks; a block's keys are
// what they were before stock had a shape. Doc: docs/architecture/stock-model.md
import { expect, it } from 'vitest'
import { baseKey } from './keys'

it('a round bar and its box have different keys; the block key does not move', () => {
  const box = { length: 100, width: 50, thickness: 50 }
  expect(baseKey({ ...box, shape: 'roundBar' }, 0.5, 'z')).not.toBe(baseKey(box, 0.5, 'z'))
  expect(baseKey(box, 0.5, 'z')).toMatchInlineSnapshot(`"bfb11ee6a5eb8ce4"`)
})
