// The cutting preset library kind (v0.7 PW12): model rules, file round trip, unreadable items
// skipped (listed with their error, counted by the Presets tab), never blocking the others.
// Spec: docs/architecture/library.md#cutting-presets-library-kind-v07-pw12
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { libraryPresets } from '../plan/passes/preset'
import { PassPreset } from './cutting-preset'
import type { PassPresetValuesDTO } from './cutting-preset.dto'
import { Library } from './library'
import { parseValues } from './library-item'
import { createMemoryLibraryStorage } from './memory-storage'

const T0 = '2026-12-06T10:00:00.000Z'
const wallsPresetValues = (): PassPresetValuesDTO => ({
  kind: 'cuttingPreset',
  name: 'Oak walls',
  passType: 'walls',
  toolType: 'flatEndMill',
  diameter: {
    source: '6 mm',
    defaultUnit: 'mm',
    exact: { num: '6', den: '1' },
    kind: 'length',
  } as PassPresetValuesDTO['diameter'] & object,
  fluteCount: 2,
  materialClass: 'hardwood',
  materialName: 'Oak',
  vc: 250,
  fz: 0.008,
  params: { finishAllowance: '0.2 mm' },
})

describe('PassPreset (cuttingPreset)', () => {
  it('round-trips its values; provenance user is not written', () => {
    const v = expectOk(parseValues(wallsPresetValues(), 'test'))
    expect(v.kind).toBe('cuttingPreset')
    expect((v as PassPreset).provenance).toBe('user')
    expect(v.toDTO()).toEqual(wallsPresetValues())
    const proven = expectOk(parseValues({ ...wallsPresetValues(), provenance: 'proven' }, 'test'))
    expect(proven.toDTO()).toMatchObject({ provenance: 'proven' })
  })

  it('refuses ratios out of range and too long params', () => {
    for (const bad of [{ vc: 0 }, { fz: 0.5 }, { ap: -1 }, { ae: 2 }, { plunge: 9 }])
      expectErrCode(parseValues({ ...wallsPresetValues(), ...bad }, 'test'), 'model.invariant')
    expectErrCode(
      parseValues({ ...wallsPresetValues(), params: { finishAllowance: 'x'.repeat(61) } }, 'test'),
      'model.invariant',
    )
    // a built-in provenance is never stored
    expectErrCode(
      parseValues({ ...wallsPresetValues(), provenance: 'builtin' }, 'test'),
      'input.malformed',
    )
  })

  it('an unreadable preset file is skipped with its error; the others load', async () => {
    const storage = createMemoryLibraryStorage([
      {
        kind: 'cuttingPreset',
        id: 'preset-a',
        content: { id: 'preset-a', revision: 1, updatedAt: T0, ...wallsPresetValues() },
      },
      {
        kind: 'cuttingPreset',
        id: 'preset-bad',
        content: { id: 'preset-bad', revision: 1, updatedAt: T0, ...wallsPresetValues(), vc: 'x' },
      },
    ])
    const lib = expectOk(await Library.open(storage))
    const listing = lib.list('cuttingPreset')
    expect(listing.items.map((i) => i.id)).toEqual(['preset-a'])
    expect(listing.errors.map((e) => e.id)).toEqual(['preset-bad'])
    const { candidates, unreadable } = libraryPresets(listing)
    expect(unreadable).toBe(1)
    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({
      id: 'preset-a',
      source: 'library',
      revision: 1,
      key: { passType: 'walls', diameter: 6, materialName: 'Oak' },
      ratios: { vc: 250, fz: 0.008 },
      params: { finishAllowance: '0.2 mm' },
    })
  })
})
