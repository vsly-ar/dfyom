/**
 * DF280: the slope finish of a sloped floor (pass type `slope`, machined as `<op>_slope` with the
 * decorative passes' machinery): its defaults, tool rules and checks, and its automatic tool.
 * Doc: docs/modes/sloped-floor.md#tool-rules-slopetool
 */
import type { Part } from '../../design/operation'
import type { LibraryItem } from '../../library/library-item'
import { Tool } from '../../library/tool'
import type { DecorStrategy } from '../../toolpath/decorative'
import type { Toolpath, ToolpathTool, ToolpathToolType } from '../../toolpath/model'
import type { MarginSide } from '../../toolpath/slope-finish'
import type { PlanWarning } from '../checks'
import type { PlanOperationInput } from '../inputs'
import type { PlanDTO } from '../plan.dto'
import type { DecorIssue } from './decor'

/** The tool types the slope finish takes: ball contact, or a flank on the slope. */
export const SLOPE_TOOLS: readonly ToolpathToolType[] = [
  'ballEndMill',
  'taperedBallEndMill',
  'chamferMill',
  'bullNoseEndMill',
]

/** The slope finish's default scallop, normal to the slope (mm). */
export const SLOPE_SCALLOP = 0.02
/** The stock the stepped roughing leaves on the slope for the finish (normal, mm). */
export const SLOPE_LEAVE = 0.2

const fmt = (n: number) => +n.toFixed(3)

const word = (t: ToolpathToolType): string =>
  ({
    flatEndMill: 'flat end mill',
    bullNoseEndMill: 'bull nose',
    ballEndMill: 'ball',
    drill: 'drill',
    chamferMill: 'V-bit',
    cornerRoundingMill: 'corner rounding end mill',
    brush: 'brush',
    taperedBallEndMill: 'tapered ball',
  })[t]

/** DF280: how far a V-bit's or taper's flank may miss the slope and still count as a match (°). */
export const FLANK_MATCH = 1

/**
 * DF280: the flank slope of a tool's cone (degrees from horizontal): a V-bit's 90° − half its
 * included angle, a tapered ball's 90° − its taper per side; undefined without a cone.
 */
export function flankSlope(
  tool: Pick<ToolpathTool, 'type' | 'angle' | 'taperAngle'>,
): number | undefined {
  if (tool.type === 'chamferMill') return 90 - (tool.angle ?? 90) / 2
  if (tool.type === 'taperedBallEndMill' && tool.taperAngle !== undefined)
    return 90 - tool.taperAngle
  return undefined
}

/**
 * DF280: the slope finish's checks: a tool type it doesn't take (`slopeTool`, error: a flat end
 * mill leaves steps); a V-bit whose flank misses the slope by more than `FLANK_MATCH`
 * (`slopeFlank`, warning, with the V-bit angle that matches). A tapered ball cuts with its ball
 * below its flank's slope, so it is only checked on a steeper slope.
 * Doc: docs/modes/sloped-floor.md#tool-rules-slopetool
 */
