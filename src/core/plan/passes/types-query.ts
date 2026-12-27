/**
 * `plan.pass.types` (Plan workbench PW4): the pass types with their params per operation kind
 * (each with its description and default, from the strategy schema), which keys a target may
 * override, and whether the type may be shared. Read-only; its result is not in tools/list, so
 * `plan.operation.update { passes: [{ params }] }` lists `params` in one line.
 * Doc: docs/plans/proposal-plan-workbench.md#agent-api
 */
import { z } from 'zod'
import { Ok } from '../../../shared/result'
import { defineQuery } from '../../commands/define'
import { StrategyArgSchema } from '../strategy'
import { isCutType, OVERRIDABLE, PASS_FIELDS, SHAREABLE, typeKeys } from './fields'
import { PASS_TYPES } from './model'
import { SLOPE_LEAVE, SLOPE_SCALLOP } from './slope'

/** SL11: what a param means to one pass type, where the shared text is about others. */
const OWN: Partial<Record<(typeof PASS_TYPES)[number], Readonly<Record<string, string>>>> = {
  slope: {
    scallop: `Target scallop height, normal to the slope; default ${SLOPE_SCALLOP} mm`,
    angle: 'Row direction: 0° across the slope, 90° along it (up and down); default 0°',
    stockAxial: `Stock the clearing leaves on the slope for this pass (normal to it); default ${SLOPE_LEAVE} mm`,
  },
}

const PARAM_SHAPE = StrategyArgSchema.shape as Record<string, z.ZodType>

/** A param's description, with its values when it is a choice. */
function describe(key: string): string {
  const s = PARAM_SHAPE[key]
  const text = s?.description ?? ''
  const values = s === undefined ? undefined : enumValues(s)
  return values === undefined ? text : `${values.join(' | ')}: ${text}`
}

function enumValues(s: z.ZodType): readonly string[] | undefined {
  let t: z.ZodType = s
  // unwrap .nullable().optional()
  for (let i = 0; i < 4; i++) {
    if (t instanceof z.ZodOptional || t instanceof z.ZodNullable) t = t.unwrap() as z.ZodType
  }
  return t instanceof z.ZodEnum ? (t.options as readonly string[]) : undefined
}

export const passTypes = defineQuery({
  name: 'plan.pass.types',
  summary:
    'The pass types: params per operation kind (with defaults), keys a target may override, whether it may be shared.',
  args: z.object({}),
  result: z.object({
    types: z.array(
      z.object({
        type: z.enum(PASS_TYPES),
        cuts: z.boolean().describe('false: walls (finishes after its cutting pass)'),
        shareable: z.boolean(),
        kinds: z.record(z.string(), z.array(z.string())).describe('Operation kind → its params'),
        overridable: z.array(z.string()),
        params: z
          .record(z.string(), z.string())
          .describe('Param → its values and default; lengths and angles as entered, e.g. "3 mm"'),
      }),
    ),
  }),
  run() {
    return Ok({
      types: PASS_TYPES.map((type) => ({
        type,
        cuts: isCutType(type),
        shareable: SHAREABLE[type],
        kinds: Object.fromEntries(
          Object.entries(PASS_FIELDS[type]).map(([k, keys]) => [k, [...(keys ?? [])]]),
        ),
        overridable: [...OVERRIDABLE[type]],
        params: Object.fromEntries(typeKeys(type).map((k) => [k, OWN[type]?.[k] ?? describe(k)])),
      })),
    })
  },
})
