/**
 * Cutting presets on passes (v0.7 PW12): the candidates a plan sees (built-ins, the library's
 * `cuttingPreset` items, unreadable ones skipped and counted; the tool copy's own presets), the
 * ranking context of a pass, and applying a preset: its values scaled to the pass's tool and the
 * plan machine, copied into the pass (`feeds.preset`) with its params.
 * Doc: docs/plans/proposal-plan-workbench.md#presets, #implementation-pw12
 */
import { fail, None, Ok, Some, type AppResult, type Option } from '../../../shared/result'
import type { OperationKind } from '../../design/part.dto'
import { presetRounded } from '../../feeds-speeds/preset'
import { machineLimits, type MachineLimits } from '../../feeds-speeds/suggest'
import { valuesFromDTO, type ItemValues } from '../../library/library-item'
import { Machine } from '../../library/machine'
import type { ItemLookup } from '../../library/snapshot'
import type { LibraryListing } from '../../library/library'
import type { MaterialClass } from '../../library/item'
import type { PresetPassType } from '../../library/cutting-preset.dto'
import { Tool } from '../../library/tool'
import type { UnitSystem } from '../../project/document'
import { presetFields, ratiosOf, scaledValues } from '../../presets/apply'
import { BUILTIN_PRESETS, isBuiltinPreset } from '../../presets/builtin'
import {
  libraryCandidate,
  tipAngleOf,
  toolCandidates,
  type PresetCandidate,
} from '../../presets/candidate'
import {
  isAdaptivePreset,
  presetApplies,
  rankPresets,
  type RankContext,
  type RankedPreset,
} from '../../presets/rank'
import {
  feedFieldsOf,
  type PlanDTO,
  type PassDTO,
  type AppliedPresetDTO,
  type FeedField,
  type OverridesDTO,
} from '../plan.dto'
import { fieldsOf, PASS_FIELDS } from './fields'
import { targetOf } from './persisted'
import { isLaserType, type PassType } from './model'

/** The library's presets as candidates, and how many items did not load (skipped, shown). */
export function libraryPresets(listing: LibraryListing | undefined): {
  readonly candidates: PresetCandidate[]
  readonly unreadable: number
} {
  if (listing === undefined) return { candidates: [], unreadable: 0 }
  return {
    candidates: listing.items.flatMap((i) => {
      const c = libraryCandidate(i)
      return c === undefined ? [] : [c]
    }),
    unreadable: listing.errors.length,
  }
}

/** Every candidate for a plan: library items, built-ins, then the tool copy's own presets. */
export function allCandidates(
  library: readonly PresetCandidate[],
  tool: Tool | undefined,
  toolLibraryId: string | undefined,
): PresetCandidate[] {
  return [
    ...library,
    ...BUILTIN_PRESETS,
    ...(tool === undefined ? [] : toolCandidates(tool, toolLibraryId)),
  ]
}

/** The ranking context of a pass of `type` cut by `tool` in a plan. */
export function rankContext(p: {
  readonly passType: PresetPassType
  readonly tool: Tool
  readonly toolLibraryId?: string | undefined
  readonly materialClass: MaterialClass
  readonly materialName?: string | undefined
  readonly machineId?: string | undefined
  readonly machine: Option<MachineLimits>
  readonly now: number
  /** The operation's kind (AC6: whether the pass takes the clearing strategy). */
  readonly kind?: OperationKind | undefined
}): RankContext {
  const angle = tipAngleOf(p.tool)
  const takesClearing =
    p.kind !== undefined && (PASS_FIELDS[p.passType][p.kind]?.includes('clearing') ?? false)
  return {
    passType: p.passType,
    toolType: p.tool.type,
    ...(p.toolLibraryId === undefined ? {} : { toolId: p.toolLibraryId }),
    diameter: p.tool.diameter.canonical,
    fluteCount: p.tool.fluteCount.canonical,
    ...(angle === undefined ? {} : { tipAngle: angle }),
    materialClass: p.materialClass,
    ...(p.materialName === undefined ? {} : { materialName: p.materialName }),
    ...(p.machineId === undefined ? {} : { machineId: p.machineId }),
    ...(p.machine.isSome() ? { rigidity: p.machine.unwrap().rigidity } : {}),
    ...(takesClearing ? { takesClearing } : {}),
    now: p.now,
  }
}

/** A pass whose applied adaptive preset `dropAdaptivePresets` removed. */
export interface PresetDropped {
  readonly passId: string
  readonly preset: string
}

