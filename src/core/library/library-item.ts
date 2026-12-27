/**
 * A stored library item: common meta (`id`, `revision`, `updatedAt`) plus the values of one
 * kind (Stock, Tool, Machine, Workholding or, PW12, a cutting preset). The values alone are what a snapshot copies.
 * Doc: docs/architecture/library.md#common-fields, #storage
 */
import { z } from 'zod'
import { readKnown } from '../../shared/known'
import { construct, invariants } from '../../shared/model'
import { parseWith } from '../../shared/parse'
import { None, type AppResult, type Option } from '../../shared/result'
import { dropRetired, RETIRED } from '../project/retired'
import {
  ITEM_ID_PATTERN,
  ITEM_ID_RULE,
  ItemMetaDtoSchema,
  optionalField,
  toOption,
  type LibraryItemKind,
} from './item'
import {
  ControllerSettingsBackupsSchema,
  ControllerSettingsDtoSchema,
  type ControllerSettingsBackupDTO,
  type ControllerSettingsDTO,
} from './controller-settings'
import { Machine } from './machine'
import { MachineValuesDtoSchema, type MachineValuesDTO } from './machine.dto'
import { Stock } from './stock'
import { StockValuesDtoSchema, type StockValuesDTO } from './stock.dto'
import { Tool } from './tool'
import { ToolValuesDtoSchema, type ToolValuesDTO } from './tool.dto'
import { PassPreset } from './cutting-preset'
import { PassPresetValuesDtoSchema, type PassPresetValuesDTO } from './cutting-preset.dto'
import { Workholding } from './workholding'
import { WorkholdingValuesDtoSchema, type WorkholdingValuesDTO } from './workholding.dto'

export type ItemValues = Stock | Tool | Machine | Workholding | PassPreset
export type ItemValuesDTO =
  StockValuesDTO | ToolValuesDTO | MachineValuesDTO | WorkholdingValuesDTO | PassPresetValuesDTO
export type ValuesOf<K extends LibraryItemKind> = Extract<ItemValues, { kind: K }>
export type ValuesDtoOf<K extends LibraryItemKind> = Extract<ItemValuesDTO, { kind: K }>

/** Values schema per kind (also the snapshot `values` schema). */
export const VALUES_SCHEMAS = {
  stock: StockValuesDtoSchema,
  tool: ToolValuesDtoSchema,
  machine: MachineValuesDtoSchema,
  workholding: WorkholdingValuesDtoSchema,
  cuttingPreset: PassPresetValuesDtoSchema,
} as const

export const ItemValuesDtoSchema = z.discriminatedUnion('kind', [
  StockValuesDtoSchema,
  ToolValuesDtoSchema,
  MachineValuesDtoSchema,
  WorkholdingValuesDtoSchema,
  PassPresetValuesDtoSchema,
])

/** One stored file: meta + values, flat. */
export const LibraryItemDtoSchema = z.discriminatedUnion('kind', [
  StockValuesDtoSchema.extend(ItemMetaDtoSchema.shape),
  ToolValuesDtoSchema.extend(ItemMetaDtoSchema.shape),
  MachineValuesDtoSchema.extend(ItemMetaDtoSchema.shape).extend({
    /** DF231: the controller's `$$` snapshot (library.md#controller-settings-snapshot-df231). */
    controllerSettings: ControllerSettingsDtoSchema.optional(),
    /** DF233: the `$$` saved before each settings write, newest first (run-grbl-settings.md). */
    controllerSettingsBackups: ControllerSettingsBackupsSchema.optional(),
  }),
  WorkholdingValuesDtoSchema.extend(ItemMetaDtoSchema.shape),
  PassPresetValuesDtoSchema.extend(ItemMetaDtoSchema.shape),
])
export type LibraryItemDTO = z.output<typeof LibraryItemDtoSchema>

/** Builds the model of shape-checked values with `Model.fromDTO()`. */
export function valuesFromDTO(dto: ItemValuesDTO): AppResult<ItemValues> {
  switch (dto.kind) {
    case 'stock':
      return Stock.fromDTO(dto)
    case 'tool':
      return Tool.fromDTO(dto)
    case 'machine':
      return Machine.fromDTO(dto)
    case 'workholding':
      return Workholding.fromDTO(dto)
    case 'cuttingPreset':
      return PassPreset.fromDTO(dto)
  }
}

/** Shape check + model of untrusted values (snapshot files, command args). */
export function parseValues(raw: unknown, where: string): AppResult<ItemValues> {
  return parseWith(ItemValuesDtoSchema, raw, where).andThen(valuesFromDTO)
}

export interface LibraryItemProps {
  readonly id: string
  readonly revision: number
  readonly updatedAt: string
  readonly values: ItemValues
  /** A stock variant's parent stock (library.md#stock-variants-df13); None for every other item. */
  readonly parentId?: Option<string>
  /**
   * DF231: a machine's controller `$$` snapshot (library.md#controller-settings-snapshot-df231);
   * None for every other item.
   */
  readonly controllerSettings?: Option<ControllerSettingsDTO>
  /**
   * DF233: a machine's settings backups, newest first
   * (docs/modes/run-grbl-settings.md#backups-and-restore); None for every other item.
   */
  readonly controllerSettingsBackups?: Option<readonly ControllerSettingsBackupDTO[]>
}

