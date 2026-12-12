/**
 * `design.hole.add` / `.update` (v0.4 F3): the hole kind's arguments and how they build a hole,
 * with the refill from the fastener table. Kept terse for `tools/list` (llm-api.md § Implementation).
 * Doc: docs/modes/design-v0.4.md#parameters, docs/modes/design-v0.4.md#implementation-f3
 */
import { z } from 'zod'
import { listedAs } from '../commands/json-schema'
import { None, Some, type Option } from '../../shared/result'
import type { Quantity } from '../quantity/quantity'
import { Rational } from '../quantity/rational'
import { PointArg, Src } from './commands'
import { FASTENER_FITS } from './fastener/data'
import { featureKindCommands, type FeatureCommandSpec } from './feature-commands'
import {
  CS_METHODS,
  FASTENER_SIZES,
  fastenerRow,
  HOLE_PURPOSES,
  HOLE_TYPES,
  holeChamfers,
  holeSpec,
  holeTableSizes,
  type HoleChamfer,
  recessDiameter,
  type Hole,
  type HoleHead,
  type HoleSlot,
  type HoleTableSizes,
} from './hole'
import { DEFAULTS } from './operation'
import { DRILL_BOTTOMS } from './part.dto'

const params = {
  center: PointArg,
  type: z.enum(HOLE_TYPES).describe('Default simple'),
  fastener: z
    .enum(FASTENER_SIZES)
    .nullable()
    .describe('Table size (design.fastener.list); with purpose/fit refills sizes; null = custom'),
  purpose: z.enum(HOLE_PURPOSES).describe('Default clearance; tapDrill: simple only'),
  fit: z.enum(FASTENER_FITS).describe('ISO 273; default normal'),
  diameter: Src.describe('Default from fastener, else 6 mm / 1/4"'),
  bottom: z.enum(DRILL_BOTTOMS).describe('Default through'),
  depth: Src.describe('From face; not for through'),
  cbDiameter: Src.describe('counterbore, recess; default from fastener'),
  cbDepth: Src.describe('counterbore, recess; default head height + headSink (recess 2 mm)'),
  csDiameter: Src.describe('countersink; default head Ø + 2 × headSink'),
  csAngle: Src.describe('countersink; default 90°'),
  csMethod: z
    .enum(CS_METHODS)
    .describe("countersink; default chamfer; stepped: the hole's end mill cuts it"),
  csStepdown: Src.describe('stepped; default 1 mm / 1/32"'),
  headSink: Src.describe('Head below face, for table defaults; default 0.2 mm'),
  // H2: a slotted hole (hole-slots-and-round-corners.md § Slotted holes); rotation is an angle
  // string as the shapes' (no description: the primer's operation-args line)
  slotLength: Src.describe('Travel; 0 = round'),
  rotation: Src,
  // DF180: the hex nut recess (hex-recess.md § Agent API)
  hexAcrossFlats: Src.describe('hexRecess; default nut s + 0.2 mm'),
  hexDepth: Src.describe('hexRecess; default nut height + headSink'),
  hexRotation: Src.describe('hexRecess; 0° = flats along u'),
  hexCornerRadius: Src.describe('hexRecess; default 0.8 mm / 1/32" (corner tool)'),
  // DF602: the top-edge chamfer (design-v0.4.md § Top-edge chamfer)
  chamfer: z
    .object({ width: Src.optional(), angle: Src.optional() })
    .strict()
    .nullable()
    .describe('Top edge (simple, counterbore); default 0.5 mm / 1/64", 90°; null = none'),
}

type Args = Partial<z.output<z.ZodObject<typeof params>>>

