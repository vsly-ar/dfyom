/**
 * DFM checks of a surface finish (DF1359): it leaves its face where it is, so only where it lies
 * matters: wholly beyond the stock face (`dfm.shapeOutsideFace`) or on a surface another operation
 * takes away (`dfm.finishCutAway`). Pure, headless.
 * Doc: docs/modes/surface-finish.md#checks
 */
import type { Region2dPort } from './2d/port'
import { chainBounds, regionArea, type Region } from './2d/model'
import { beyondFace, removal } from './mark-checks'
import type { DfmWarning, OperationGeometry, StockGeometry } from './model'
import { shapeOutline } from './outline'

type FinishOp = Extract<OperationGeometry, { kind: 'surfaceFinish' }>

const EPS = 1e-6
/** A rest of the finished area under this (mm²) is rounding. */
const REST = 1e-3

const warn = (
  code: DfmWarning['code'],
  op: FinishOp,
  parameter: string,
  message: string,
  params: DfmWarning['params'],
): DfmWarning => ({
  code,
  severity: 'warning',
  message: `${op.id}: ${message}`,
  operation: op.id,
  parameter,
  params,
})

/** The area the finish is asked on; undefined for a whole stock face. */
function areaOf(op: FinishOp): Region | undefined {
  const shape = op.shape ?? op.floor?.shape
  if (shape === undefined) return undefined
  const o = shapeOutline(shape)
  return o.kind === 'region' ? o.region : { pieces: [] }
}

export function finishChecks(
  op: FinishOp,
  all: readonly OperationGeometry[],
  stock: StockGeometry,
  port: Region2dPort | undefined,
): DfmWarning[] {
  if (op.plane !== undefined) return []
  const out: DfmWarning[] = []
  const area = areaOf(op)
  const b =
    op.shape === undefined || area === undefined
      ? undefined
      : chainBounds(area.pieces.flatMap((p) => p.outer.elements))
  const beyond = b === undefined ? undefined : beyondFace(op, b, stock)
  if (beyond?.wholly === true) {
    const { sides, by } = beyond
    out.push(
      warn(
        'dfm.shapeOutsideFace',
        op,
        'shape.center',
        `the finish lies outside the stock face (beyond ${sides.join(', ')}): nothing is finished`,
        { sides, by, finish: true, wholly: true },
      ),
    )
  }
  const dir = op.direction ?? '+z'
  for (const o of all) {
    if (o.id === op.id || o.plane !== undefined || (o.direction ?? '+z') !== dir) continue
    const r = removal(o, stock)
    // the cut must start at or above the finished surface and go below it
    if (r === undefined || r.top < op.onZ - EPS || r.floor > op.onZ - EPS) continue
    if (!takes(area, r.region, o.kind === 'facing', port)) continue
    out.push(
      warn(
        'dfm.finishCutAway',
        op,
        'on',
        `${o.id} cuts away the surface it finishes: finish that floor instead`,
        { by: o.id },
      ),
    )
  }
  return out
}

/** Whether `cut` takes the finished `area` away: a facing any of it, a pocket all of it. */
function takes(
  area: Region | undefined,
  cut: Region | 'face',
  facing: boolean,
  port: Region2dPort | undefined,
): boolean {
  if (cut === 'face') return true
  if (area === undefined) return facing
  if (port === undefined) return false
  return facing
    ? port.intersect(area, cut).mapOr(false, (r) => regionArea(r) > REST)
    : area.pieces.length > 0 &&
        port.difference(area, cut).mapOr(false, (r) => regionArea(r) <= REST)
}
