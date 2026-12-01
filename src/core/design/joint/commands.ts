/**
 * `design.joint.set` (DF185): the layer joint kind's arguments, one folded tool for add and
 * update (the tools/list budget): without `featureId` it adds, with it it updates. A new joint's
 * outline is the part's cut-out profile and its face the outline's (ridge) or the opposite one
 * (groove). Doc: docs/modes/layer-joints.md#agent-api
 */
import { z } from 'zod'
import { None, Some } from '../../../shared/result'
import { Src } from '../commands'
import { featureKindCommands, type FeatureCommandSpec } from '../feature-commands'
import { OperationIdSchema } from '../part.dto'
import { defaultOutline, JOINT_SIDES, jointDefaultOn, jointSpec, type Joint } from './joint'

const params = {
  side: z.enum(JOINT_SIDES),
  // the outline's and inner's meaning is in the primer (tools/list budget)
  outline: OperationIdSchema,
  inner: OperationIdSchema.nullable(),
  width: Src,
  angle: Src,
  flat: Src,
  clearance: Src,
}

type Args = Partial<z.output<z.ZodObject<typeof params>>>

const spec: FeatureCommandSpec<typeof params, Joint> = {
  ...jointSpec,
  params,
  required: [],
  folded: {
    summary: 'Add (no featureId) or update a layer joint: V ridge/groove along a wall outline.',
  },
  defaultOn(args, prev, ops, stock) {
    const side = (args['side'] as Joint['side'] | undefined) ?? prev?.side ?? 'ridge'
    // an update keeps its face unless the side or the outline changes
    if (prev !== undefined && side === prev.side && args['outline'] === undefined) return undefined
    const id = (args['outline'] as string | undefined) ?? prev?.outline
    const outline = id === undefined ? defaultOutline(ops) : ops.find((o) => o.id === id)
    return jointDefaultOn(side, outline, ops, stock)
  },
  /** Fields not given keep their previous value (add: the layer-joints.md defaults). */
  build(a: Args, prev, { f, id, name, on, before }): Joint {
    const inner =
      a.inner === undefined ? (prev?.inner ?? None) : a.inner === null ? None : Some(a.inner)
    return {
      id,
      kind: 'joint',
      name,
      on,
      side: a.side ?? prev?.side ?? 'ridge',
      outline: a.outline ?? prev?.outline ?? defaultOutline(before)?.id ?? '',
      inner,
      width: f.pick('width', 'length', a.width, prev?.width, 'jointWidth'),
      angle: f.pick('angle', 'angle', a.angle, prev?.angle, 'jointAngle'),
      flat: f.pick('flat', 'length', a.flat, prev?.flat, 'jointFlat'),
      clearance: f.pick('clearance', 'length', a.clearance, prev?.clearance, 'jointClearance'),
    }
  },
}

export const JOINT_COMMANDS = featureKindCommands(spec).unwrap()
