// Hardening DF300 (UX audit 2026-12-08 #3, #5): one-click fixes of plan findings where the fix is
// unambiguous, as edits of the operations they are about (pure, so the warning lists and their
// tests share them):
// - `plan.machine` `spindleRange`: the spindle speed clamped to the machine's range ("Use 12000 rpm");
// - `feeds.rubbing` on the feed rate (auto mode): the recommended feed, when it is higher;
// - `feeds.rubbing` `finishRubbing` with a spindle speed that makes a real chip (auto mode, DF571):
//   that speed, locked, so the roughing feed follows it and keeps its chip load; in metal the
//   finishing pass's own speed only (DF1010);
// - `plan.check` `slopeSteps`: a slope finish (its automatic tool, `plan.operation.update`); none
//   where no library tool fits (DF1635);
// - `plan.check` `bevelNoRough` (DF1123): a roughing pass for a wide bevel, where it takes one;
// - `plan.roughSuggestion` (FR3): the suggested roughing pass with its library tool;
// - `plan.check` `pairFaster`, `pairSlower` (DF1159): the quicker pair on the clearing pass;
// - `plan.check` `slowStepdown` (DF1143): the entered stepdown reset on the pass that has it;
// - `plan.check` `regionFaster` (TP5): the clearing pass cut region by region;
// - `plan.check` `slopeAdaptive` (DF1162): adaptive clearing on the clearing pass;
// - `plan.check` `adaptiveSlower` (DF1279): the plain clearing, the entries made for adaptive reset;
//   the same on `plan.adaptiveUnused` (DF1325);
// - `plan.facingFinish` (DF988, DF1002): a floor pass One way at the finishing stepover;
// - `plan.toolOrder` (DF984): the setup's default pass order, with fewer tool changes;
// - `plan.rawTop` `heightLow` (DF1236): the setup's retract height, and its clearance height where
//   that must stay above it, raised over an uneven raw top; the same on `plan.travel` `retractLow`
//   (DF1406), raised to the margin;
// - `plan.check` `cutIntoMaterial` of a slope finish with `fixMargin`, `fixSides` (DF891 PM2):
//   **Add margin**, the slope pass's margin and sides;
// - `plan.check` `cutIntoMaterial` of a chamfer with `stepsOf`, `stepsTool` (DF1169): a slope
//   finish on the sloped operation beside its edge.
// - `plan.overcut` with `facePlane` (DF1439): a facing of the plane in the design, before the Line.
// A group's fix sends one command per operation as one gesture (one undo step).
// Doc: docs/conventions/ui.md#warnings-and-dfm, docs/modes/sloped-floor.md#finishing-the-slope-pass,
// docs/modes/rough-suggestion.md#ui
import type { PlanWarning } from '../../../../core/plan/checks'
import type { FlatEdit, PassArg } from '../../../../core/plan/passes/edit'
import type { UnitSystem } from '../../../../core/project/document'
import type { PartDTO } from '../../../../core/design/part.dto'
import { qdto, roundingToolPrefill, type ToolPrefill } from '../../library/form'
import { quantityOf } from '../design/model'
import { planMessages } from '../../messages/plan'
import { feedQuantity, strategyQuantity, type PlanOperationView } from './model'
import type { MarginSide } from '../../../../core/plan/plan.dto'

/**
 * One operation's edit: flat feeds overrides (of the cutting pass, or with `passType` of the
 * operation's pass of that type: a slope finish's or a decorative pass's own feeds), or explicit
 * pass edits.
 */
export type FindingEdit =
  | {
      readonly planOperationId: string
      readonly overrides: NonNullable<FlatEdit['overrides']>
      /** Auto mode locks set with the overrides (DF571: a spindle speed the feed follows). */
      readonly locks?: NonNullable<FlatEdit['locks']>
      readonly passType?: string
    }
  | { readonly planOperationId: string; readonly passes: readonly PassArg[] }
  // DF984: a setup's default pass order
  | { readonly setupId: string; readonly passOrder: 'byTool' }
  // DF1236: a setup's safe heights
  | {
      readonly setupId: string
      readonly retractHeight: string
      readonly clearanceHeight?: string
    }
  // DF1439: a design facing of a user plane, moved before the operation standing on it
  | { readonly facePlane: string; readonly before: string }

