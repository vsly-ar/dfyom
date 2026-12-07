// Applying a cutting preset (v0.7 PW12): ratios scaled to the tool, lowered to the machine, the
// fields each pass type takes, ratios back from a pass's values, and the Update chip's state.
// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw12
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { None } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import type { MachineLimits } from '../feeds-speeds/suggest'
import { len, num } from '../library/library.fixture'
import { Tool } from '../library/tool'
import { ToolValuesDtoSchema } from '../library/tool.dto'
import { presetFields, presetState, ratiosOf, scaledValues } from './apply'
import type { PresetCandidate } from './candidate'

const tool = (diameter: string) =>
  expectOk(
    parseWith(
      ToolValuesDtoSchema,
      {
        kind: 'tool',
        name: 'T',
        type: 'flatEndMill',
        diameter: len(diameter),
        fluteLength: len('20'),
        overallLength: len('60'),
        fluteCount: num('2'),
        toolMaterial: 'carbide',
      },
      'test',
    ).andThen((d) => Tool.fromDTO(d)),
  )
const ALL = ['spindleSpeed', 'feedRate', 'plungeRate', 'stepdown', 'stepover'] as const
const ratios = { vc: 150, fz: 0.005, plunge: 0.3, ap: 0.2, ae: 0.4 }

describe('preset apply', () => {
  it('scales the ratios to the tool Ø', () => {
    const six = scaledValues(ratios, tool('6'), ALL).values
    expect(six).toEqual({
      spindleSpeed: 7958,
      feedRate: 477,
      plungeRate: 143,
      stepdown: 1.2,
      stepover: 2.4,
    })
    // a 3 mm tool: twice the rpm, the same feed per tooth ratio, half the depths
    const three = scaledValues(ratios, tool('3'), ALL).values
    expect(three.spindleSpeed).toBe(15915)
    expect(three.stepdown).toBe(0.6)
    // back to ratios (Save as preset), within rounding
    const back = ratiosOf(six, tool('6'))!
    expect(back.vc).toBeCloseTo(150, 0)
    expect(back.fz).toBeCloseTo(0.005, 4)
    expect(back.ap).toBeCloseTo(0.2, 5)
  })

  it('lowers speed and feeds to the machine and says which', () => {
    const machine: MachineLimits = {
      minSpeed: 0,
      maxSpeed: 6000,
      maxFeedXY: 300,
      maxFeedZ: 50,
      power: None,
      rigidity: 'hobby',
    }
    const r = scaledValues(ratios, tool('6'), ALL, machine)
    expect(r.values).toMatchObject({ spindleSpeed: 6000, feedRate: 300, plungeRate: 50 })
    expect(r.adapted).toEqual(['spindleSpeed', 'feedRate', 'plungeRate'])
    // only the fields of the pass: walls take speed and feed
    const walls = scaledValues(ratios, tool('6'), presetFields('walls', ALL), machine)
    expect(Object.keys(walls.values)).toEqual(['spindleSpeed', 'feedRate'])
    expect(walls.adapted).toEqual(['spindleSpeed', 'feedRate'])
  })

  it('Update chip: current, changed (another revision), missing', () => {
    const c = { id: 'preset-a', source: 'library', revision: 2 } as PresetCandidate
    expect(presetState({ id: 'preset-a', source: 'library', revision: 2 }, [c])).toBe('current')
    expect(presetState({ id: 'preset-a', source: 'library', revision: 1 }, [c])).toBe('changed')
    expect(presetState({ id: 'preset-a', source: 'builtin', revision: 2 }, [c])).toBe('missing')
    expect(presetState({ id: 'preset-b', source: 'library', revision: 1 }, [c])).toBe('missing')
  })
})
