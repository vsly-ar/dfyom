/**
 * Library commands `library.{stock,tool,machine,workholding,cuttingPreset}.{add,update,remove}` and
 * queries `.get`/`.list` (cuttingPreset: `.list` only, PW12) (workholding: built-ins and the default rule, workholding-library.md#agent-api);
 * the GRBL `$$` import `library.machine.settings.{preview,import}` (library.md#grbl--import).
 * Doc: docs/architecture/library.md#storage, docs/architecture/commands.md
 *
 * `effect` commands: written to disk at once, not undoable, no history entry, still logged.
 * They never touch `ProjectDoc`; the library is `ctx.services.library`. `add`/`update` take
 * quantities as strings (bare numbers in `units`) and store the parsed DTOs.
 */
import { z } from 'zod'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { Services } from '../commands/context'
import { defineCommand, defineQuery, type AnyCommand, type QueryDef } from '../commands/define'
import { listedAs } from '../commands/json-schema'
import { ItemIdSchema, ItemMetaDtoSchema, type LibraryItemKind } from './item'
import type { ItemLoadError, Library } from './library'
import {
  valuesFromDTO,
  type ItemValues,
  type ItemValuesDTO,
  type LibraryItem,
} from './library-item'
import {
  applySettingsChanges,
  machineSettingsDiff,
  SKIP_RULES,
  type SettingsDiff,
} from './grbl-import'
import {
  ControllerSettingsBackupsSchema,
  ControllerSettingsDtoSchema,
  settingsRecord,
} from './controller-settings'
import { MachineValuesDtoSchema, type MachineValuesDTO } from './machine.dto'
import { parseSettingsText } from '../run/grbl/settings'
import { PassPresetValuesDtoSchema } from './cutting-preset.dto'
import { refuseUnlessExperimental } from './experimental'
import { StockInputDtoSchema, stockFromInput, stockWith, type StockInputDTO } from './stock.dto'
import {
  itemToApi,
  ToolApiValuesDtoSchema,
  toolFromApi,
  type LibraryItemApiDTO,
  type ToolApiValuesDTO,
} from './tool-api'
import { followRecommended } from '../feeds-speeds/preset'
import { valuesFromInput, valuesInputSchema } from './values-input'
import {
  WorkholdingValuesDtoSchema,
  WORKHOLDING_TYPES,
  type WorkholdingValuesDTO,
} from './workholding.dto'
import { withTypeDefaults } from './workholding'
import {
  builtinWorkholding,
  defaultWorkholding,
  isBuiltinWorkholding,
  lookupWorkholding,
} from './workholding-builtins'
import { UnitSystemSchema, type ProjectDoc, type UnitSystem } from '../project/document'

/** A file that does not load, with the name it holds. */
const LoadErrorSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  code: z.string(),
  message: z.string(),
})
const loadError = (e: ItemLoadError): z.output<typeof LoadErrorSchema> => ({
  id: e.id,
  ...(e.name === undefined ? {} : { name: e.name }),
  code: e.error.code,
  message: e.error.message,
})

/** Stored values without `kind` (the command name says it). */
const VALUES = {
  stock: StockInputDtoSchema,
  tool: ToolApiValuesDtoSchema.omit({ kind: true }),
  machine: MachineValuesDtoSchema.omit({ kind: true }),
  workholding: WorkholdingValuesDtoSchema.omit({ kind: true }),
  cuttingPreset: PassPresetValuesDtoSchema.omit({ kind: true }),
}

/** Command args take quantities as strings (library.md#command-input); results are stored DTOs. */
/** The project unit system's values without its description ("Project display unit system"). */
const LIBRARY_UNITS = z.enum(UnitSystemSchema.options)
// No description: the primer's quantities line says bare numbers take the units arg.
const UNITS_ARG = LIBRARY_UNITS.default('mm')

