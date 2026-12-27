/**
 * `design.split.remake`: the pieces of an old split of a framed part, whose lines were measured
 * from the stock, made anew with every cut where it was in the material: lines, shape lines and
 * dowel holes move by the part's corner in the stock. One undo step.
 * Doc: docs/modes/split-parts.md#old-splits-of-a-framed-part
 */
import { z } from 'zod'
import { Err, fail, Ok, type AppResult } from '../../../shared/result'
import { defineCommand, type AnyCommand } from '../../commands/define'
import { translatePath } from '../../geometry/2d/place'
import type { Region2dPort } from '../../geometry/2d/port'
import type { Vec2 } from '../../geometry/model'
import { NAME_MAX } from '../../library/item'
import type { ProjectDoc } from '../../project/document'
import { invalid, load, PartArg } from '../commands'
import { baseOf } from '../frozen-memo'
import { nextIdNumber } from '../last-ids'
import type { LoadedPart } from '../load'
import { isShapeLine, type SplitDTO, type SplitLineDTO } from '../part.dto'
import type { ShapeDTO } from '../shape.dto'
import { requirePort } from '../shape'
import { frameBox } from '../workpiece'
import { mmOf, PieceOut, regeneratePieces } from './commands'
import { withIds } from './identity'
import { EPS, shapeLinePath } from './layout'
import { lengthDTO, pathDTO, pathItem, shifted } from './pieces'
import { splitRefusal } from './refusals'
import { isOldFramed, splitSource } from './source'

/** The split with its cuts moved by `d`, and the moved copies of its shape lines' shapes. */
function movedSplit(
  l: LoadedPart,
  old: SplitDTO,
  d: Vec2,
  firstShape: number,
  port: Region2dPort,
): AppResult<{ readonly split: SplitDTO; readonly shapes: readonly ShapeDTO[] }> {
  const { units } = l
  const { stock } = splitSource(l)
  const shapes: ShapeDTO[] = []
  const lines: SplitLineDTO[] = []
  for (const line of old.lines) {
    if (!isShapeLine(line)) {
      const at = shifted(line.at, line.axis === 'x' ? d[0] : d[1], units)
      const max = line.axis === 'x' ? stock.length.canonical : stock.width.canonical
      // one beside the part cut nothing of it
      if (mmOf(at) > EPS && mmOf(at) < max - EPS) lines.push({ ...line, at })
      continue
    }
    const path = shapeLinePath(port, line.shape, l.dto.shapes)
    if (path === undefined)
      return fail('model.invariant', `${line.shape} is not one open path`, {
        issues: [{ path: ['split'], rule: 'lineShape', message: 'not one open path' }],
      })
    const from = l.dto.shapes!.find((s) => s.id === line.shape)!
    const id = `shape${firstShape + shapes.length}`
    shapes.push({
      id,
      name: `${from.name} · split line`.slice(-NAME_MAX),
      items: [
        pathDTO(pathItem(translatePath(path, d), 'add', false), (mm) => lengthDTO(mm, units)),
      ],
    })
    lines.push({ ...line, shape: id })
  }
  const { dowels } = old.joint
  return Ok({
    shapes,
    split: {
      ...old,
      lines,
      joint: {
        ...old.joint,
        ...(dowels === undefined
          ? {}
          : {
              dowels: {
                ...dowels,
                holes: dowels.holes.map((h) => ({
                  ...h,
                  at: [shifted(h.at[0], d[0], units), shifted(h.at[1], d[1], units)],
                })),
              },
            }),
      },
      remade: true,
    },
  })
}

const remake = defineCommand({
  kind: 'document',
  name: 'design.split.remake',
  summary:
    'Remake the pieces of a split whose lines were measured from the stock (finding splitFramed): cuts stay where they are, holes come right.',
  title: () => 'Remake pieces at the same cuts',
  machine: false,
  // `tools/list` has no room (llm-api.md); the finding's message names it
  listed: false,
  args: z.object({
    ...PartArg,
    confirm: z.literal(true).optional().describe('Required when removed pieces have plans'),
  }),
  result: z.object({ pieces: z.array(PieceOut), removedPlans: z.array(z.string()) }),
  run(draft, args, ctx) {
    const where = 'design.split.remake'
    const loaded = load(draft, args.partId, where)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    if (!isOldFramed(l))
      return invalid(
        [
          {
            path: ['partId'],
            rule: 'notOldSplit',
            message: `the pieces of ${l.dto.name} are measured from the part already`,
          },
        ],
        where,
      )
    const refused = splitRefusal(l)
    if (refused !== undefined) return invalid([refused], where)
    const port = requirePort(ctx.services.region2d, where)
    if (port.isErr()) return port
    const target = draft.parts[args.partId]!
    const box = frameBox(l.part.frame, l.stock)
    const d: Vec2 = [-box.x.toNumber(), -box.y.toNumber()]
    const first = nextIdNumber(draft as ProjectDoc, args.partId, 'shape')
    const made = movedSplit(l, withIds(baseOf(target.split!)), d, first, port.unwrap())
    if (made.isErr()) return Err(made.unwrapErr().withContext(where))
    const { split, shapes } = made.unwrap()
    target.split = split
    if (shapes.length > 0) target.shapes = [...(target.shapes ?? []), ...shapes]
    const r = regeneratePieces(draft, args.partId, ctx, args.confirm === true, where, d)
    if (r.isErr()) return r
    return Ok({
      pieces: r.unwrap().pieces.map((p) => ({ ...p, blank: [...p.blank] })),
      removedPlans: [...r.unwrap().removedPlans],
    })
  },
})

export const REMAKE_COMMANDS: readonly AnyCommand[] = [remake]
