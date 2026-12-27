/**
 * `ProjectDoc` ↔ working-folder files, the archive manifest and the project load pipeline.
 * Doc: docs/architecture/persistence.md#working-folder-layout
 *
 * Pure and headless: the file system and hashing live in src/main/persistence. The layout is
 * generic over record kinds: a top-level `ProjectDoc` key listed in `collections` holds records
 * keyed by id and becomes `<key>/<id>.json`; every other top-level field goes to `project.json`.
 */
import { convertPlanRoughing, dropDesignRoughing, type RoughingDropped } from './roughing-drop'
import { freeze, type Patch } from 'immer'
import { z } from 'zod'
import { migrate, type MigrationPlan } from '../../shared/migrate'
import type { Issue } from '../../shared/errors/app-error'
import { newerContent, readKnown } from '../../shared/known'
import {
  Err,
  fail,
  None,
  Ok,
  Some,
  tryCatch,
  type AppResult,
  type Option,
} from '../../shared/result'
import { assetHashOf, isAssetPath } from './assets'
import { parseProjectDoc, type ProjectDoc } from './document'
import { loadPlans, type PlanReset, type PlanResetOptions } from './plan-reset'
import { hashPart } from '../plan/snapshot'
import { PlanDtoSchema } from '../plan/plan.dto'
import { unknownInPart, unknownInPlan, unknownInReference } from './later'
import { dropRetired, RETIRED } from './retired'

/** Pre-alpha: stays 1, no migrations (docs/conventions/error-handling/migrations.md). */
export const PROJECT_SCHEMA_VERSION = 1

/** The project's migration plan; the manifest's `schemaVersion` covers every document. */
export const projectMigrationPlan: MigrationPlan = {
  document: 'project',
  current: PROJECT_SCHEMA_VERSION,
  migrations: [],
}

export interface ProjectLayout {
  /** Top-level keys of `ProjectDoc` whose value is a record of DTOs keyed by id. */
  readonly collections: readonly string[]
}

/**
 * v0.1: `parts` and `snapshots` (task 2.5), `plans` (task 2.13); v0.2: `references` (R1); stock
 * and part PF5: `workpieces` (shared stocks).
 */
export const PROJECT_LAYOUT: ProjectLayout = {
  collections: ['parts', 'snapshots', 'plans', 'references', 'workpieces'],
}

export const PROJECT_FILE = 'project.json'
export const MANIFEST_FILE = 'manifest.json'

/** Path → JSON text of one working-folder document. */
export type FileMap = ReadonlyMap<string, string>

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/

/** JSON with sorted keys, two-space indent and a trailing newline (clean diffs). */
export function stableJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort)
    if (typeof v === 'object' && v !== null)
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
      )
    return v
  }
  return `${JSON.stringify(sort(value), null, 2)}\n`
}

/** `project.json` or `<collection>/<safe id>.json`; anything else is not part of a project. */
export function isLayoutPath(path: string, layout: ProjectLayout = PROJECT_LAYOUT): boolean {
  if (path === PROJECT_FILE) return true
  const m = /^([^/]+)\/([^/]+)\.json$/.exec(path)
  return m !== null && layout.collections.includes(m[1] ?? '') && SAFE_ID.test(m[2] ?? '')
}

/** A plain document or asset path; one with no place in the layout is a later version's. */
const isLaterPath = (path: string): boolean =>
  path !== MANIFEST_FILE &&
  /^([A-Za-z0-9_-]+\/){0,3}[A-Za-z0-9_-][A-Za-z0-9_.-]*\.[a-z0-9]+$/.test(path)

const unknownDocument = (path: string): Issue => ({
  path: [path],
  rule: 'unknownDocument',
  message: 'this version does not know this document',
})

const withoutRetired = (records: Record<string, unknown>, paths: readonly string[]) =>
  Object.fromEntries(Object.entries(records).map(([id, r]) => [id, dropRetired(r, paths)]))

function projectFields(doc: object, layout: ProjectLayout): Record<string, unknown> {
  return Object.fromEntries(Object.entries(doc).filter(([k]) => !layout.collections.includes(k)))
}