const ITEM_RESULTS = {
  stock: stockWith(ItemMetaDtoSchema.shape),
  tool: ToolApiValuesDtoSchema.extend(ItemMetaDtoSchema.shape),
  // DF231: results carry the controller's `$$` snapshot (output only: no tools/list cost)
  machine: MachineValuesDtoSchema.extend(ItemMetaDtoSchema.shape).extend({
    controllerSettings: ControllerSettingsDtoSchema.optional().describe(
      "The controller's $$ as last read on a serial connect or imported",
    ),
    // DF233: the $$ saved before each settings write (output only)
    controllerSettingsBackups: ControllerSettingsBackupsSchema.optional().describe(
      "The controller's $$ saved before each settings write, newest first",
    ),
  }),
  workholding: WorkholdingValuesDtoSchema.extend(ItemMetaDtoSchema.shape),
  cuttingPreset: PassPresetValuesDtoSchema.extend(ItemMetaDtoSchema.shape),
}

/**
 * DF1563: what an accepted tool will lack later, said when it is saved (output only, never stored).
 * Doc: docs/architecture/library.md#warnings-when-a-tool-is-saved
 */
const ToolWarningsSchema = z
  .array(
    z.object({ code: z.literal('noToolMaterial'), path: z.array(z.string()), message: z.string() }),
  )
  .optional()
  .describe('What this tool will lack in a plan; the tool is saved')

/**
 * The calculator has no data for a tool of unknown material (`cuttingContext` in
 * feeds-speeds/suggest.ts): a drill counts as HSS there, and a brush has its own rules.
 */
function toolWarnings(values: ItemValues): z.output<typeof ToolWarningsSchema> {
  if (values.kind !== 'tool' || values.type === 'drill' || values.type === 'brush') return undefined
  const material = values.toolMaterial.unwrapOr('other')
  if (material !== 'other') return undefined
  const is = values.toolMaterial.isSome() ? 'is other' : 'is not set'
  const presets =
    values.presets.length === 0
      ? 'and the tool has no presets'
      : "so a plan has them only from the tool's presets"
  return [
    {
      code: 'noToolMaterial',
      path: ['toolMaterial'],
      message: `toolMaterial ${is}: the calculator has no spindle speed or feeds for this tool, ${presets}. A plan operation without them cannot be exported. Set toolMaterial to carbide or hss (library.tool.update), or enter the values in the plan.`,
    },
  ]
}

/**
 * DF198 BH1: `library.machine.get` adds the bed's derived holes (output only, so no tools/list
 * cost; docs/modes/bed-hole-pattern.md#agent-api).
 */
const MachineGetResult = ITEM_RESULTS.machine.extend({
  holes: z
    .array(z.object({ label: z.string(), x: z.number(), y: z.number() }))
    .optional()
    .describe('The bed holes with their labels, mm from the travel left/front ends'),
})

/** The item as `get` returns it: a machine with a bed pattern adds its holes. */
function getResult(item: LibraryItem): LibraryItemApiDTO {
  const dto = itemToApi(item.toDTO())
  if (item.values.kind !== 'machine' || item.values.bed.isNone()) return dto
  return { ...dto, holes: item.values.bedHoles() } as unknown as LibraryItemApiDTO
}

const LABEL: Record<LibraryItemKind, string> = {
  stock: 'stock',
  tool: 'tool',
  machine: 'machine',
  workholding: 'workholding device',
  cuttingPreset: 'cutting preset',
}

/**
 * The workholding `values` description: which type takes which field, said once (no field
 * descriptions; workholding-library.md#agent-api).
 */
const WORKHOLDING_VALUES_HELP =
  'Per type: toeClamp width, length (toe to heel), top (over stock top), gripMin, gripMax, stud; vise jawWidth, jawThickness, jawHeight, maxOpening, soft; screw headDiameter, headHeight (over stock top), thread; block length, width, height; base baseType, sacrificial, thickness; surface surfaceType'

/**
 * Fields set in Run or the Library window, hardly by an agent, in words on the add tool (DF234
 * before LZ7: room in tools/list, llm-api.md#schemas); the full schema validates them and is served
 * by dfyom://schema/library.machine.add. FR7 (proposal-fits-and-repeats.md#room-in-toolslist): the
 * nested groups `probe`, `holder`, `bed` and `laser` point to `library.machine.get` (it lists a set
 * group in full) and to the full schema; a refusal names the field it expects.
 */