export interface FindingFix {
  readonly label: string
  /** The kind of fix: a group's members share one fix only when their kinds match. */
  readonly kind:
    | 'spindle'
    | 'feed'
    | 'slope'
    | 'rough'
    | 'margin'
    | 'order'
    | 'face'
    | 'pair'
    | 'adaptive'
    | 'plain'
    | 'stepdown'
    | 'heights'
    | 'facePlane'
    | 'region'
  readonly edits: readonly FindingEdit[]
  /** DF891: what the fix sets, as its tooltip ("2.5 mm at Front"). */
  readonly tip?: string
}

const f = planMessages.warnings.fixes

/** The fix of finding `w`, if it has an unambiguous one. */
export function findingFix(
  w: PlanWarning,
  ops: readonly PlanOperationView[] | undefined,
  units: UnitSystem,
): FindingFix | undefined {
  const id = w.planOperationId
  const p = w.params as Readonly<Record<string, unknown>>
  if (w.code === 'plan.toolOrder') {
    const setupId = p['setupId']
    if (typeof setupId !== 'string') return undefined
    return { label: f.order, kind: 'order', edits: [{ setupId, passOrder: 'byTool' }] }
  }
  if ((w.code === 'plan.rawTop' && w.rule === 'heightLow') || w.rule === 'retractLow')
    return heightsFix(p, units)
  if (id === undefined) return undefined
  if (w.code === 'plan.overcut') {
    const [facePlane, name, before] = [p['facePlane'], p['planeName'], p['faceBefore']]
    if (typeof facePlane !== 'string' || typeof name !== 'string' || typeof before !== 'string')
      return undefined
    return {
      label: f.facePlane(name),
      kind: 'facePlane',
      edits: [{ facePlane, before }],
      tip: f.facePlaneTip,
    }
  }
  if (w.code === 'plan.machine' && w.rule === 'spindleRange') {
    const value = p['spindleSpeed']
    const min = p['min']
    const max = p['max']
    if (typeof value !== 'number' || typeof max !== 'number' || typeof min !== 'number')
      return undefined
    const q = feedQuantity('spindleSpeed', value > max ? max : min, units)
    if (q === undefined) return undefined
    // an own-tool pass's finding names its field `passes.<type>.spindleSpeed` (ownerFindings)
    const pass = /^passes\.([a-z]+)\.spindleSpeed$/.exec(w.field ?? '')?.[1]
    if (w.field !== 'spindleSpeed' && pass === undefined) return undefined
    return {
      label: f.spindle(q.source),
      kind: 'spindle',
      edits: [
        {
          planOperationId: id,
          overrides: { spindleSpeed: q.source },
          ...(pass === undefined ? {} : { passType: pass }),
        },
      ],
    }
  }
  if (w.code === 'feeds.rubbing' && w.rule === 'finishRubbing') {
    // DF1010: in metal the finishing pass's own speed; the roughing keeps its spindle torque
    const finish = p['finishSpindleSpeed']
    if (typeof finish === 'number') {
      const own = feedQuantity('spindleSpeed', finish, units)
      if (own === undefined) return undefined
      return {
        label: f.spindle(own.source),
        kind: 'spindle',
        edits: [
          { planOperationId: id, overrides: { spindleSpeed: own.source }, passType: 'walls' },
        ],
      }
    }
    const rpm = p['spindleSpeedForMinimum']
    // DF862: an own-tool pass's finding (a roughing pass's) edits that pass, never the cutting
    // pass; the operation's auto mode is the cutting pass's, so it is asked of the plain field only
    const pass = /^passes\.([a-z]+)\.spindleSpeed$/.exec(w.field ?? '')?.[1]
    const op = ops?.find((o) => o.id === id)
    if (typeof rpm !== 'number' || (pass === undefined && op?.auto !== 'on')) return undefined
    const q = feedQuantity('spindleSpeed', rpm, units)
    if (q === undefined) return undefined
    return {
      label: f.spindle(q.source),
      kind: 'spindle',
      edits: [
        {
          planOperationId: id,
          overrides: { spindleSpeed: q.source },
          locks: { spindleSpeed: true },
          ...(pass === undefined ? {} : { passType: pass }),
        },
      ],
    }
  }
  if (w.code === 'feeds.rubbing' && w.field === 'feedRate') {
    const feed = ops?.find((o) => o.id === id)?.feeds.feedRate
    const rec = feed?.recommended
    if (feed === undefined || feed === null || rec === null || rec === undefined) return undefined
    if (rec.value <= feed.value) return undefined
    const q = feedQuantity('feedRate', rec.value, units)
    if (q === undefined) return undefined
    return {
      label: f.feed,
      kind: 'feed',
      edits: [{ planOperationId: id, overrides: { feedRate: q.source } }],
    }
  }
  if (w.code === 'plan.roughSuggestion') {
    const tool = p['tool']
    if (typeof tool !== 'string') return undefined
    return {
      label: f.rough,
      kind: 'rough',
      edits: [{ planOperationId: id, passes: [{ type: 'rough', tool }] }],
    }
  }
  if (w.code === 'plan.check' && (w.rule === 'pairFaster' || w.rule === 'pairSlower')) {
    // DF1159: docs/plans/proposal-optimal-paths.md#checked-by-generated-time-df1159
    const overrides: { stepdown?: string; stepover?: string; feedRate?: string } = {}
    for (const field of ['stepdown', 'stepover', 'feedRate'] as const) {
      const value = p[field]
      const q = typeof value === 'number' ? feedQuantity(field, value, units) : undefined
      if (q !== undefined) overrides[field] = q.source
    }
    const entered = Object.values(overrides)
    if (entered.length === 0) return undefined
    return {
      label: f.pair,
      kind: 'pair',
      tip: entered.join(', '),
      edits: [{ planOperationId: id, overrides }],
    }
  }
  if (w.code === 'plan.check' && w.rule === 'slowStepdown') {
    // DF1143: docs/modes/plan-v0.1.md#a-slow-stepdown-df1143
    const pass = /^passes\.([a-z]+)\.stepdown$/.exec(w.field ?? '')?.[1]
    if (w.field !== 'stepdown' && pass === undefined) return undefined
    const auto = p['stepdown']
    const tip = typeof auto === 'number' ? feedQuantity('stepdown', auto, units)?.source : undefined
    return {
      label: f.stepdown,
      kind: 'stepdown',
      ...(tip === undefined ? {} : { tip }),
      edits: [
        {
          planOperationId: id,
          overrides: { stepdown: null },
          ...(pass === undefined ? {} : { passType: pass }),
        },
      ],
    }
  }
  if (w.code === 'plan.check' && w.rule === 'slopeAdaptive')
    // DF1162: docs/plans/proposal-optimal-paths.md#checked-by-generated-time-df1159
    return {
      label: f.adaptive,
      kind: 'adaptive',
      edits: [
        { planOperationId: id, passes: [{ type: 'clear', params: { clearing: 'adaptive' } }] },
      ],
    }
  if (w.code === 'plan.check' && w.rule === 'regionFaster')
    // TP5: docs/modes/rough-suggestion.md#region-by-region-tp5
    return {
      label: f.region,
      kind: 'region',
      edits: [{ planOperationId: id, passes: [{ type: 'clear', params: { order: 'region' } }] }],
    }
  if (
    (w.code === 'plan.check' && w.rule === 'adaptiveSlower') ||
    w.code === 'plan.adaptiveUnused'
  ) {
    // DF1279: docs/plans/proposal-adaptive-clearing.md#slower-than-the-plain-passes-df1279;
    // DF1325: #slots-that-fall-back-whole-df1325
    const own = w.field === 'passes.rough.clearing' ? 'rough' : p['pass']
    if (own !== 'rough' && own !== 'clear' && own !== 'profile') return undefined
    const depth = p['stepdown']
    const tip = typeof depth === 'number' ? feedQuantity('stepdown', depth, units)?.source : null
    return {
      label: f.plain,
      kind: 'plain',
      ...(tip == null ? {} : { tip: f.plainTip(tip) }),
      edits: [
        {
          planOperationId: id,
          passes: [
            {
              type: own,
              params: { clearing: null },
              feeds: { overrides: { stepdown: null, stepover: null, feedRate: null } },
            },
          ],
        },
      ],
    }
  }
  if (w.code === 'plan.check' && w.rule === 'cutIntoMaterial') {
    // DF1169: a chamfer beside a slope left in steps: the slope's finish, with the library's tool
    const [slope, tool] = [p['stepsOf'], p['stepsTool']]
    if (typeof slope === 'string')
      return typeof tool !== 'string'
        ? undefined
        : {
            label: slopeLabel(p['stepsPass']),
            kind: 'slope',
            tip: tool,
            edits: [{ planOperationId: slope, passes: [{ type: 'slope', enabled: true }] }],
          }
    // DF891 PM2: the least margin that clears it, on the sides the core found
    const margin = p['fixMargin']
    const sides = p['fixSides']
    if (typeof margin !== 'number' || typeof sides !== 'string') return undefined
    const q = strategyQuantity('margin', margin, units)
    if (q === undefined) return undefined
    const names = sides
      .split(',')
      .map((x) => f.marginSides[x as MarginSide] ?? x)
      .join(', ')
    return {
      label: f.margin,
      kind: 'margin',
      tip: f.marginTip(q.source, names),
      edits: [
        {
          planOperationId: id,
          passes: [{ type: 'slope', params: { margin: q.source, marginSides: sides } }],
        },
      ],
    }
  }
  if (w.code === 'plan.facingFinish') {
    // DF988, DF1002: docs/modes/plan-v0.1.md#the-floor-levels-own-pattern-df1002
    const finish = p['finish']
    if (typeof finish !== 'number') return undefined
    const source = feedQuantity('stepover', finish, units)?.source
    if (source === undefined) return undefined
    return {
      label: f.face,
      kind: 'face',
      tip: f.faceTip(source),
      edits: [
        {
          planOperationId: id,
          passes: [
            {
              type: 'floor',
              enabled: true,
              params: { floorPattern: 'oneWay' },
              feeds: { overrides: { stepover: source } },
            },
          ],
        },
      ],
    }
  }
  if (w.code === 'plan.check' && w.rule === 'bevelNoRough')
    return p['canRough'] === 1
      ? {
          label: f.rough,
          kind: 'rough',
          edits: [{ planOperationId: id, passes: [{ type: 'rough', enabled: true }] }],
        }
      : undefined
  if (w.code === 'plan.check' && w.rule === 'slopeSteps')
    // DF1635: `match` (the V-bit to add): no library tool fits, and a pass without one cuts nothing
    return p['match'] !== undefined
      ? undefined
      : {
          label: slopeLabel(p['pass']),
          kind: 'slope',
          ...(typeof p['tool'] === 'string' ? { tip: p['tool'] } : {}),
          edits: [{ planOperationId: id, passes: [{ type: 'slope', enabled: true }] }],
        }
  return undefined
}