export function slopeIssues(
  r: DecorStrategy,
  tool: ToolpathTool,
  slopeAngle: number | undefined,
): DecorIssue[] {
  const out: DecorIssue[] = []
  const allowed = SLOPE_TOOLS
  if (!allowed.includes(tool.type))
    out.push({
      field: 'tool',
      rule: 'slopeTool',
      severity: 'error',
      message: `a ${word(tool.type)} leaves steps on a slope: the slope finish takes ${allowed.map(word).join(', ')}`,
      params: { toolType: tool.type, allowed: allowed.join(',') },
    })
  const flank = flankSlope(tool)
  if (
    slopeAngle !== undefined &&
    flank !== undefined &&
    (tool.type === 'chamferMill' || slopeAngle > flank) &&
    Math.abs(flank - slopeAngle) > FLANK_MATCH
  )
    out.push({
      field: 'tool',
      rule: 'slopeFlank',
      severity: 'warning',
      message: `the flank (${fmt(flank)}°) misses the ${fmt(slopeAngle)}° slope: tip marks close together; a ${fmt(180 - 2 * slopeAngle)}° V-bit matches`,
      params: { flank, slope: slopeAngle, match: 180 - 2 * slopeAngle },
    })
  if (r.scallop !== undefined && r.scallop <= 0)
    out.push({
      field: 'scallop',
      rule: 'decorPitch',
      severity: 'error',
      message: 'the scallop must be more than 0',
      params: { scallop: r.scallop },
    })
  // DF891: a pass margin can't be negative; one that applies leaves a strip (an info note)
  const margin = r.margin ?? 0
  const sides = r.marginSides ?? []
  if (margin < 0)
    out.push({
      field: 'margin',
      rule: 'nonNegative',
      severity: 'error',
      message: 'the margin must be 0 or more',
      params: { margin },
    })
  else if (margin > 0 && sides.length > 0)
    out.push({
      field: 'margin',
      rule: 'slopeMargin',
      severity: 'info',
      message: `slope left short: ${fmt(margin)} mm at ${sides.map((x) => SIDE_NAMES[x]).join(', ')}; a later operation must cut what it leaves there`,
      params: { margin, sides: sides.join(',') },
    })
  return out
}

/**
 * DF904: the note of a slope finish that takes the clearing's steps in layers before its
 * finishing rows (info `slopeLayers`, params `layers`): its current toolpath says how many.
 * Doc: docs/modes/sloped-floor.md#taking-the-steps-df904
 */
export function slopeLayerFindings(
  inputs: readonly PlanOperationInput[],
  current: (input: PlanOperationInput) => Toolpath | undefined,
): PlanWarning[] {
  return inputs.flatMap((input): PlanWarning[] => {
    if (input.decor?.type !== 'slope') return []
    const layers = current(input)?.slopeLayers ?? 0
    if (layers === 0) return []
    return [
      {
        code: 'plan.check',
        severity: 'info',
        message: `the slope finish takes the clearing’s steps in ${layers} more ${layers === 1 ? 'pass' : 'passes'} before its finish, each at most its cone can take`,
        planOperationId: input.planOperationId,
        rule: 'slopeLayers',
        params: { layers },
      },
    ]
  })
}

/** DF891: a margin side's name, as the face sees it (Left, Right, Front, Back). */
export const SIDE_NAMES: Readonly<Record<MarginSide, string>> = {
  uMin: 'left',
  uMax: 'right',
  vMin: 'front',
  vMax: 'back',
}

/** DF1169: a ball up to half the region's narrowest side (1.5 × a third) where none is smaller. */
export const WIDEST_FALLBACK = 1.5

/**
 * DF280: the library tool a new slope finish gets on a `slopeAngle`° slope: a V-bit (then a
 * tapered ball) whose flank matches within `FLANK_MATCH`, the largest; else the largest ball or
 * tapered ball no wider than `widest` (a third of the region's narrowest side); else (DF1169) the
 * smallest one up to `WIDEST_FALLBACK` × it; else none.
 * Doc: docs/modes/sloped-floor.md#tool-rules-slopetool
 */
export function slopeTool(
  slopeAngle: number,
  widest: number,
  library: readonly LibraryItem[],
): LibraryItem | undefined {
  const tools = library
    .filter((i) => i.values instanceof Tool)
    .map((i) => ({ i, t: i.values as Tool }))
  const by = (a: (typeof tools)[number], b: (typeof tools)[number]) =>
    b.t.diameter.canonical - a.t.diameter.canonical || a.i.id.localeCompare(b.i.id)
  const flank = tools
    .filter(({ t }) => {
      const f = flankSlope({
        type: t.type,
        ...(t.type === 'chamferMill' ? { angle: t.angle.mapOr(90, (q) => q.canonical) } : {}),
        ...(t.type === 'taperedBallEndMill'
          ? { taperAngle: t.taperAngle.mapOr(0, (q) => q.canonical) }
          : {}),
      })
      return f !== undefined && Math.abs(f - slopeAngle) <= FLANK_MATCH
    })
    .sort((a, b) => (a.t.type === b.t.type ? by(a, b) : a.t.type === 'chamferMill' ? -1 : 1))
  if (flank[0] !== undefined) return flank[0].i
  const balls = tools
    .filter(({ t }) => t.type === 'ballEndMill' || t.type === 'taperedBallEndMill')
    .sort(by)
  const upTo = (d: number) => balls.filter(({ t }) => t.diameter.canonical <= d + 1e-9)
  return (upTo(widest)[0] ?? upTo(widest * WIDEST_FALLBACK).at(-1))?.i
}