const AS_GET = 'As library.machine.get shows; in full at dfyom://schema/library.machine.add'
const MACHINE_FIELDS_HELP = {
  probe: AS_GET,
  workArea: 'Marked reachable extents (MPos), set in Run: x?/y?/z? {min?, max?}',
  toolChange: 'G53 {z?, x?, y?}, x with y; unset = Z travel top over touch-off spot',
  toolSetter: 'Tool setter spot {x, y}, machine X/Y',
  holder: AS_GET,
  bed: AS_GET,
  laser: AS_GET,
} as const

/** The machine's input schema as the add tool lists it. */
const listedMachineValues = (values: z.ZodType): z.ZodType =>
  values instanceof z.ZodObject
    ? values.extend(
        Object.fromEntries(
          Object.entries(MACHINE_FIELDS_HELP).map(([k, help]) => [
            k,
            z.looseObject({}).optional().describe(help),
          ]),
        ),
      )
    : values

/** `update` and `remove` refuse a built-in item (workholding-library.md#built-in-items). */
function refuseBuiltin(kind: LibraryItemKind, id: string, where: string): AppResult<void> {
  if (kind !== 'workholding' || !isBuiltinWorkholding(id)) return Ok(undefined)
  return fail('input.malformed', `${id} is a built-in item; add a copy instead`, {
    issues: [{ path: ['id'], rule: 'builtIn', message: 'built-in items are read-only' }],
    where,
  })
}

/**
 * DF161: the values of the open project's snapshot `id` of `kind` (a copied project's tools and
 * machine added to another library). Doc: docs/architecture/library.md#snapshots
 */
function snapshotValues(doc: ProjectDoc, kind: LibraryItemKind, id: string): AppResult<ItemValues> {
  const snap = Object.hasOwn(doc.snapshots, id) ? doc.snapshots[id] : undefined
  if (snap?.kind !== kind)
    return fail('input.malformed', `no ${LABEL[kind]} snapshot ${id} in the open project`, {
      issues: [
        {
          path: ['fromSnapshot'],
          rule: 'unknownSnapshot',
          message: `must be a ${LABEL[kind]} snapshot of the open project`,
          params: { actual: id, ...(snap === undefined ? {} : { kind: snap.kind }) },
        },
      ],
    })
  return valuesFromDTO(snap.values).mapErr((e) => e.prefixIssues('fromSnapshot'))
}

function libraryOf(services: Services, where: string): AppResult<Library> {
  return services.library === undefined
    ? fail('internal.unexpected', 'no library service configured', { where })
    : Ok(services.library)
}