/** DF1641: the slope finish is added, or the one there switched on or given its tool. */
function slopeLabel(pass: unknown): string {
  const f = planMessages.warnings.fixes
  return pass === 'on' ? f.slopeTool : pass === 'off' ? f.slopeOn : f.slope
}

/**
 * DF1236: the least heights an uneven raw top asks for, rounded up to 0.1 mm or 0.01 in; the
 * clearance height only where it would not stay above the retract height.
 * Doc: docs/modes/z-reference.md#findings-on-a-raw-uneven-top-df1235-df1236
 */
function heightsFix(
  p: Readonly<Record<string, unknown>>,
  units: UnitSystem,
): FindingFix | undefined {
  const [setupId, needed, clearance] = [p['setupId'], p['needed'], p['clearanceHeight']]
  if (typeof setupId !== 'string' || typeof needed !== 'number' || typeof clearance !== 'number')
    return undefined
  // whole steps: 15 tenths of a millimetre, 6 hundredths of an inch
  const [per, size, unit] = units === 'inch' ? [100, 25.4, 'in'] : [10, 1, 'mm']
  const steps = Math.ceil((needed / size) * per - 1e-6)
  const text = (n: number) => `${n / per} ${unit}`
  const above = (clearance / size) * per > steps + 1e-6 ? undefined : text(steps + 1)
  return {
    label: f.heights(text(steps)),
    kind: 'heights',
    tip: f.heightsTip(text(steps), above),
    edits: [
      {
        setupId,
        retractHeight: text(steps),
        ...(above === undefined ? {} : { clearanceHeight: above }),
      },
    ],
  }
}