/**
 * DF1635: `slopeSteps` findings with what a slope finish there needs, from the stored plan and the
 * library: `tool` that fits, else the `widest` ball and the `match`ing V-bit angle to add; `pass`:
 * a slope finish is there already, `on` but without a tool, or `off`.
 * Doc: docs/modes/sloped-floor.md#a-slope-finish-without-a-tool-df1635
 */
export function slopeStepsTools(
  findings: readonly PlanWarning[],
  plan: Pick<PlanDTO, 'setups' | 'snapshots'>,
  part: Pick<Part, 'planes' | 'operations'>,
  library: readonly LibraryItem[],
): PlanWarning[] {
  return findings.map((f) => {
    if (f.code !== 'plan.check' || f.rule !== 'slopeSteps') return f
    const op = plan.setups.flatMap((s) => s.operations).find((o) => o.id === f.planOperationId)
    const tilt = slopeOf(
      part,
      part.operations.find((o) => o.id === op?.designOperationIds[0]),
    )
    if (op === undefined || tilt === undefined) return f
    const target = op.tileOf ?? op.id
    const pass = plan.setups
      .flatMap((s) => s.passes)
      .find((p) => p.type === 'slope' && p.targets.some((t) => t.op === target))
    // a pass that is off may have its tool already
    const own = plan.snapshots.find((x) => x.id === pass?.tool)?.values.name
    const tool = own ?? slopeTool(tilt.angle, tilt.widest, library)?.values.name
    const widest = Math.floor(tilt.widest * WIDEST_FALLBACK * 10 + 1e-6) / 10
    const match = +(180 - 2 * tilt.angle).toFixed(1)
    const needs = `a ball end mill${Number.isFinite(widest) ? ` up to Ø ${widest} mm` : ''} or a ${match}° V-bit`
    const does =
      tool === undefined
        ? `no library tool fits a slope finish: add ${needs}`
        : pass === undefined
          ? 'add a slope pass'
          : pass.enabled
            ? `choose its tool, ${tool} fits`
            : 'switch its slope pass on'
    return {
      ...f,
      ...(pass?.enabled === true ? { field: 'passes.slope.tool' } : {}),
      message: `the slope keeps the clearing’s steps${pass?.enabled === true ? ' (its slope pass has no tool and cuts nothing)' : ''}: ${does}`,
      params: {
        ...f.params,
        ...(pass === undefined ? {} : { pass: pass.enabled ? 'on' : 'off' }),
        ...(tool === undefined
          ? { match, ...(Number.isFinite(widest) ? { widest } : {}) }
          : { tool }),
      },
    }
  })
}

/**
 * DF280: a sloped floor's angle (degrees) and the widest Ø its automatic slope tool may have (a
 * third of a rectangle's or circle's narrowest side; unbounded otherwise); undefined for a flat
 * floor or another kind.
 */
export function slopeOf(
  part: Pick<Part, 'planes'>,
  op: Part['operations'][number] | undefined,
): { readonly angle: number; readonly widest: number } | undefined {
  if ((op?.kind !== 'pocket' && op?.kind !== 'facing') || op.slope === undefined) return undefined
  const plane = part.planes?.find((p) => p.id === op.slope)
  if (plane === undefined) return undefined
  const shape = op.kind === 'pocket' ? op.shape : undefined
  const narrow =
    shape?.kind === 'rectangle'
      ? Math.min(shape.length.canonical, shape.width.canonical)
      : shape?.kind === 'circle'
        ? shape.diameter.canonical
        : Infinity
  return { angle: plane.angle.canonical, widest: narrow / 3 }
}