function forKind(kind: LibraryItemKind): { commands: AnyCommand[]; queries: QueryDef[] } {
  const label = LABEL[kind]
  // quantities as strings: the primer says so once (tools/list budget)
  const values = valuesInputSchema(VALUES[kind])
  const valuesArg: z.ZodType<object> = (
    kind === 'workholding' ? values.describe(WORKHOLDING_VALUES_HELP) : values
  ) as z.ZodType<object>
  /**
   * Parsed quantities, `kind`, recommended presets following the calculator (tools,
   * library.md#recommended-presets), then the model (all issues below `values`).
   */
  const modelValues = (values: object, units: UnitSystem) =>
    valuesFromInput(VALUES[kind], values, units, ['values']).andThen((v) => {
      if (kind === 'stock')
        return stockFromInput(v as StockInputDTO)
          .andThen(valuesFromDTO)
          .mapErr((e) => e.prefixIssues('values'))
      let dto = toValuesDTO(v as object)
      if (dto.kind === 'tool') {
        const followed = followRecommended(dto, units)
        if (followed.issues.length > 0)
          return fail('model.invariant', 'a recommended preset has no calculator data', {
            issues: followed.issues.map((i) => ({ ...i, path: ['values', ...i.path] })),
          })
        dto = followed.values
      }
      if (dto.kind === 'workholding') dto = withTypeDefaults(dto)
      return valuesFromDTO(dto).mapErr((e) => e.prefixIssues('values'))
    })
  const itemResult: z.ZodType<LibraryItemApiDTO> = ITEM_RESULTS[kind]
  const savedResult: z.ZodType<LibraryItemApiDTO> =
    kind === 'tool' ? ITEM_RESULTS.tool.extend({ warnings: ToolWarningsSchema }) : itemResult
  const saved = (item: LibraryItem): LibraryItemApiDTO => {
    const warnings = toolWarnings(item.values)
    const dto = itemToApi(item.toDTO())
    return warnings === undefined ? dto : ({ ...dto, warnings } as unknown as LibraryItemApiDTO)
  }
  const toValuesDTO = (v: object) =>
    // a tool's `maxStickout` is stored as `stickout` (DF945)
    kind === 'tool'
      ? toolFromApi({ ...v, kind } as ToolApiValuesDTO)
      : ({ ...v, kind } as ItemValuesDTO)
  const now = (ms: number) => new Date(ms).toISOString()

  const addArgs = z.object({
    values: valuesArg.optional(),
    // DF161: a copied project's tools and machine on another library
    // no description: the primer's library line (llm-api.md#schemas, headroom 6)
    fromSnapshot: z.string().min(1).optional(),
    units: UNITS_ARG,
    parentId: ItemIdSchema.optional().describe('Add as a variant of this root stock'),
  })
  const add = defineCommand({
    kind: 'effect',
    name: `library.${kind}.add`,
    summary: `Add a ${label} to the library.`,
    title: () => `Add ${label} to library`,
    machine: false,
    // stock variants (library.md#stock-variants-df13): only the stock add lists a parent
    args:
      kind === 'stock'
        ? addArgs
        : kind === 'cuttingPreset'
          ? // PW12: no snapshots of presets (tools/list budget)
            (addArgs.omit({ parentId: true, fromSnapshot: true }) as typeof addArgs)
          : (addArgs.omit({ parentId: true }) as typeof addArgs),
    ...(kind === 'machine' ? { listedArgs: { values: listedMachineValues(values) } } : {}),
    result: savedResult,
    async run(doc, args, ctx) {
      const where = `library.${kind}.add`
      const lib = libraryOf(ctx.services, where)
      if (lib.isErr()) return lib
      const values =
        args.fromSnapshot === undefined
          ? args.values === undefined
            ? fail('input.malformed', 'give values or fromSnapshot', {
                issues: [
                  { path: ['values'], rule: 'required', message: 'give values or fromSnapshot' },
                ],
                where,
              })
            : modelValues(args.values, args.units)
          : args.values !== undefined
            ? fail('input.malformed', 'give values or fromSnapshot, not both', {
                issues: [
                  {
                    path: ['fromSnapshot'],
                    rule: 'notWithValues',
                    message: 'give values or fromSnapshot, not both',
                  },
                ],
                where,
              })
            : snapshotValues(doc, kind, args.fromSnapshot)
      if (values.isErr()) return Err(values.unwrapErr().withContext(where))
      const allowed = refuseUnlessExperimental(ctx.services, values.unwrap(), undefined, where)
      if (allowed.isErr()) return Err(allowed.unwrapErr())
      const item = await lib.unwrap().add(values.unwrap(), {
        // ids are lowercase file names: a cutting preset's are `preset-<uuid>` (PW12)
        id: ctx.ids.next(kind === 'cuttingPreset' ? 'preset' : kind),
        updatedAt: now(ctx.clock.now()),
        parentId: args.parentId,
      })
      return item.map(saved).mapErr((e) => e.withContext(where))
    },
  })

  const update = defineCommand({
    kind: 'effect',
    name: `library.${kind}.update`,
    summary: `Replace the values of a library ${label}.`,
    title: () => `Update library ${label}`,
    machine: false,
    args: z.object({
      id: ItemIdSchema,
      // no description: the primer's library line says it (tools/list budget, WL1)
      revision: z.number().int().min(1),
      values: valuesArg,
      units: UNITS_ARG,
    }),
    // listed in full on library.<kind>.add only (tools/list budget, llm-api.md#schemas)
    listedArgs: { values: listedAs('object', `library.${kind}.add values (all of them)`) },
    result: savedResult,
    async run(_doc, args, ctx) {
      const where = `library.${kind}.update`
      const builtIn = refuseBuiltin(kind, args.id, where)
      if (builtIn.isErr()) return Err(builtIn.unwrapErr())
      const lib = libraryOf(ctx.services, where)
      if (lib.isErr()) return lib
      const values = modelValues(args.values, args.units)
      if (values.isErr()) return Err(values.unwrapErr().withContext(where))
      const was = kind === 'stock' ? lib.unwrap().lookup('stock', args.id) : undefined
      const allowed = refuseUnlessExperimental(
        ctx.services,
        values.unwrap(),
        was?.state === 'found' ? was.item.values : undefined,
        where,
      )
      if (allowed.isErr()) return Err(allowed.unwrapErr())
      const item = await lib
        .unwrap()
        .update(args.id, args.revision, values.unwrap(), now(ctx.clock.now()))
      return item.map(saved)
    },
  })

  const remove = defineCommand({
    kind: 'effect',
    name: `library.${kind}.remove`,
    summary: `Delete a ${label} from the library; projects keep their snapshots.`,
    title: () => `Remove ${label} from library`,
    machine: false,
    args: z.object({
      id: ItemIdSchema,
      revision: z.number().int().min(1).optional(),
      confirm: z.literal(true), // the primer says what confirm: true asserts (llm-api.md#schemas)
    }),
    result: z.object({ id: z.string() }),
    async run(_doc, args, ctx) {
      const builtIn = refuseBuiltin(kind, args.id, `library.${kind}.remove`)
      if (builtIn.isErr()) return Err(builtIn.unwrapErr())
      const lib = libraryOf(ctx.services, `library.${kind}.remove`)
      if (lib.isErr()) return lib
      const r = await lib.unwrap().remove(kind, args.id, args.revision)
      return r.map(() => ({ id: args.id }))
    },
  })

  const get = defineQuery({
    name: `library.${kind}.get`,
    summary: `Get one library ${label} with its revision.`,
    readsDocument: false,
    args: z.object({ id: ItemIdSchema }),
    result: kind === 'machine' ? (MachineGetResult as z.ZodType<LibraryItemApiDTO>) : itemResult,
    run(_doc, args, ctx) {
      const where = `library.${kind}.get`
      const lib = libraryOf(ctx.services, where)
      if (lib.isErr()) return lib
      const found = lib.unwrap().lookup(kind, args.id)
      if (found.state === 'found') return Ok(getResult(found.item))
      if (found.state === 'unreadable') {
        const err = lib
          .unwrap()
          .list(kind)
          .errors.find((e) => e.id === args.id)
        if (err !== undefined) return Err(err.error.withContext(where, { id: args.id }))
      }
      return fail('input.malformed', `${label} ${args.id} does not exist`, {
        issues: [{ path: ['id'], rule: 'unknownItem', message: 'no such library item' }],
        where,
      })
    },
  })

  const list = defineQuery({
    name: `library.${kind}.list`,
    summary: `List all library ${label} items, and files that do not load with their error.`,
    readsDocument: false,
    args: z.object({}),
    result: z.object({
      items: z.array(itemResult),
      errors: z.array(LoadErrorSchema),
    }),
    run(_doc, _args, ctx) {
      const lib = libraryOf(ctx.services, `library.${kind}.list`)
      if (lib.isErr()) return lib
      const l = lib.unwrap().list(kind)
      return Ok({
        items: l.items.map((i) => itemToApi(i.toDTO())),
        errors: l.errors.map(loadError),
      })
    },
  })

  if (kind === 'workholding')
    return { commands: [add, update, remove], queries: workholdingQueries() }
  // PW12: a cutting preset is read from the list (no get: tools/list budget, `get` folded)
  if (kind === 'cuttingPreset') return { commands: [add, update, remove], queries: [list] }
  return { commands: [add, update, remove], queries: [get, list] }
}