function recordsOf(doc: object, key: string): Record<string, unknown> {
  const v = (doc as Record<string, unknown>)[key]
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
}

/** One file per top-level record. */
export function docToFiles(
  doc: object,
  layout: ProjectLayout = PROJECT_LAYOUT,
): AppResult<FileMap> {
  const files = new Map<string, string>([[PROJECT_FILE, stableJson(projectFields(doc, layout))]])
  for (const key of layout.collections)
    for (const [id, record] of Object.entries(recordsOf(doc, key))) {
      if (!SAFE_ID.test(id))
        return fail('input.malformed', 'record id is not a safe file name', {
          where: 'layout.docToFiles',
          data: { collection: key },
          issues: [{ path: [key, id], rule: 'safeId', message: 'id must match [A-Za-z0-9_-]' }],
        })
      files.set(`${key}/${id}.json`, stableJson(record))
    }
  return Ok(files)
}

/**
 * Files whose content a commit may have changed, from its patches; `'all'` when a whole
 * collection or the document was replaced.
 */
export function touchedPaths(
  patches: readonly Patch[],
  layout: ProjectLayout = PROJECT_LAYOUT,
): Set<string> | 'all' {
  const paths = new Set<string>()
  for (const p of patches) {
    const [top, id] = p.path
    if (top === undefined) return 'all'
    const key = String(top)
    if (!layout.collections.includes(key)) paths.add(PROJECT_FILE)
    else if (id === undefined) return 'all'
    else paths.add(`${key}/${String(id)}.json`)
  }
  return paths
}

/** Current content of one layout file; `None` once its record no longer exists. */
export function fileContent(
  doc: object,
  path: string,
  layout: ProjectLayout = PROJECT_LAYOUT,
): Option<string> {
  if (path === PROJECT_FILE) return Some(stableJson(projectFields(doc, layout)))
  const m = /^([^/]+)\/([^/]+)\.json$/.exec(path)
  if (m === null) return None
  const records = recordsOf(doc, m[1] ?? '')
  const id = m[2] ?? ''
  return Object.hasOwn(records, id) ? Some(stableJson(records[id])) : None
}

// ---------------------------------------------------------------------------
// Manifest

/** Documents (`project.json`, records) and assets (`assets/<sha256>.stl`, never documents). */
const ManifestFileSchema = z.object({
  path: z
    .string()
    .refine((p) => isLayoutPath(p) || isAssetPath(p), 'not a project document or asset path'),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
})

const PROJECT_FORMAT = 'dfyom-project'

export const ManifestSchema = z.object({
  format: z.literal(PROJECT_FORMAT),
  schemaVersion: z.number().int(),
  projectId: z.string().regex(SAFE_ID),
  appVersion: z.string(),
  savedAt: z.iso.datetime(),
  revision: z.number().int().nonnegative(),
  files: z.array(ManifestFileSchema),
})

export type Manifest = z.output<typeof ManifestSchema>
export type ManifestFile = z.output<typeof ManifestFileSchema>

/** Version check first (a newer version is `persist.newer`), then the shape. */
export function parseManifest(raw: unknown): AppResult<Manifest> {
  if (typeof raw !== 'object' || raw === null)
    return fail('input.malformed', 'manifest is not an object', { where: 'layout.manifest' })
  const v = checkSchemaVersion(raw)
  if (v.isErr()) {
    // the version that saved it, for the window's text; never compared (versioning.md)
    const { appVersion } = raw as { appVersion?: unknown }
    return Err(
      v
        .unwrapErr()
        .withContext(
          'layout.manifest',
          typeof appVersion === 'string' ? { savedBy: appVersion } : {},
        ),
    )
  }
  if ((raw as { format?: unknown }).format !== PROJECT_FORMAT)
    return fail('input.malformed', 'not a DFYOM project', {
      issues: [{ path: ['format'], rule: 'literal', message: `must be ${PROJECT_FORMAT}` }],
      where: 'layout.manifest',
    })
  const listed = (raw as { files?: unknown }).files
  const later = (Array.isArray(listed) ? (listed as { path?: unknown }[]) : [])
    .map((f) => f?.path)
    .filter((path) => typeof path === 'string')
    .filter((path) => !isLayoutPath(path) && !isAssetPath(path) && isLaterPath(path))
  if (later.length > 0) return Err(newerContent(later.map(unknownDocument), 'layout.manifest'))
  const m = readKnown(ManifestSchema, raw, 'layout.manifest')
  if (m.isErr()) return m
  const paths = m.unwrap().files.map((f) => f.path)
  if (new Set(paths).size !== paths.length)
    return fail('input.malformed', 'manifest lists a file twice', { where: 'layout.manifest' })
  for (const f of m.unwrap().files)
    if (isAssetPath(f.path) && assetHashOf(f.path) !== f.sha256)
      return fail('input.malformed', 'asset hash does not match its name', {
        where: 'layout.manifest',
        data: { path: f.path },
      })
  return Ok(freeze(m.unwrap(), true))
}

