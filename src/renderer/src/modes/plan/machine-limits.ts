// The plan machine's limits as the Plan inspector uses them: the adapted-preset tooltips (DF139)
// and the value fields' adjust-step caps (docs/conventions/inspector-layout.md#field-step-model-df104
// rule 5). Doc: docs/architecture/feeds-speeds.md#recommended-presets-on-the-plan-machine-hardening-df139
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { ProjectDoc } from '../../../../core/project/document'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { stockStepScale, type StepScale } from '../../ui'
import { quantityOf } from '../design/model'
import type { AdaptLimits } from './AdaptedFeeds'
import { planPart } from './model'
import { machineValues } from './snapshot-values'

const num = (d: QuantityDTO | undefined) => (d === undefined ? undefined : quantityOf(d)?.canonical)

/** The plan machine's limits for the adapted-preset tooltips (DF139). */
export function adaptLimits(plan: PlanDTO): AdaptLimits {
  const m = machineValues(plan)
  const x = num(m?.maxFeedRate.x)
  const y = num(m?.maxFeedRate.y)
  const entries = {
    minSpeed: num(m?.spindle.minSpeed),
    maxSpeed: num(m?.spindle.maxSpeed),
    maxFeedXY: x === undefined || y === undefined ? undefined : Math.min(x, y),
    maxFeedZ: num(m?.maxFeedRate.z),
    power: num(m?.spindle.power),
  }
  return Object.fromEntries(
    Object.entries(entries).filter(([, v]) => v !== undefined),
  ) as AdaptLimits
}

/** The plan part's stock and its machine's max XY feed and spindle speed (step caps). */
export function planStepScale(doc: ProjectDoc, plan: PlanDTO): StepScale | undefined {
  const m = machineValues(plan)
  const x = num(m?.maxFeedRate.x)
  const y = num(m?.maxFeedRate.y)
  const maxRpm = num(m?.spindle.maxSpeed)
  return stockStepScale(planPart(doc, plan).loaded?.stock, {
    ...(x === undefined || y === undefined ? {} : { maxFeed: Math.max(x, y) }),
    ...(maxRpm === undefined ? {} : { maxRpm }),
  })
}