// ── workholding get/list: built-ins and the default rule (workholding-library.md#agent-api) ──

const WorkholdingResult = ITEM_RESULTS.workholding.extend({
  builtIn: z.literal(true).optional().describe('Read-only; add a copy to change it'),
  isDefault: z
    .literal(true)
    .optional()
    .describe("Its type's default (a user item marked default, else the built-in)"),
})
type WorkholdingResultDTO = z.output<typeof WorkholdingResult>

const LIST_UNITS = UnitSystemSchema.default('mm').describe("Built-ins' value set")

function workholdingQueries(): QueryDef[] {
  const withFlags = (item: LibraryItem, userItems: readonly LibraryItem[], units: UnitSystem) => {
    const dto = item.toDTO() as WorkholdingResultDTO
    const type = (dto as WorkholdingValuesDTO).type
    const def = defaultWorkholding(userItems, type, units)
    return {
      ...dto,
      ...(isBuiltinWorkholding(item.id) ? { builtIn: true as const } : {}),
      ...(def.isSome() && def.unwrap().id === item.id ? { isDefault: true as const } : {}),
    }
  }

  const get = defineQuery({
    name: 'library.workholding.get',
    summary: 'Get a workholding device (library or built-in).',
    readsDocument: false,
    args: z.object({ id: ItemIdSchema, units: LIBRARY_UNITS.default('mm') }),
    result: WorkholdingResult,
    run(_doc, args, ctx) {
      const where = 'library.workholding.get'
      const lib = libraryOf(ctx.services, where)
      if (lib.isErr()) return lib
      const l = lib.unwrap()
      const found = lookupWorkholding(l, args.id, args.units)
      if (found.state === 'found')
        return Ok(withFlags(found.item, l.list('workholding').items, args.units))
      if (found.state === 'unreadable') {
        const err = l.list('workholding').errors.find((e) => e.id === args.id)
        if (err !== undefined) return Err(err.error.withContext(where, { id: args.id }))
      }
      return fail('input.malformed', `workholding device ${args.id} does not exist`, {
        issues: [{ path: ['id'], rule: 'unknownItem', message: 'no such library item' }],
        where,
      })
    },
  })

  const list = defineQuery({
    name: 'library.workholding.list',
    summary: 'List workholding devices (library, then built-ins) and files that do not load.',
    readsDocument: false,
    args: z.object({ type: z.enum(WORKHOLDING_TYPES).optional(), units: LIST_UNITS }),
    result: z.object({
      items: z.array(WorkholdingResult),
      errors: z.array(LoadErrorSchema),
    }),
    run(_doc, args, ctx) {
      const lib = libraryOf(ctx.services, 'library.workholding.list')
      if (lib.isErr()) return lib
      const l = lib.unwrap().list('workholding')
      const ofType = (i: LibraryItem) =>
        args.type === undefined || (i.values.kind === 'workholding' && i.values.type === args.type)
      const items = [...l.items, ...builtinWorkholding(args.units)].filter(ofType)
      return Ok({
        items: items.map((i) => withFlags(i, l.items, args.units)),
        errors: l.errors.map(loadError),
      })
    },
  })

  return [get, list]
}