/**
 * AC6: removes the applied copy of an adaptive preset (`params.clearing` adaptive: its feed is
 * raised for chip thinning) from each of `opId`'s passes that no longer clears adaptively (its
 * clearing, the target's override first, is not adaptive, or the pass of `kind` takes no
 * clearing): an offset clearing's first ring is a slot, and the raised feed would over-feed it.
 * The pass's feeds then resolve as without the preset. A copy whose preset is no longer found
 * (a removed library item) is kept. AC7: a profile's cutting and rough passes take the clearing too
 * (`PASS_FIELDS`), so theirs are kept while adaptive. Mutates `passes`; returns what it dropped.
 * Doc: docs/plans/proposal-adaptive-clearing.md#ac6-implementation-notes
 */
export function dropAdaptivePresets(
  passes: PassDTO[],
  opId: string,
  kind: OperationKind,
  lookup: ItemLookup | undefined,
): PresetDropped[] {
  const dropped: PresetDropped[] = []
  for (const pass of passes) {
    const applied = pass.feeds?.preset
    const target = targetOf(pass, opId)
    if (applied === undefined || target === undefined || pass.type === 'mark') continue
    const found = findPreset(applied.id, lookup)
    if (found === undefined || !isAdaptivePreset(found)) continue
    const clearing = target.overrides?.clearing ?? pass.params?.clearing
    if (fieldsOf(pass.type, kind).includes('clearing') && clearing === 'adaptive') continue
    const { preset: _, ...feeds } = pass.feeds!
    pass.feeds = feeds
    dropped.push({ passId: pass.id, preset: applied.name })
  }
  return dropped
}

/** The preset `id` names: a built-in, or a library item (None: missing or unreadable). */
export function findPreset(
  id: string,
  lookup: ItemLookup | undefined,
): PresetCandidate | undefined {
  if (isBuiltinPreset(id)) return BUILTIN_PRESETS.find((c) => c.id === id)
  const found = lookup?.('cuttingPreset', id)
  return found?.state === 'found' ? libraryCandidate(found.item) : undefined
}

export interface PresetApplied {
  readonly preset: AppliedPresetDTO
  /** Its params as entered strings, those the pass takes (for `applyStrategyArgs`). */
  readonly params: Readonly<Record<string, string>>
}

/**
 * Applies `candidate` to a pass of `passType` cut by `tool`: refused (`plan.pass`, rule
 * `presetNotFor`) when the hard filters say it does not apply (pass type family, tool type, tip
 * angle). `allowedParams` are the pass's own param keys (`fieldsOf`); others are skipped.
 */
export function applyPreset(
  candidate: PresetCandidate,
  p: {
    readonly passType: PassType
    readonly kind: OperationKind
    readonly tool: Tool
    readonly machine: Option<MachineLimits>
    readonly units: UnitSystem
    readonly allowedParams: readonly string[]
  },
  path: readonly (string | number)[],
  where: string,
): AppResult<PresetApplied> {
  // PW15: decorative passes take presets too (their own tool's; fluting's built-ins)
  const passType =
    p.passType === 'mark' || p.passType === 'brush' || isLaserType(p.passType)
      ? undefined
      : p.passType
  const ctx =
    passType === undefined
      ? undefined
      : rankContext({
          passType,
          tool: p.tool,
          materialClass: candidate.key.materialClass ?? 'other',
          machine: p.machine,
          now: 0,
          kind: p.kind,
        })
  if (
    passType === undefined ||
    ctx === undefined ||
    candidate.ratios === undefined ||
    !presetApplies(candidate, ctx)
  )
    return fail('plan.pass', `preset "${candidate.name}" is not for this pass`, {
      issues: [
        {
          path: [...path],
          rule: 'presetNotFor',
          message: `a preset for a ${candidate.key.passType ?? 'cutting'} pass with a ${candidate.key.toolType}`,
        },
      ],
      where,
    })
  const fields = presetFields(passType, feedFieldsOf(p.kind))
  const scaled = scaledValues(
    candidate.ratios,
    p.tool,
    fields,
    p.machine.isSome() ? p.machine.unwrap() : undefined,
    p.kind === 'profile',
  )
  const values: Record<string, unknown> = {}
  for (const [f, v] of Object.entries(scaled.values) as [FeedField, number][])
    values[f] = presetRounded(
      f === 'spindleSpeed'
        ? 'spindleSpeed'
        : f === 'stepdown' || f === 'stepover'
          ? 'length'
          : 'feedRate',
      v,
      p.units,
    )
  const params = Object.fromEntries(
    Object.entries(candidate.params ?? {}).filter(([k]) => p.allowedParams.includes(k)),
  )
  return Ok({
    preset: {
      id: candidate.id,
      source: candidate.source === 'builtin' ? 'builtin' : 'library',
      name: candidate.name,
      revision: candidate.revision,
      provenance: candidate.provenance,
      values: values as OverridesDTO,
    },
    params,
  })
}

