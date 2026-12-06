/**
 * PW8: the tool a `rough` pass gets when it is added without one (proposal § Implementation
 * (PW8)): the first library tool, in Design's auto-choice order, that fits every target's
 * roughing operation (R1's fit rules: within 0.6 × the narrowest width, a hex recess's within
 * 0.8 × across flats, HX-E); a hex recess's hole end mill first when it fits (HX-C).
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw8
 */
import { Ok, type AppResult } from '../../../shared/result'
import { toGeometryInput } from '../../design/geometry-input'
import { partFromDTO } from '../../design/operation'
import type { OperationDTO } from '../../design/part.dto'
import {
  dfmTool,
  fitOf,
  fittingLibraryTools,
  partWaste,
  type ChoiceInput,
} from '../../design/tool-choice'
import type { Region2dPort } from '../../geometry/2d/port'
import type { LibraryItem } from '../../library/library-item'
import { Snapshot } from '../../library/snapshot'
import { Stock } from '../../library/stock'
import { Tool } from '../../library/tool'
import type { UnitSystem } from '../../project/document'
import type { PlanDTO } from '../plan.dto'
import { roughable } from './persisted'
import { roughingFor } from './roughing'

/** A plan tool copy (its id) or a library tool to copy into the plan. */
export type RoughTool =
  | { readonly kind: 'copy'; readonly snapshotId: string }
  | { readonly kind: 'library'; readonly item: LibraryItem }

/** The tool copy of snapshot `id` in the plan, if it is one. */
function planTool(plan: PlanDTO, id: string | undefined): Tool | undefined {
  const dto = plan.snapshots.find((s) => s.id === id)
  if (dto === undefined) return undefined
  const s = Snapshot.fromDTO(dto)
  return s.isOk() && s.unwrap().values instanceof Tool ? (s.unwrap().values as Tool) : undefined
}

/**
 * The tool for a `rough` pass on plan operations `targets` (of one setup); undefined when no
 * tool fits them all (the pass then waits for one: `plan.roughingNoTool`).
 */
export function roughingTool(
  plan: PlanDTO,
  targets: readonly string[],
  c: {
    readonly tools: readonly LibraryItem[]
    readonly units: UnitSystem
    readonly region2d?: Region2dPort | undefined
  },
): AppResult<RoughTool | undefined> {
  const ops = plan.setups.flatMap((s) => s.operations)
  const parts = [...plan.design.part.operations]
  const roughIds: string[] = []
  const owners: OperationDTO[] = []
  for (const t of targets) {
    for (const id of ops.find((o) => o.id === t)?.designOperationIds ?? []) {
      const at = parts.findIndex((o) => o.id === id)
      const d = parts[at]
      if (!roughable(d)) continue
      const r = roughingFor(d, {})
      parts[at] = r.owner
      if (!parts.some((o) => o.id === r.roughing.id)) parts.splice(at, 0, r.roughing)
      roughIds.push(r.roughing.id)
      owners.push(d)
    }
  }
  if (roughIds.length === 0) return Ok(undefined)
  const part = partFromDTO({ ...plan.design.part, operations: parts })
  const stockDto = plan.snapshots.find((s) => s.id === plan.design.part.stock)
  const stock = stockDto === undefined ? undefined : Snapshot.fromDTO(stockDto)
  if (part.isErr() || stock?.isOk() !== true || !(stock.unwrap().values instanceof Stock))
    return Ok(undefined)
  const p = part.unwrap()
  const st = stock.unwrap().values as Stock
  const geometry = toGeometryInput(p, st, c.region2d)
  if (geometry.isErr()) return Ok(undefined)
  const input = geometry.unwrap()
  const wasteOf = partWaste(input, c.region2d)
  const inputs: ChoiceInput[] = roughIds.map((id) => {
    const i = p.operations.findIndex((o) => o.id === id)
    const waste = wasteOf(input.operations[i]!)
    return {
      op: p.operations[i]!,
      geometry: input.operations[i]!,
      stock: input.stock,
      units: c.units,
      materialClass: st.material.class,
      library: c.tools,
      snapshots: {},
      ...(c.region2d !== undefined && { region2d: c.region2d }),
      ...(waste !== undefined && { waste }),
    }
  })
  const fitsAll = (t: Tool) => inputs.every((i) => fitOf(dfmTool(t), i) === undefined)
  // HX-C: a hex recess is roughed with its hole's end mill when it fits
  for (const d of owners) {
    if (d.featureRole !== 'hex') continue
    const drill = ops.find((o) => o.designOperationIds.includes(`${d.featureId}_drill`))
    const tool = planTool(plan, drill?.tool)
    if (tool !== undefined && fitsAll(tool)) return Ok({ kind: 'copy', snapshotId: drill!.tool! })
  }
  const found = fittingLibraryTools(inputs[0]!).find((x) => fitsAll(x.tool))
  return Ok(found === undefined ? undefined : { kind: 'library', item: found.item })
}
