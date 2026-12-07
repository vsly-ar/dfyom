/**
 * Cutting presets as the Presets tab and `plan.operation.feeds.get` rank them (v0.7 PW12): one
 * shape for the three sources, library items (`cuttingPreset`), built-ins (`builtin.ts`) and the
 * tool copy's own presets (`CuttingPreset`, source `tool`, which stay as they are).
 * Doc: docs/plans/proposal-plan-workbench.md#presets, #implementation-pw12
 */
import type { PassPreset } from '../library/cutting-preset'
import type { PresetPassType, Provenance } from '../library/cutting-preset.dto'
import { optionalField, type MaterialClass } from '../library/item'
import type { LibraryItem } from '../library/library-item'
import type { Rigidity } from '../library/machine.dto'
import type { Tool } from '../library/tool'
import type { ToolType } from '../library/tool.dto'

/** What a preset was saved for: the ranking's keys (proposal § Presets, Key). */
export interface PresetKey {
  /** Absent: any pass with the cutting pass's feeds (a tool's own preset). */
  readonly passType?: PresetPassType
  readonly toolType: ToolType
  /** The exact library tool. */
  readonly toolId?: string
  /** mm; absent: any Ø (a built-in's ratios scale). */
  readonly diameter?: number
  readonly fluteCount?: number
  /** Degrees: a drill's point, a chamfer mill's included or a tapered ball's taper angle. */
  readonly tipAngle?: number
  /** Absent: any material (a tool preset without a class). */
  readonly materialClass?: MaterialClass
  readonly materialName?: string
  readonly machineId?: string
  readonly rigidity?: Rigidity
}

/** A pass's feeds as ratios of the tool Ø (`PassPreset`'s values). */
export interface PresetRatios {
  /** Surface speed, m/min. */
  readonly vc: number
  /** Chip load per tooth ÷ Ø (a drill: per revolution ÷ Ø). */
  readonly fz: number
  /** Plunge rate ÷ feed rate. */
  readonly plunge?: number
  /** Stepdown ÷ Ø. */
  readonly ap?: number
  /** Stepover ÷ Ø. */
  readonly ae?: number
}

export type PresetSource = 'library' | 'builtin' | 'tool'

export interface PresetCandidate {
  /** Library item id, built-in id, or the tool preset's name. */
  readonly id: string
  readonly source: PresetSource
  readonly name: string
  readonly provenance: Provenance
  /** The library item's revision (a built-in's `BUILTIN_REVISION`; a tool preset 1). */
  readonly revision: number
  /** ISO time of the last write (library items): recency points. */
  readonly updatedAt?: string
  readonly key: PresetKey
  /** Library and built-in presets; a tool preset has absolute values instead (`toolPreset`). */
  readonly ratios?: PresetRatios
  /** Non-feed params as entered strings. */
  readonly params?: Readonly<Record<string, string>>
}

/** A tool's tip angle: a drill's point, a chamfer mill's included, a tapered ball's taper. */
export function tipAngleOf(tool: Tool): number | undefined {
  for (const a of [tool.pointAngle, tool.angle, tool.taperAngle])
    if (a.isSome()) return a.unwrap().canonical
  return undefined
}

/** A library `cuttingPreset` item as a candidate. */
export function libraryCandidate(item: LibraryItem): PresetCandidate | undefined {
  if (item.values.kind !== 'cuttingPreset') return undefined
  const p: PassPreset = item.values
  const key: PresetKey = {
    passType: p.passType,
    toolType: p.toolType,
    ...optionalField('toolId', p.toolId),
    ...optionalField(
      'diameter',
      p.diameter.map((q) => q.canonical),
    ),
    ...optionalField('fluteCount', p.fluteCount),
    ...optionalField('tipAngle', p.tipAngle),
    materialClass: p.materialClass,
    ...optionalField('materialName', p.materialName),
    ...optionalField('machineId', p.machineId),
    ...optionalField('rigidity', p.rigidity),
  }
  return {
    id: item.id,
    source: 'library',
    name: p.name,
    provenance: p.provenance,
    revision: item.revision,
    updatedAt: item.updatedAt,
    key,
    ratios: {
      vc: p.vc,
      fz: p.fz,
      ...optionalField('plunge', p.plunge),
      ...optionalField('ap', p.ap),
      ...optionalField('ae', p.ae),
    },
    ...(Object.keys(p.params).length > 0 ? { params: p.params } : {}),
  }
}

/**
 * The tool copy's own presets as candidates (source `tool`): for the cutting pass only, keyed by
 * the tool itself (`libraryId` its library item) and the preset's material class.
 */
export function toolCandidates(tool: Tool, libraryId: string | undefined): PresetCandidate[] {
  const angle = tipAngleOf(tool)
  return tool.presets.map((p) => ({
    id: p.name,
    source: 'tool' as const,
    name: p.name,
    provenance: p.recommended ? ('recommended' as const) : ('user' as const),
    revision: 1,
    key: {
      toolType: tool.type,
      ...(libraryId === undefined ? {} : { toolId: libraryId }),
      diameter: tool.diameter.canonical,
      fluteCount: tool.fluteCount.canonical,
      ...(angle === undefined ? {} : { tipAngle: angle }),
      ...optionalField('materialClass', p.materialClass),
    },
  }))
}