// ── GRBL `$$` import (library.md#grbl--import) ──────────────────────────────────────────

const SETTINGS_TEXT = z
  .string()
  .min(1)
  .max(100_000)
  .describe('Pasted GRBL `$$` output (any sender); other lines ignored')

const ChangeSchema = z.object({
  setting: z.string().describe('e.g. $110'),
  field: z.string().describe('Machine field path, e.g. maxFeedRate.x'),
  value: z.number().describe('As GRBL printed it (mm, mm/min, mm/s², rpm)'),
  from: z.string().nullable().describe('Stored value with unit; null = not set'),
  to: z.string().describe('Value to store, with unit'),
  together: z.array(z.string()).optional().describe('Accept these settings together'),
})

const DiffSchema = z.object({
  read: z.number().int().describe('Settings found in the text'),
  changes: z.array(ChangeSchema),
  unchanged: z.array(z.string()),
  skipped: z.array(
    z.object({
      setting: z.string(),
      field: z.string(),
      value: z.number(),
      rule: z
        .enum(SKIP_RULES)
        .describe(
          'manualSpindle: $30/$31 need a gcode spindle; allAxes: all three axes or none; zHomesDown: $23 homes Z down, not supported; laserMode: $32=1, so $30/$31 are the laser range',
        ),
    }),
  ),
  ignored: z.array(z.number().int()).describe('Settings DFYOM does not use'),
})

const publicDiff = (d: SettingsDiff): z.output<typeof DiffSchema> => ({
  ...d,
  changes: d.changes.map(({ stored: _s, together, ...c }) =>
    together === undefined ? c : { ...c, together: [...together] },
  ),
  unchanged: [...d.unchanged],
  skipped: [...d.skipped],
  ignored: [...d.ignored],
})

