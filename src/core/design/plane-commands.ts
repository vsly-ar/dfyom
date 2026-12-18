/**
 * `design.plane.set` (stock model SM-10e): one folded tool adds (no `planeId`), updates or removes
 * (`remove: true`) a user plane, a stock face tilted about one of its edges. The record's rules are
 * `planesFromDTO`'s (unique id, 0° < angle < 90°); the part is settled as after any edit, so an
 * operation on the plane that no longer fits (`aboveStockBottom`) refuses the change, and a plane
 * operations stand on cannot be removed (`design.referenced`). DF890: `toward` (the edge it falls
 * toward) sets the opposite `hinge`; the record keeps `hinge` (rule `towardAndHinge` for both).
 * Doc: docs/architecture/stock-model.md#sm-10e-implemented,
 * docs/plans/proposal-plane-placement.md#agent-api
 */
import { z } from 'zod'
import type { Draft } from 'immer'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import { defineCommand, type AnyCommand } from '../commands/define'
import { quantityFromSource } from '../expression/quantity'
import { DIRECTIONS } from '../geometry/face'
import { oppositeEdge, PLANE_HINGES } from '../geometry/plane'
import type { ProjectDoc } from '../project/document'
import { load, settle, shapeEnv, Src } from './commands'
import { fieldContext } from './operation'
import { planesFromDTO } from './plane'
import { PartIdSchema, type UserPlaneDTO } from './part.dto'
import { stockResolver } from './reference-find'

/** A new plane's defaults: the top face tilted 15° about its front edge. */
export const PLANE_DEFAULTS = { face: '+z', hinge: 'vMin', angle: '15°' } as const

const nextPlaneId = (planes: readonly UserPlaneDTO[]): string => {
  let max = 0
  for (const p of planes) max = Math.max(max, Number(p.id.slice('plane'.length)) || 0)
  return `plane${max + 1}`
}

const unknownPlane = (planeId: string, where: string): AppResult<never> =>
  fail('input.malformed', `plane ${planeId} does not exist`, {
    issues: [{ path: ['planeId'], rule: 'unknownPlane', message: 'no such plane' }],
    where,
  })

const planeSet = defineCommand({
  kind: 'document',
  name: 'design.plane.set',
  summary: 'Add (no planeId), update or remove a plane (3+2: a stock face tilted about an edge).',
  title: (a) =>
    a.remove === true ? 'Remove plane' : a.planeId === undefined ? 'Add plane' : 'Edit plane',
  machine: false,
  args: z.object({
    partId: PartIdSchema,
    planeId: z.string().optional(),
    name: z.string().min(1).max(120).optional(),
    face: z.enum(DIRECTIONS).optional().describe('Base stock face; default +z'),
    hinge: z
      .enum(PLANE_HINGES)
      .optional()
      .describe('Edge it turns about (uMin left, uMax right, vMin front, vMax back)'),
    // DF890: the edge it falls toward, the hinge's opposite (exclusive with hinge)
    toward: z.enum(PLANE_HINGES).optional().describe('Or the edge it falls toward'),
    angle: Src.optional().describe('0°–90° exclusive, into the stock; default 15°'),
    remove: z.literal(true).optional(),
  }),
  result: z.object({ planeId: z.string() }),
  run(draft, args) {
    const where = 'design.plane.set'
    const loaded = load(draft, args.partId, where)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    const before = l.dto.planes ?? []
    const index = args.planeId === undefined ? -1 : before.findIndex((p) => p.id === args.planeId)
    if (args.planeId !== undefined && index < 0) return unknownPlane(args.planeId, where)
    if (args.remove === true && args.planeId === undefined)
      return fail('input.malformed', 'remove needs planeId', {
        issues: [{ path: ['planeId'], rule: 'required', message: 'which plane to remove' }],
        where,
      })
    // DF890: toward names the hinge's opposite edge; both given is ambiguous
    if (args.toward !== undefined && args.hinge !== undefined)
      return fail('input.malformed', 'give toward or hinge, not both', {
        issues: [
          { path: ['toward'], rule: 'towardAndHinge', message: 'toward is the opposite of hinge' },
        ],
        where,
      })
    const hinge = args.toward === undefined ? args.hinge : oppositeEdge(args.toward)
    let next: UserPlaneDTO[]
    let planeId: string
    if (args.remove === true) {
      planeId = args.planeId!
      next = before.filter((p) => p.id !== planeId)
    } else {
      const prev = index < 0 ? undefined : before[index]
      planeId = prev?.id ?? nextPlaneId(before)
      let angle = prev?.angle
      if (args.angle !== undefined || prev === undefined) {
        const q = quantityFromSource(
          args.angle ?? PLANE_DEFAULTS.angle,
          fieldContext('angle', l.units),
          stockResolver(l),
        )
        if (q.isErr()) return Err(q.unwrapErr().prefixIssues('angle').withContext(where))
        angle = q.unwrap().toDTO() as UserPlaneDTO['angle']
      }
      const plane: UserPlaneDTO = {
        id: planeId,
        name: args.name ?? prev?.name ?? `Plane ${planeId.slice('plane'.length)}`,
        face: args.face ?? prev?.face ?? PLANE_DEFAULTS.face,
        hinge: hinge ?? prev?.hinge ?? PLANE_DEFAULTS.hinge,
        angle: angle!,
      }
      next = index < 0 ? [...before, plane] : before.map((p, i) => (i === index ? plane : p))
    }
    // the record's rules (unique ids, the angle's range), with paths at the args
    const checked = planesFromDTO(next)
    if (checked.isErr())
      return Err(
        checked
          .unwrapErr()
          .withContext(where)
          .mapIssues((i) => ({ ...i, path: i.path.slice(2) })),
      )
    const env = shapeEnv({ ...l, dto: { ...l.dto, planes: next } }, undefined)
    const settled = settle(l.part.operations, l.stock, undefined, false, where, env)
    if (settled.isErr()) return settled
    writePlanes(draft, args.partId, next)
    return Ok({ planeId })
  },
})

function writePlanes(draft: Draft<ProjectDoc>, partId: string, planes: UserPlaneDTO[]): void {
  const part = draft.parts[partId]!
  if (planes.length === 0) delete part.planes
  else part.planes = planes
}

export const PLANE_COMMANDS: readonly AnyCommand[] = [planeSet]