export class LibraryItem implements LibraryItemProps {
  private constructor(
    readonly id: string,
    readonly revision: number,
    readonly updatedAt: string,
    readonly values: ItemValues,
    readonly parentId: Option<string>,
    readonly controllerSettings: Option<ControllerSettingsDTO>,
    readonly controllerSettingsBackups: Option<readonly ControllerSettingsBackupDTO[]>,
  ) {
    invariants('LibraryItem', (c) => {
      c.check(ITEM_ID_PATTERN.test(id), ['id'], 'pattern', ITEM_ID_RULE)
      if (parentId.isSome()) {
        const p = parentId.unwrap()
        c.check(ITEM_ID_PATTERN.test(p), ['parentId'], 'pattern', ITEM_ID_RULE)
        c.check(p !== id, ['parentId'], 'notSelf', 'must not be the item itself')
        c.check(values.kind === 'stock', ['parentId'], 'notStock', 'only stock has variants')
      }
      if (controllerSettings.isSome())
        c.check(
          values.kind === 'machine',
          ['controllerSettings'],
          'notMachine',
          'only machines keep controller settings',
        )
      if (controllerSettingsBackups.isSome())
        c.check(
          values.kind === 'machine',
          ['controllerSettingsBackups'],
          'notMachine',
          'only machines keep settings backups',
        )
      c.check(
        Number.isInteger(revision) && revision >= 1,
        ['revision'],
        'integer',
        'must be a whole number of at least 1',
        { min: 1, actual: revision },
      )
      c.check(
        !Number.isNaN(Date.parse(updatedAt)),
        ['updatedAt'],
        'isoDate',
        'must be an ISO 8601 time',
        { actual: updatedAt },
      )
    })
    Object.freeze(this)
  }

  static create(p: LibraryItemProps): AppResult<LibraryItem> {
    return construct(
      'LibraryItem',
      () =>
        new LibraryItem(
          p.id,
          p.revision,
          p.updatedAt,
          p.values,
          p.parentId ?? None,
          p.controllerSettings ?? None,
          p.controllerSettingsBackups ?? None,
        ),
    )
  }

  static fromDTO(dto: LibraryItemDTO): AppResult<LibraryItem> {
    const { id, revision, updatedAt, parentId, ...rest } = dto
    const { controllerSettings, controllerSettingsBackups, ...values } = rest as typeof rest & {
      controllerSettings?: ControllerSettingsDTO
      controllerSettingsBackups?: ControllerSettingsBackupDTO[]
    }
    return valuesFromDTO(values).andThen((v) =>
      LibraryItem.create({
        id,
        revision,
        updatedAt,
        values: v,
        parentId: toOption(parentId),
        controllerSettings: toOption(controllerSettings),
        controllerSettingsBackups: toOption(controllerSettingsBackups),
      }),
    )
  }

  get kind(): LibraryItemKind {
    return this.values.kind
  }

  /**
   * The written successor: same id and parent, `revision + 1`, new values and time; the controller
   * snapshot kept unless `controllerSettings` replaces it (DF231), the settings backups unless
   * `backups` replaces them (DF233).
   */
  next(
    values: ItemValues,
    updatedAt: string,
    controllerSettings?: ControllerSettingsDTO,
    backups?: readonly ControllerSettingsBackupDTO[],
  ): AppResult<LibraryItem> {
    return LibraryItem.create({
      id: this.id,
      revision: this.revision + 1,
      updatedAt,
      values,
      parentId: this.parentId,
      controllerSettings: toOption(controllerSettings).or(this.controllerSettings),
      controllerSettingsBackups: toOption(backups).or(this.controllerSettingsBackups),
    })
  }

  /** Meta first, then the values in model order: a stable key order for files. */
  toDTO(): LibraryItemDTO {
    return {
      id: this.id,
      revision: this.revision,
      updatedAt: this.updatedAt,
      ...optionalField('parentId', this.parentId),
      ...this.values.toDTO(),
      // after the values: a long table, kept out of the way of the fields a reader looks for
      ...optionalField('controllerSettings', this.controllerSettings),
      ...optionalField('controllerSettingsBackups', this.controllerSettingsBackups),
    } as LibraryItemDTO
  }
}

/**
 * An item file: content this app does not know is `persist.newer`, never dropped
 * (docs/architecture/file-versions.md).
 */
export function readLibraryItem(raw: unknown, where: string): AppResult<LibraryItem> {
  return readKnown(LibraryItemDtoSchema, dropRetired(raw, RETIRED.library), where).andThen(
    LibraryItem.fromDTO,
  )
}

/** Shape check + model of an untrusted item that is no file (a reply). */
export function parseLibraryItem(raw: unknown, where: string): AppResult<LibraryItem> {
  return parseWith(LibraryItemDtoSchema, raw, where).andThen(LibraryItem.fromDTO)
}