const spec: FeatureCommandSpec<typeof params, Hole> = {
  ...holeSpec,
  params,
  required: ['center'],
  // DF602: the chamfer's schema is listed once, on add (tools/list budget)
  updateParams: { chamfer: listedAs('object', 'design.hole.add chamfer') },
  /**
   * Choosing `fastener`, `purpose` or `fit` (and the add) refills every size not given in the
   * same command; a head that appears (type change) takes the table's sizes; without a fastener
   * its sizes are required (but `csAngle`: 90°). A new `headSink` alone refills only the sizes
   * that derive from it (`cbDepth`, `csDiameter`) and still equal the table's value for the old
   * one. Explicit sizes always win (design-v0.4.md § Parameters).
   */
  build(a: Args, prev, { f, id, name, on }): Hole {
    const units = f.units
    const type = a.type ?? prev?.head.type ?? 'simple'
    const fastener: Option<string> =
      a.fastener === undefined
        ? (prev?.fastener ?? None)
        : a.fastener === null
          ? None
          : Some(a.fastener)
    const purpose = a.purpose ?? prev?.purpose ?? 'clearance'
    const fit = a.fit ?? prev?.fit ?? 'normal'
    const headSink =
      a.headSink !== undefined
        ? f.q('headSink', 'length', a.headSink)
        : (prev?.headSink ?? f.q('headSink', 'length', DEFAULTS.headSink[units]))
    const refill =
      prev === undefined ||
      a.fastener !== undefined ||
      a.purpose !== undefined ||
      a.fit !== undefined
    const row = fastener.isSome() ? fastenerRow(fastener.unwrap()) : undefined
    const tableOf = (sink: Quantity | undefined): HoleTableSizes | undefined => {
      if (row === undefined || sink === undefined) return undefined
      const t = holeTableSizes(row, purpose, fit, sink, units)
      return t.isOk() ? t.unwrap() : undefined
    }
    const table = tableOf(headSink)
    // the table as the previous headSink gave it: sizes still equal to it follow a new headSink
    const before =
      prev !== undefined && a.headSink !== undefined && !refill ? tableOf(prev.headSink) : undefined
    const size = (
      path:
        | 'diameter'
        | 'cbDiameter'
        | 'cbDepth'
        | 'csDiameter'
        | 'csAngle'
        | 'hexAcrossFlats'
        | 'hexDepth',
      old: Quantity | undefined,
      fallback?: string,
    ): Quantity => {
      const kind = path === 'csAngle' ? 'angle' : 'length'
      const src = a[path]
      if (src !== undefined) return f.q(path, kind, src)
      if (table !== undefined && (refill || old === undefined)) return table[path]
      const derived = path === 'cbDepth' || path === 'csDiameter' || path === 'hexDepth'
      if (derived && table !== undefined && before !== undefined && old?.equals(before[path]))
        return table[path]
      if (old !== undefined) return old
      if (fallback !== undefined) return f.q(path, kind, fallback)
      return f.issue(path, 'required', `is required for a ${type} hole without a fastener`)
    }
    const prevHead = prev?.head
    type HeadKey = 'cbDiameter' | 'cbDepth' | 'csDiameter' | 'csAngle' | 'csMethod' | 'csStepdown'
    const HEX_KEYS = ['hexAcrossFlats', 'hexDepth', 'hexRotation', 'hexCornerRadius'] as const
    const notFor = (keys: readonly (HeadKey | (typeof HEX_KEYS)[number])[]) => {
      for (const k of keys)
        if (a[k] !== undefined)
          f.issue(
            k,
            'notForType',
            k.startsWith('hex')
              ? 'is only used with type hexRecess'
              : `is only used with type ${k.startsWith('cb') ? 'counterbore' : 'countersink'}${k === 'csMethod' || k === 'csStepdown' ? '' : ' or recessedCountersink'}`,
          )
    }
    if (type !== 'hexRecess') notFor(HEX_KEYS)
    let head: HoleHead
    if (type === 'counterbore') {
      const old = prevHead?.type === 'counterbore' ? prevHead : undefined
      notFor(['csDiameter', 'csAngle', 'csMethod', 'csStepdown'])
      head = {
        type,
        cbDiameter: size('cbDiameter', old?.cbDiameter),
        cbDepth: size('cbDepth', old?.cbDepth),
      }
    } else if (type === 'countersink') {
      const old = prevHead?.type === 'countersink' ? prevHead : undefined
      notFor(['cbDiameter', 'cbDepth'])
      // F7: `csStepdown` alone switches to stepped; `chamfer` drops the stepdown
      const oldStep = old?.csStepdown.isSome() ? old.csStepdown.unwrap() : undefined
      const method =
        a.csMethod ?? (a.csStepdown !== undefined || oldStep !== undefined ? 'stepped' : 'chamfer')
      if (a.csMethod === 'chamfer' && a.csStepdown !== undefined)
        f.issue('csStepdown', 'notForMethod', 'is only used with csMethod stepped')
      head = {
        type,
        csDiameter: size('csDiameter', old?.csDiameter),
        csAngle: size('csAngle', old?.csAngle, DEFAULTS.chamferAngle[units]),
        csStepdown:
          method === 'chamfer'
            ? None
            : Some(
                a.csStepdown !== undefined
                  ? f.q('csStepdown', 'length', a.csStepdown)
                  : (oldStep ?? f.q('csStepdown', 'length', DEFAULTS.csStepdown[units])),
              ),
      }
    } else if (type === 'recessedCountersink') {
      // H1 (hole-slots-and-round-corners.md § Recessed countersink type): the cone from the
      // table; the recess is csDiameter + the ledge wide (refilled with the cone, and following
      // it while it still has that default width) and 2 mm deep unless entered (never refilled:
      // it is the user's)
      const old = prevHead?.type === 'recessedCountersink' ? prevHead : undefined
      if (a.csMethod === 'stepped' || a.csStepdown !== undefined)
        f.issue(
          a.csStepdown !== undefined ? 'csStepdown' : 'csMethod',
          'notForType',
          'a recessed countersink is cut with a chamfer mill (stepped: type countersink only)',
        )
      const csDiameter = size('csDiameter', old?.csDiameter)
      const recessOf = (cs: Quantity | undefined): Quantity | undefined => {
        // a size that failed to parse is undefined here; its own issue is reported
        const r = cs === undefined ? undefined : recessDiameter(cs, units)
        return r?.isOk() ? r.unwrap() : undefined
      }
      const oldRecess = old === undefined ? undefined : recessOf(old.csDiameter)
      const oldDefault = oldRecess !== undefined && old!.cbDiameter.equals(oldRecess)
      head = {
        type,
        cbDiameter:
          a.cbDiameter !== undefined
            ? f.q('cbDiameter', 'length', a.cbDiameter)
            : old === undefined || oldDefault || (refill && table !== undefined)
              ? (recessOf(csDiameter) ?? csDiameter)
              : old.cbDiameter,
        cbDepth:
          a.cbDepth !== undefined
            ? f.q('cbDepth', 'length', a.cbDepth)
            : (old?.cbDepth ?? f.q('cbDepth', 'length', DEFAULTS.recessDepth[units])),
        csDiameter,
        csAngle: size('csAngle', old?.csAngle, DEFAULTS.chamferAngle[units]),
      }
    } else if (type === 'hexRecess') {
      // DF180 (hex-recess.md § Parameters): across flats and depth from the nut table; rotation,
      // corner radius and the main tool pass are the user's (never refilled)
      const old = prevHead?.type === 'hexRecess' ? prevHead : undefined
      notFor(['cbDiameter', 'cbDepth', 'csDiameter', 'csAngle', 'csMethod', 'csStepdown'])
      head = {
        type,
        hexAcrossFlats: size('hexAcrossFlats', old?.hexAcrossFlats),
        hexDepth: size('hexDepth', old?.hexDepth),
        hexRotation:
          a.hexRotation !== undefined
            ? f.q('hexRotation', 'angle', a.hexRotation)
            : (old?.hexRotation ?? f.q('hexRotation', 'angle', '0°')),
        hexCornerRadius:
          a.hexCornerRadius !== undefined
            ? f.q('hexCornerRadius', 'length', a.hexCornerRadius)
            : (old?.hexCornerRadius ??
              f.q('hexCornerRadius', 'length', DEFAULTS.hexCornerRadius[units])),
      }
    } else {
      notFor(['cbDiameter', 'cbDepth', 'csDiameter', 'csAngle', 'csMethod', 'csStepdown'])
      head = { type }
    }
    // H2: `slotLength` 0 makes the hole round again; `rotation` only with a slot (default 0°)
    const prevSlot = prev?.slot.isSome() ? prev.slot.unwrap() : undefined
    const slotLength =
      a.slotLength !== undefined
        ? (f.q('slotLength', 'length', a.slotLength) as Quantity | undefined)
        : prevSlot?.length
    const slotted = slotLength !== undefined && slotLength.exact.compare(Rational.ZERO) !== 0
    if (!slotted && a.rotation !== undefined)
      f.issue('rotation', 'notForRound', 'is only used with a slotLength above 0')
    const slot: Option<HoleSlot> = slotted
      ? Some({
          length: slotLength,
          rotation:
            a.rotation !== undefined
              ? f.q('rotation', 'angle', a.rotation)
              : (prevSlot?.rotation ?? f.q('rotation', 'angle', '0°')),
        })
      : None
    // DF602: given for another type it is refused (invariants); kept from before only while the
    // type still takes it (a countersink is a chamfer of its own)
    const oldChamfer = prev?.chamfer.isSome() === true ? prev.chamfer.unwrap() : undefined
    const chamfer: Option<HoleChamfer> =
      a.chamfer === null
        ? None
        : a.chamfer !== undefined
          ? Some({
              width: f.pick(
                'chamfer.width',
                'length',
                a.chamfer.width,
                oldChamfer?.width,
                'chamferWidth',
              ),
              angle: f.pick(
                'chamfer.angle',
                'angle',
                a.chamfer.angle,
                oldChamfer?.angle,
                'chamferAngle',
              ),
            })
          : oldChamfer !== undefined && holeChamfers(type)
            ? Some(oldChamfer)
            : None
    const bottom = a.bottom ?? prev?.bottom ?? 'through'
    const depth: Option<Quantity> =
      a.depth !== undefined
        ? Some(f.q('depth', 'length', a.depth))
        : bottom === 'through'
          ? None
          : (prev?.depth ?? None)
    return {
      kind: 'hole',
      id,
      name,
      on,
      center:
        a.center !== undefined
          ? [f.q('center.0', 'length', a.center[0]), f.q('center.1', 'length', a.center[1])]
          : prev!.center,
      fastener,
      purpose,
      fit,
      diameter: size('diameter', prev?.diameter, DEFAULTS.holeDiameter[units]),
      bottom,
      depth,
      headSink,
      head,
      slot,
      chamfer,
    }
  },
}

/** `design.hole.add` / `.update`; the kind itself is built in (feature.ts). */
export const HOLE_COMMANDS = featureKindCommands(spec).unwrap()