/**
 * A pass's ranked presets from the plan alone (the Presets tab, `plan.operation.feeds.get`): the
 * tool copy `toolSnapshotId` (a rough pass's own, else the operation's), the stock's material and
 * the machine copy; empty without a tool or for a witness mark.
 */
export function passPresets(
  plan: PlanDTO,
  toolSnapshotId: string | undefined,
  passType: PassType,
  library: readonly PresetCandidate[],
  now: number,
  /** The operation's kind: without it, adaptive presets are left out (AC6). */
  kind?: OperationKind,
): RankedPreset[] {
  if (passType === 'mark' || passType === 'brush' || isLaserType(passType)) return []
  const snap = (id: string | undefined) => plan.snapshots.find((s) => s.id === id)
  const model = (id: string | undefined) => {
    const s = snap(id)
    return s === undefined
      ? undefined
      : valuesFromDTO(s.values).mapOr<ItemValues | undefined>(undefined, (v) => v)
  }
  const tool = model(toolSnapshotId)
  if (!(tool instanceof Tool)) return []
  const machine = model(plan.machine)
  const stock = snap(plan.design.part.stock)?.values
  const material = stock?.kind === 'stock' ? stock.material : undefined
  const toolId = snap(toolSnapshotId)?.libraryItemId
  return rankPresets(
    allCandidates(library, tool, toolId),
    rankContext({
      passType,
      tool,
      toolLibraryId: toolId,
      materialClass: material?.class ?? 'other',
      materialName: material?.name,
      machineId: snap(plan.machine)?.libraryItemId,
      machine: machine instanceof Machine ? Some(machineLimits(machine)) : None,
      now,
      kind,
    }),
  )
}

/** Save as preset…'s key choices: the exact tool (else its type, Ø and flutes), the material name, the machine. */
export interface PresetSaveKey {
  readonly exactTool: boolean
  readonly materialName: boolean
  readonly machine: boolean
}

/**
 * Save as preset…: `library.cuttingPreset.add` values for a pass's values in use (canonical, the
 * level's scaling included) as ratios of its tool copy's Ø, with its params as entered (a length
 * or angle's source text, a choice's value; others left out). Undefined without a tool or a
 * speed and feed.
 */
export function presetToSave(p: {
  readonly plan: PlanDTO
  readonly name: string
  readonly passType: PresetPassType
  readonly toolSnapshotId: string | undefined
  readonly values: Readonly<Partial<Record<FeedField, number>>>
  readonly params: Readonly<Record<string, unknown>>
  readonly provenance: 'recommended' | 'user'
  readonly key: PresetSaveKey
}): Record<string, unknown> | undefined {
  const snap = (id: string | undefined) => p.plan.snapshots.find((s) => s.id === id)
  const toolSnap = snap(p.toolSnapshotId)
  if (toolSnap === undefined) return undefined
  const tool = valuesFromDTO(toolSnap.values).mapOr<ItemValues | undefined>(undefined, (v) => v)
  if (!(tool instanceof Tool)) return undefined
  const ratios = ratiosOf(p.values, tool)
  if (ratios === undefined) return undefined
  const machineSnap = snap(p.plan.machine)
  const machine =
    machineSnap === undefined
      ? undefined
      : valuesFromDTO(machineSnap.values).mapOr<ItemValues | undefined>(undefined, (v) => v)
  const stock = snap(p.plan.design.part.stock)?.values
  const material = stock?.kind === 'stock' ? stock.material : undefined
  const angle = tipAngleOf(tool)
  const params = Object.fromEntries(
    Object.entries(p.params).flatMap(([k, v]): [string, string][] => {
      if (typeof v === 'string') return [[k, v]]
      if (typeof v === 'object' && v !== null && 'source' in v && typeof v.source === 'string')
        return [[k, v.source]]
      return []
    }),
  )
  return {
    name: p.name,
    passType: p.passType,
    ...(p.provenance === 'user' ? {} : { provenance: p.provenance }),
    toolType: tool.type,
    ...(p.key.exactTool && toolSnap.libraryItemId !== '' ? { toolId: toolSnap.libraryItemId } : {}),
    diameter: `${tool.diameter.canonical} mm`,
    ...(tool.type === 'drill' ? {} : { fluteCount: tool.fluteCount.canonical }),
    ...(angle === undefined ? {} : { tipAngle: angle }),
    materialClass: material?.class ?? 'other',
    ...(p.key.materialName && material !== undefined ? { materialName: material.name } : {}),
    ...(p.key.machine && machineSnap !== undefined ? { machineId: machineSnap.libraryItemId } : {}),
    ...(p.key.machine && machine instanceof Machine
      ? { rigidity: machineLimits(machine).rigidity }
      : {}),
    ...ratios,
    ...(Object.keys(params).length === 0 ? {} : { params }),
  }
}
