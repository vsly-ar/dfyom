/**
 * The covering finish of a facing (FP1, DF1356; rings FP2, DF1357; outline rings FP3,
 * DF1358): a pattern its floor pass cuts over the whole face
 * down to its size, with the flat end of the tool. This file: which floor patterns cover, their
 * defaults and the checks of their values; what stands around the face is `plan/cover-findings.ts`,
 * the path `toolpath/cover.ts`.
 * Doc: docs/modes/covering-finish.md
 *
 * Pure and headless.
 */
import type { ToolpathTool } from '../../toolpath/model'

/** The floor patterns that cover the face. */
export const COVER_PATTERNS = ['crosshatch', 'rings', 'outlineRings'] as const
export type CoverPattern = (typeof COVER_PATTERNS)[number]

export const isCoverPattern = (p: string | undefined): p is CoverPattern =>
  p !== undefined && (COVER_PATTERNS as readonly string[]).includes(p)

/** The stock the clearing leaves for the pattern: the default, and its range (mm). */
export const COVER_LEAVE = { mm: 0.05, inch: 0.0508 } as const
export const COVER_LEAVE_MIN = 0.02
export const COVER_LEAVE_MAX = 0.3
/** The default stepover, × the tool Ø, and the largest, × its flat Ø. */
export const COVER_STEPOVER = 0.4
export const COVER_STEPOVER_MAX = 0.9
/** A crosshatch's first set (degrees); the second stands square to it. */
export const CROSS_ANGLE = 45
/** The least angle between a crosshatch's two sets (degrees). */
export const CROSS_ANGLE_MIN = 15
/** The farthest the rings' centre may be moved along an axis (mm): the arcs' radii stay exact. */
export const COVER_CENTRE_MAX = 1000
/** Outline rings: how long they stay round, 2 by default (`t^morph` is the outline's part). */
export const COVER_MORPH = 2
export const COVER_MORPH_RANGE = [0.5, 4] as const
/** How far past half a stepover the rows run, for the offsets' tolerance (mm). */
const COVER_ROOM = 0.02

type FlatTool = Pick<ToolpathTool, 'diameter' | 'cornerRadius'>

/** The Ø of the tool's flat end (mm). */
export const flatDiameter = (tool: FlatTool): number =>
  Math.max(0, tool.diameter - 2 * tool.cornerRadius)

/** The stepover a covering pattern gets without one entered (mm). */
export const coverStepover = (tool: FlatTool): number =>
  Math.min(COVER_STEPOVER * tool.diameter, COVER_STEPOVER_MAX * flatDiameter(tool))

/** How far past the face's outline the tool's centre goes (mm). */
export const coverOverrun = (stepover: number): number => stepover / 2 + COVER_ROOM

/** How far past the face's outline the tool cuts (mm): what must be open there. */
export const coverReach = (stepover: number, diameter: number): number =>
  coverOverrun(stepover) + diameter / 2

/** The angle between two row directions (0–90°). */
export function crossAngle(a: number, b: number): number {
  const d = (((a - b) % 180) + 180) % 180
  return Math.min(d, 180 - d)
}

export interface CoverIssue {
  /** The floor pass's field. */
  readonly field: 'stepover' | 'floorAllowance' | 'angle2' | 'floorPattern' | 'centreX' | 'centreY'
  readonly rule: string
  readonly message: string
  readonly params: Readonly<Record<string, string | number>>
}

const fmt = (n: number) => +n.toFixed(3)

/** The checks of a covering pattern's own params on a facing or pocket `depth` deep (errors). */
export function coverIssues(
  r: {
    readonly leave: number
    readonly angle?: number
    readonly angle2?: number
    readonly centreX?: number
    readonly centreY?: number
  },
  depth: number,
): CoverIssue[] {
  const out: CoverIssue[] = []
  const { leave } = r
  const most = Math.min(COVER_LEAVE_MAX, depth)
  if (leave < COVER_LEAVE_MIN - 1e-9 || leave > COVER_LEAVE_MAX + 1e-9)
    out.push({
      field: 'floorAllowance',
      rule: 'coverLeave',
      message: `the leave is ${fmt(leave)} mm; it must be ${COVER_LEAVE_MIN} to ${COVER_LEAVE_MAX} mm`,
      params: { leave, min: COVER_LEAVE_MIN, max: most },
    })
  else if (leave >= depth - 1e-9)
    out.push({
      field: 'floorAllowance',
      rule: 'coverLeave',
      message: `the leave (${fmt(leave)} mm) must be less than the depth of the cut (${fmt(depth)} mm)`,
      params: { leave, min: COVER_LEAVE_MIN, max: most },
    })
  if (r.angle !== undefined && r.angle2 !== undefined) {
    const between = crossAngle(r.angle, r.angle2)
    if (between < CROSS_ANGLE_MIN - 1e-9)
      out.push({
        field: 'angle2',
        rule: 'coverAngles',
        message: `the two sets are ${fmt(between)}° apart; they must be at least ${CROSS_ANGLE_MIN}°`,
        params: { between, min: CROSS_ANGLE_MIN },
      })
  }
  for (const field of ['centreX', 'centreY'] as const)
    if (Math.abs(r[field] ?? 0) > COVER_CENTRE_MAX + 1e-9)
      out.push({
        field,
        rule: 'coverCentre',
        message: `the centre can be moved ${COVER_CENTRE_MAX} mm at most`,
        params: { max: COVER_CENTRE_MAX },
      })
  return out
}

/** Whether `tool` covers a face at `stepover` (an error where it does not). */
export function coverStepoverIssue(stepover: number, tool: FlatTool): CoverIssue | undefined {
  const max = COVER_STEPOVER_MAX * flatDiameter(tool)
  if (!(max > 1e-9))
    return {
      field: 'floorPattern',
      rule: 'coverTool',
      message: 'the pattern needs a tool with a flat end (a flat or bull nose end mill)',
      params: {},
    }
  if (stepover <= max + 1e-9) return undefined
  return {
    field: 'stepover',
    rule: 'coverStepover',
    message: `stepover ${fmt(stepover)} mm is over 90 % of the tool's flat Ø (${fmt(max)} mm): ridges would stay`,
    params: { stepover, max },
  }
}