/**
 * The fix of a group's members: their edits together when every member has a fix of one kind
 * (the label is the first's: a spindle clamp names the limit, which the members share when the
 * group is one cause; else none).
 */
export function groupFix(fixes: readonly (FindingFix | undefined)[]): FindingFix | undefined {
  const first = fixes[0]
  if (first === undefined) return undefined
  if (fixes.some((x) => x === undefined || x.kind !== first.kind || x.label !== first.label))
    return undefined
  const seen = new Set<string>()
  const edits = fixes
    .flatMap((x) => x!.edits)
    .filter((e) => {
      const key = JSON.stringify(e)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  return { ...first, edits }
}

/**
 * Hardening DF653 (QoL 2026-12-12 Q1): the fix of `w` for every operation of the plan with the
 * same finding (same code and rule: one cause) and the same fix (kind and label, as `groupFix`),
 * for "All 6" beside the operation's own fix. Undefined unless `w` has a fix and the fix reaches
 * two or more operations; `operations` counts the distinct operations it edits.
 * Doc: docs/conventions/ui.md#warnings-and-dfm
 */
export function fixForAll(
  w: PlanWarning,
  warnings: readonly PlanWarning[],
  ops: readonly PlanOperationView[] | undefined,
  units: UnitSystem,
): { readonly fix: FindingFix; readonly operations: number } | undefined {
  const own = findingFix(w, ops, units)
  if (own === undefined) return undefined
  const fixes = warnings
    .filter((x) => x.code === w.code && x.rule === w.rule && x.planOperationId !== undefined)
    .map((x) => findingFix(x, ops, units))
    .filter((x): x is FindingFix => x?.kind === own.kind && x.label === own.label)
  const fix = groupFix(fixes)
  if (fix === undefined) return undefined
  const operations = new Set(
    fix.edits.flatMap((e) => ('planOperationId' in e ? [e.planOperationId] : [])),
  ).size
  return operations < 2 ? undefined : { fix, operations }
}

/** DF653: where "Cap preset in library" leads: the tool's library item, its preset, the field. */
export interface PresetCapTarget {
  readonly itemId: string
  readonly preset: string
  readonly field: 'spindleSpeed'
}

/**
 * Hardening DF653 (QoL 2026-12-12 Q1): where "Cap preset in library" leads for a `spindleRange`
 * finding above the machine's maximum whose speed comes from the cutting pass's library preset
 * (not an entered value, not the calculator). Undefined otherwise: the fix on the operation is
 * then the only cure.
 * Doc: docs/conventions/ui.md#warnings-and-dfm
 */
export function presetCapTarget(
  w: PlanWarning,
  op: PlanOperationView | undefined,
): PresetCapTarget | undefined {
  if (w.code !== 'plan.machine' || w.rule !== 'spindleRange' || w.field !== 'spindleSpeed')
    return undefined
  const speed = op?.feeds.spindleSpeed
  if (op?.tool == null || op.presetName == null || speed?.source !== 'preset') return undefined
  const max = (w.params as Readonly<Record<string, unknown>>)['max']
  // a speed under the machine's minimum is no preset to cap
  if (typeof max !== 'number' || speed.value <= max) return undefined
  return { itemId: op.tool.libraryItemId, preset: op.presetName, field: 'spindleSpeed' }
}

/**
 * Hardening DF541 (UX audit 3 H4b): the new tool that cures a `plan.toolUnresolved`
 * `noFittingTool` finding short of a depth (flute or stickout): the closest tool's type and Ø with
 * a flute of at least the depth needed, rounded up to 5 mm (¼″), the common catalogue steps, and
 * an overall length that keeps three shank Ø in the collet (10 mm more, at least the closest
 * tool's). Undefined for other findings.
 * Doc: docs/modes/plan-v0.2.md#tool-resolution-from-the-design-tool-field
 */
export function longerToolPrefill(
  w: PlanWarning,
  units: UnitSystem,
): { readonly prefill: ToolPrefill; readonly flute: string } | undefined {
  if (w.code !== 'plan.toolUnresolved' || w.rule !== 'noFittingTool') return undefined
  const p = w.params as Readonly<Record<string, unknown>>
  const [needed, type, d, oal] = [
    p['needed'],
    p['closestType'],
    p['closestDiameter'],
    p['closestOverallLength'],
  ]
  if (
    typeof needed !== 'number' ||
    typeof type !== 'string' ||
    typeof d !== 'number' ||
    typeof oal !== 'number'
  )
    return undefined
  const mm = units === 'mm'
  const step = mm ? 5 : 6.35
  const up = (v: number) => Math.ceil(v / step - 1e-9) * step
  const flute = up(needed)
  const overall = Math.max(oal, up(flute + 3 * d + 10))
  const text = (v: number) => (mm ? String(Math.round(v)) : String(Math.round((v / 25.4) * 4) / 4))
  const dText = mm
    ? String(Math.round(d * 1000) / 1000)
    : String(Math.round((d / 25.4) * 10000) / 10000)
  return {
    flute: `${text(flute)} ${mm ? 'mm' : 'in'}`,
    prefill: {
      type: type as ToolPrefill['type'],
      diameter: qdto('length', dText, units),
      fluteLength: qdto('length', text(flute), units),
      overallLength: qdto('length', text(overall), units),
    },
  }
}

/**
 * DF642 (UX audit 2026-12-12 H2): New tool… of a plan operation preset to the tool type that
 * cuts it: a fillet's corner rounding end mill of its radius (`roundingToolPrefill`), a
 * chamfer's chamfer mill of its angle; undefined for other operations (the form's defaults by
 * kind). `designOperationIds` are the plan operation's; the first one speaks for its group.
 * Doc: docs/conventions/ui.md#edge-break-inspector-eb2
 */
export function newToolPrefill(
  part: Pick<PartDTO, 'operations'>,
  designOperationIds: readonly string[],
  units: UnitSystem,
): ToolPrefill | undefined {
  const op = part.operations.find((o) => o.id === designOperationIds[0])
  if (op?.kind !== 'chamfer') return undefined
  if (op.radius !== undefined) {
    const r = quantityOf(op.radius)?.canonical
    return r === undefined ? undefined : roundingToolPrefill(r, units)
  }
  return {
    type: 'chamferMill',
    diameter: qdto('length', units === 'mm' ? '12' : '1/2', units),
    angle: op.angle as NonNullable<ToolPrefill['angle']>,
  }
}