/** The machine and the diff of `text` against it. */
function settingsDiff(
  services: Services,
  id: string,
  text: string,
  where: string,
): AppResult<{
  lib: Library
  values: MachineValuesDTO
  diff: SettingsDiff
  settings: ReadonlyMap<number, number>
}> {
  const lib = libraryOf(services, where)
  if (lib.isErr()) return Err(lib.unwrapErr())
  const found = lib.unwrap().lookup('machine', id)
  if (found.state !== 'found')
    return fail('input.malformed', `machine ${id} does not exist or does not load`, {
      issues: [
        {
          path: ['id'],
          rule: found.state === 'missing' ? 'unknownItem' : 'unreadableItem',
          message: found.state === 'missing' ? 'no such library item' : 'item file does not load',
        },
      ],
      where,
    })
  const parsed = parseSettingsText(text)
  if (parsed.settings.size === 0)
    return fail('input.malformed', 'no GRBL settings ($n=value lines) in the text', {
      issues: [{ path: ['text'], rule: 'noSettings', message: 'no $n=value lines found' }],
      where,
    })
  const values = found.item.values.toDTO() as MachineValuesDTO
  return Ok({
    lib: lib.unwrap(),
    values,
    diff: machineSettingsDiff(values, parsed.settings),
    settings: parsed.settings,
  })
}

const settingsPreview = defineQuery({
  name: 'library.machine.settings.preview',
  summary:
    'Compare pasted GRBL $$ output with a library machine: changes, unchanged, skipped and why, ignored settings. Never writes to GRBL. Apply with library.machine.settings.import { id, revision, text, accept: ["$110"] }.',
  readsDocument: false,
  args: z.object({ id: ItemIdSchema, text: SETTINGS_TEXT }),
  result: DiffSchema,
  run(_doc, args, ctx) {
    return settingsDiff(ctx.services, args.id, args.text, 'library.machine.settings.preview').map(
      (r) => publicDiff(r.diff),
    )
  },
})

const settingsImport = defineCommand({
  kind: 'effect',
  name: 'library.machine.settings.import',
  summary:
    'Apply accepted changes of pasted GRBL $$ output to a library machine; never writes GRBL.',
  title: () => 'Import GRBL settings into library machine',
  // DF1205: the preview names it (llm-api.md#schemas)
  listed: false,
  machine: false,
  args: z.object({
    id: ItemIdSchema,
    revision: z.number().int().min(1).describe('Revision you read; stale → command.conflict'),
    text: SETTINGS_TEXT,
    accept: z
      .array(z.string())
      .describe('Settings to apply, from preview changes (e.g. ["$110"]); [] keeps $$ only'),
  }),
  result: z.object({ item: ITEM_RESULTS.machine, applied: z.array(z.string()) }),
  async run(_doc, args, ctx) {
    const where = 'library.machine.settings.import'
    const r = settingsDiff(ctx.services, args.id, args.text, where)
    if (r.isErr()) return Err(r.unwrapErr())
    const { lib, values, diff, settings } = r.unwrap()
    const next = applySettingsChanges(values, diff, args.accept)
      .andThen((v) => valuesFromDTO(v).mapErr((e) => e.prefixIssues('values')))
      .mapErr((e) => e.withContext(where))
    if (next.isErr()) return Err(next.unwrapErr())
    const now = new Date(ctx.clock.now()).toISOString()
    // DF231: the pasted $$ becomes the machine's controller snapshot, in the same write
    const item = await lib.update(args.id, args.revision, next.unwrap(), now, {
      settings: settingsRecord(settings),
      capturedAt: now,
      source: 'import',
    })
    const applied = diff.changes.map((c) => c.setting).filter((s) => args.accept.includes(s))
    return item.map((i) => ({ item: i.toDTO() as z.output<typeof ITEM_RESULTS.machine>, applied }))
  },
})

const ALL = (['stock', 'tool', 'machine', 'workholding', 'cuttingPreset'] as const).map(forKind)

export const LIBRARY_COMMANDS: readonly AnyCommand[] = [
  ...ALL.flatMap((k) => k.commands),
  settingsImport,
]
export const LIBRARY_QUERIES: readonly QueryDef[] = [
  ...ALL.flatMap((k) => k.queries),
  settingsPreview,
]