/** Runs the (empty) migration plan: refuses a newer or missing `schemaVersion`. */
export function checkSchemaVersion(raw: unknown): AppResult<void> {
  return migrate(raw, projectMigrationPlan).map(() => undefined)
}

// ---------------------------------------------------------------------------
// Load pipeline

/**
 * Files → `ProjectDoc`: JSON.parse → assemble → `parseWith` (→ `Model.create` once domain models
 * exist). The schema version was already checked on the manifest / state.json. A plan that no
 * longer fits its schema fails alone with `plan.incompatible` (PW4), or is reset with
 * `resetPlans` (plan-reset.ts).
 */
export function loadProjectFiles(
  files: FileMap,
  layout: ProjectLayout = PROJECT_LAYOUT,
  opts: PlanResetOptions = {},
): AppResult<ProjectDoc> {
  return loadProjectFilesReset(files, layout, opts).map((r) => r.doc)
}

/**
 * `loadProjectFiles` that also says which plans it reset (`resetPlans`) and which parts lost
 * their design roughing (PW8, roughing-drop.ts: the caller marks the project modified).
 */
export function loadProjectFilesReset(
  files: FileMap,
  layout: ProjectLayout = PROJECT_LAYOUT,
  opts: PlanResetOptions = {},
): AppResult<{
  doc: ProjectDoc
  reset: readonly PlanReset[]
  roughingDropped: readonly RoughingDropped[]
}> {
  const where = 'layout.load'
  let project: unknown
  const raw: Record<string, Record<string, unknown>> = {}
  for (const key of layout.collections) raw[key] = {}
  for (const [path, text] of files) {
    if (!isLayoutPath(path, layout))
      return isLaterPath(path)
        ? Err(newerContent([unknownDocument(path)], where))
        : fail('input.malformed', 'unknown file in project', { where, data: { path } })
    const json = tryCatch(() => JSON.parse(text) as unknown, 'input.malformed', 'invalid JSON')
    if (json.isErr()) return Err(json.unwrapErr().withContext(where, { path }))
    if (path === PROJECT_FILE) {
      project = json.unwrap()
      continue
    }
    const [key = '', file = ''] = path.split('/')
    const records = raw[key]
    if (records !== undefined) records[file.slice(0, -'.json'.length)] = json.unwrap()
  }
  if (typeof project !== 'object' || project === null || Array.isArray(project))
    return fail('input.malformed', 'project.json is missing or not an object', { where })
  const p = project as Record<string, unknown>
  // PF5: no shared stock, no `workpieces` key (the document as before)
  const { plans: savedPlans = {}, workpieces = {}, ...others } = raw
  const oldPlans = withoutRetired(savedPlans, RETIRED.plans)
  // PW8: Design's former roughing is dropped (roughing is a Plan pass now); a plan's roughing
  // operations become Roughing passes, so it cuts as before
  const roughing = dropDesignRoughing(withoutRetired(others['parts'] ?? {}, RETIRED.parts))
  const rawPlans: Record<string, unknown> = { ...oldPlans }
  const dropped = new Map(roughing.dropped.map((d) => [d.partId, d]))
  for (const [id, record] of Object.entries(oldPlans)) {
    const converted = convertPlanRoughing(record)
    if (converted === undefined) continue
    rawPlans[id] = converted
    const design = converted['design'] as Record<string, unknown>
    const partId = typeof design['partId'] === 'string' ? design['partId'] : ''
    const partName = (others['parts']?.[partId] as { name?: unknown } | undefined)?.name
    const entry = dropped.get(partId) ?? {
      partId,
      name: typeof partName === 'string' ? partName : partId,
    }
    const name = typeof converted['name'] === 'string' ? converted['name'] : id
    dropped.set(partId, { ...entry, plans: [...(entry.plans ?? []), { planId: id, name }] })
  }
  const rest = {
    ...others,
    parts: roughing.parts,
    snapshots: withoutRetired(others['snapshots'] ?? {}, RETIRED.snapshots),
    ...(Object.keys(workpieces).length > 0 ? { workpieces } : {}),
  }
  // the plans load on their own (PW4): one that doesn't fit blocks only itself
  const parsed = parseProjectDoc({ ...p, ...rest, plans: {} }, where)
  const readPlans = Object.fromEntries(
    Object.entries(rawPlans).map(([id, r]) => [id, readKnown(PlanDtoSchema, r, where)]),
  )
  // content of a newer version anywhere: the file is not this app's to reset, nor a plan of it
  const newer = (r: AppResult<unknown>): readonly Issue[] =>
    r.isErr() && r.unwrapErr().code === 'persist.newer' ? r.unwrapErr().issues : []
  const each = (
    key: string,
    records: object,
    unknown: (r: unknown, id: string) => readonly Issue[],
  ) =>
    Object.entries(records).flatMap(([id, r]) =>
      unknown(r, id).map((i) => ({ ...i, path: [key, id, ...i.path] })),
    )
  const unknown = [
    ...newer(parsed),
    ...each('parts', roughing.parts, unknownInPart),
    ...each('references', others['references'] ?? {}, unknownInReference),
    ...each('plans', rawPlans, (r, id) => [...newer(readPlans[id]!), ...unknownInPlan(r)]),
  ]
  if (unknown.length > 0) return Err(newerContent(unknown, where))
  const base = parsed.mapErr((e) =>
    e.withContext(INCOMPATIBLE_PROJECT, {
      ...(typeof p['name'] === 'string' ? { name: p['name'] } : {}),
      ...(p['unitSystem'] === 'mm' || p['unitSystem'] === 'inch'
        ? { unitSystem: p['unitSystem'] }
        : {}),
    }),
  )
  if (base.isErr()) return Err(base.unwrapErr())
  const plans = loadPlans(rawPlans, readPlans, base.unwrap(), opts)
  if (plans.isErr()) return Err(plans.unwrapErr().withContext(where))
  const { plans: loaded, reset } = plans.unwrap()
  // a converted plan's design copy lost its roughing: its hash follows `taken`
  for (const d of dropped.values())
    for (const { planId } of d.plans ?? []) {
      const plan = Object.hasOwn(loaded, planId) ? loaded[planId] : undefined
      if (plan !== undefined)
        loaded[planId] = { ...plan, design: { ...plan.design, hash: hashPart(plan.design.taken) } }
    }
  return Ok({
    doc: freeze({ ...base.unwrap(), plans: loaded }, true),
    reset,
    roughingDropped: [...dropped.values()],
  })
}

/**
 * Frame of a load error whose documents parse as JSON but no longer fit the current schemas
 * (pre-alpha: data of an earlier version, e.g. a chamfer saved before D45). Data: the old
 * `name` and `unitSystem` when `project.json` still has them. Such a project file is reset after
 * the user confirms, never repaired (docs/architecture/persistence.md#open, hardening B6).
 */
export const INCOMPATIBLE_PROJECT = 'project.incompatible'

export function isIncompatibleProject(e: {
  readonly frames: readonly { readonly where: string }[]
}): boolean {
  return e.frames.some((f) => f.where === INCOMPATIBLE_PROJECT)
}
