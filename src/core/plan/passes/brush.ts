/**
 * The `brush` pass of a brushed surface finish: its params from the stored ones and the bristles,
 * its feeds (no calculator: a brush cuts no chip) and its checks.
 * Doc: docs/modes/surface-finish.md#brushed
 */
import type { MaterialClass } from '../../library/item'
import type { Tool } from '../../library/tool'
import { Quantity } from '../../quantity/quantity'
import type { QuantityDTO } from '../../quantity/quantity.dto'
import {
  brushForce,
  HIGH_FORCE,
  PRESS_DEFAULT_LEAST,
  PRESS_LEAST,
  pressDefault,
  pressMost,
  stripPresses,
} from '../../toolpath/brush'
import type { DecorStrategy } from '../../toolpath/decorative'
import type { ToolpathTool } from '../../toolpath/model'
import type { StrategyDTO } from '../plan.dto'
import type { DecorIssue } from './decor'

/** A brush's feed and plunge rate (mm/min) until the user enters some; the plunge is in air. */
export const BRUSH_FEED = 2000
export const BRUSH_PLUNGE = 600

const canonical = (dto: QuantityDTO | undefined): number | undefined =>
  dto === undefined
    ? undefined
    : Quantity.fromDTO(dto)
        .ok()
        .mapOr<number | undefined>(undefined, (q) => q.canonical)

/** The resolved params: the press is `depthMax`, the rows' spacing `pitch`. */
export function resolveBrush(
  s: StrategyDTO,
  tool: ToolpathTool,
): DecorStrategy & { readonly boundaryOffset: number } {
  const length = tool.fluteLength
  const strip = s.testStrip === 'on' ? stripPresses(length) : undefined
  return {
    pattern: 'brush',
    depthMax:
      strip === undefined ? (canonical(s.press) ?? pressDefault(length)) : Math.max(...strip),
    depthMin: 1,
    pitch: canonical(s.spacing) ?? tool.diameter / 2,
    angle: canonical(s.angle) ?? 0,
    ...(s.pattern === 'zigzag' ? { bothWays: true as const } : {}),
    ...(strip === undefined ? {} : { strip }),
    seed: 0,
    boundaryOffset: 0,
  }
}

/** The params as `plan.operation.list` shows them, under the names they are entered by. */
export function brushStrategyView(r: DecorStrategy): Record<string, number | string> {
  return {
    press: r.depthMax,
    spacing: r.pitch,
    pattern: r.bothWays === true ? 'zigzag' : 'oneWay',
    angle: r.angle,
    testStrip: r.strip === undefined ? 'off' : 'on',
    ...(r.strip === undefined ? {} : { presses: r.strip.map((p) => +p.toFixed(2)).join(',') }),
  }
}

const fmt = (n: number) => +n.toFixed(2)

/**
 * The checks of a brush pass whose tool is a brush (rules `brushPress`, `brushPressLow`,
 * `brushSpacing`, `brushGap`, `brushThin`, `brushForce`, `brushWire`, `brushSpeed`, `brushStrip`).
 */
export function brushIssues(
  r: DecorStrategy,
  brush: Tool,
  at: {
    /** The material under the face (mm), where the brush runs out beside the part. */
    readonly below: number | undefined
    readonly materialClass: MaterialClass
    /** Entered; 0: off. */
    readonly spindleSpeed: number
  },
): DecorIssue[] {
  const out: DecorIssue[] = []
  const length = brush.fluteLength.canonical
  const diameter = brush.diameter.canonical
  const press = r.depthMax
  const most = pressMost(length)
  if (r.strip !== undefined)
    out.push({
      field: 'testStrip',
      rule: 'brushStrip',
      severity: 'info',
      message: `only the test strip is brushed: ${r.strip.map((p) => `${fmt(p)} mm`).join(', ')}`,
      params: { rows: r.strip.length, from: r.strip[0]!, to: r.strip.at(-1)! },
    })
  else if (press < PRESS_LEAST - 1e-9 || press > most + 1e-9)
    out.push({
      field: 'press',
      rule: 'brushPress',
      severity: 'error',
      message: `press ${fmt(press)} mm: bristles ${fmt(length)} mm long take ${PRESS_LEAST} to ${fmt(most)} mm`,
      params: { press, min: PRESS_LEAST, max: most, length },
    })
  else if (press < PRESS_DEFAULT_LEAST - 1e-9)
    out.push({
      field: 'press',
      rule: 'brushPressLow',
      severity: 'info',
      message: `press ${fmt(press)} mm: a tilted brush or uneven bristles may leave gaps under ${PRESS_DEFAULT_LEAST} mm`,
      params: { press, min: PRESS_DEFAULT_LEAST },
    })
  if (r.pitch < 0.02 * diameter - 1e-9)
    out.push({
      field: 'spacing',
      rule: 'brushSpacing',
      severity: 'error',
      message: `spacing ${fmt(r.pitch)} mm is under 2 % of the brush Ø`,
      params: { spacing: r.pitch, min: 0.02 * diameter },
    })
  else if (r.pitch > diameter + 1e-9)
    out.push({
      field: 'spacing',
      rule: 'brushGap',
      severity: 'warning',
      message: `spacing ${fmt(r.pitch)} mm is wider than the brush (${fmt(diameter)} mm): bare bands stay between the rows`,
      params: { spacing: r.pitch, diameter },
    })
  if (at.below !== undefined && at.below < press + 1 - 1e-9)
    out.push({
      field: 'press',
      rule: 'brushThin',
      severity: 'warning',
      message: `past the edge the bristles hang ${fmt(press)} mm below the face, over ${fmt(at.below)} mm of material: they brush what lies under the part`,
      params: { press, below: at.below },
    })
  const force = brushForce({
    diameter,
    length,
    wire: brush.wire.unwrapOr(undefined as never),
    wireDiameter: brush.wireDiameter.mapOr(undefined as never, (q) => q.canonical),
  })
  if (force.to > HIGH_FORCE)
    out.push({
      field: 'press',
      rule: 'brushForce',
      severity: 'warning',
      message: `the bristles may push with up to ${Math.round(force.to / 10) * 10} N: a light machine or a light hold may give way`,
      params: { from: force.from, to: force.to, high: HIGH_FORCE },
    })
  if (brush.wire.mapOr(false, (w) => w === 'carbonSteel') && at.materialClass === 'aluminum')
    out.push({
      field: 'tool',
      rule: 'brushWire',
      severity: 'warning',
      message: 'carbon steel wire leaves specks that rust on aluminium: take stainless',
      params: { wire: 'carbonSteel' },
    })
  if (at.spindleSpeed > 0) {
    const max = brush.maxSpeed.mapOr(undefined as number | undefined, (q) => q.canonical)
    if (max === undefined || at.spindleSpeed > max + 1e-9)
      out.push({
        field: 'spindleSpeed',
        rule: 'brushSpeed',
        severity: 'error',
        message:
          max === undefined
            ? 'the brush has no max speed: enter it in the library before turning it'
            : `${Math.round(at.spindleSpeed)} rpm is over the brush's max speed, ${Math.round(max)} rpm`,
        params: { spindleSpeed: at.spindleSpeed, ...(max === undefined ? {} : { max }) },
      })
  }
  return out
}
