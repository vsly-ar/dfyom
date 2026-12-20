// Test-only builders for library values. Not app code. Doc: docs/architecture/library.md
import { Quantity } from '../quantity/quantity'
import type { QuantityDTO } from '../quantity/quantity.dto'
import type { QuantityKind, UnitId } from '../quantity/units'
import type { BedDTO } from './bed.dto'

const DEFAULT_UNIT: Record<QuantityKind, UnitId> = {
  length: 'mm',
  angle: 'deg',
  feedRate: 'mm/min',
  spindleSpeed: 'rpm',
  power: 'W',
  scalar: '1',
}

/** A quantity DTO parsed from what a user would type; throws on a typo (test bug). */
export function qty<K extends QuantityKind>(kind: K, source: string): QuantityDTO & { kind: K } {
  const q = Quantity.parse(source, { kind, defaultUnit: DEFAULT_UNIT[kind] })
  if (q.isErr()) throw q.unwrapErr()
  return q.unwrap().toDTO() as QuantityDTO & { kind: K }
}

const isQuantityDTO = (v: unknown): v is QuantityDTO =>
  typeof v === 'object' && v !== null && 'exact' in v && 'source' in v && 'defaultUnit' in v

/**
 * Command input (`library.<kind>.add/update` `values`) from stored values: each quantity DTO →
 * its source, `kind` dropped, a tool's `stickout` as `maxStickout`. Bare numbers then mean the default `units: 'mm'`, as `qty` parsed.
 */
export function libraryInput(values: object): Record<string, unknown> {
  const map = (v: unknown): unknown => {
    if (isQuantityDTO(v)) return v.source
    if (Array.isArray(v)) return v.map(map)
    if (typeof v === 'object' && v !== null)
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, map(x)]))
    return v
  }
  const { kind, stickout, ...rest } = map(values) as Record<string, unknown>
  if (stickout === undefined) return rest
  // the tool commands call the stored `stickout` `maxStickout` (DF945)
  return { ...rest, [kind === 'tool' ? 'maxStickout' : 'stickout']: stickout }
}

export const len = (s: string) => qty('length', s)
export const feed = (s: string) => qty('feedRate', s)
export const rpm = (s: string) => qty('spindleSpeed', s)
export const deg = (s: string) => qty('angle', s)
export const num = (s: string) => qty('scalar', s)
export const watt = (s: string) => qty('power', s)

export const stockValues = () => ({
  kind: 'stock' as const,
  name: 'Alu plate 6061',
  shape: 'block' as const,
  length: len('100'),
  width: len('60'),
  thickness: len('10 ±0.1'),
  material: { name: '6061-T6', class: 'aluminum' as const },
})

export const flatEndMillValues = () => ({
  kind: 'tool' as const,
  name: '6 mm 2F flat',
  type: 'flatEndMill' as const,
  diameter: len('6'),
  fluteLength: len('20'),
  overallLength: len('50'),
  fluteCount: num('2'),
  presets: [
    {
      name: 'Alu finish',
      materialClass: 'aluminum' as const,
      spindleSpeed: rpm('18000'),
      feedRate: feed('800'),
      plungeRate: feed('200'),
      stepdown: len('1'),
      stepover: len('3'),
    },
  ],
})

export const machineValues = () => ({
  kind: 'machine' as const,
  name: 'Shapeoko',
  controller: 'grbl' as const,
  travel: { x: len('800'), y: len('800'), z: len('100') },
  maxFeedRate: { x: feed('5000'), y: feed('5000'), z: feed('1000') },
  spindle: { control: 'manual' as const, maxSpeed: rpm('30000') },
  programUnits: 'mm' as const,
  toolChanger: 'none' as const,
})

/**
 * The bed-hole-pattern doc's worked example (DF198, BQ1 open: a test fixture, not the user's bed):
 * a 20 × 20 grid of 15 × 10 M6 holes, the first at X 16.8, Y 10 from the travel's left/front ends.
 */
export const exampleBedValues = (): BedDTO => ({
  grids: [{ at: [len('16.8'), len('10')], pitch: [len('20'), len('20')], count: [15, 10] }],
  holeDiameter: len('6.5'),
  thread: 'M6',
  bolt: { headDiameter: len('10'), headHeight: len('8') },
})

/** A user toe clamp (workholding-library.md § Item model). */
export const toeClampValues = () => ({
  kind: 'workholding' as const,
  name: 'Strap clamp M8',
  type: 'toeClamp' as const,
  width: len('25'),
  length: len('70'),
  top: len('30'),
  gripMin: len('5'),
  gripMax: len('20'),
  stud: 'M8',
})
