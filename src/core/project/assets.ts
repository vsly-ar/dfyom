/**
 * Project assets: binary files stored as given under `assets/`, named by their content hash.
 * Doc: docs/architecture/persistence.md#assets-and-references-v02
 *
 * Pure and headless: naming rules and the scans that decide which assets a project still needs.
 * Copying, hashing and streaming live in src/main/persistence.
 */
import type { HistoryView } from '../commands/context'

/** Folder of the assets inside `work/` and the archive. */
export const ASSET_DIR = 'assets'

/**
 * Lower-case hex sha256 of the file bytes plus the extension: `.stl` (v0.2), `.step` (v0.6, the
 * STEP file a reference's meshes come from, ADR 0022), `.ttf` and `.otf` (a text's outline font,
 * docs/modes/text.md).
 */
export const ASSET_NAME = /^[0-9a-f]{64}\.(stl|step|ttf|otf)$/

/** `assets/<sha256>.<stl|step|ttf|otf>`, the path records and the manifest use. */
export const ASSET_PATH = /^assets\/[0-9a-f]{64}\.(stl|step|ttf|otf)$/

/** A mesh asset: what a reference's `asset.path` names. */
export const STL_ASSET_PATH = /^assets\/[0-9a-f]{64}\.stl$/

export type AssetFormat = 'stl' | 'step' | 'ttf' | 'otf'

/**
 * Largest asset a project stores: the import limit, and the per-asset limit when an archive is
 * read. Doc: docs/architecture/persistence.md#assets-and-references-v02
 */
export const MAX_ASSET_BYTES = 512 * 1024 * 1024

/**
 * All assets of an archive together, counted while reading (the assets' zip-bomb guard; the
 * documents keep their own 512 MB guard). Below 4 GiB, so archives never need Zip64.
 */
export const MAX_ASSETS_TOTAL_BYTES = 2 * 1024 * 1024 * 1024

export function isAssetName(name: string): boolean {
  return ASSET_NAME.test(name)
}

export function isAssetPath(path: string): boolean {
  return ASSET_PATH.test(path)
}

/** `assets/<sha256>.<format>`. */
export function assetPathOf(sha256: string, format: AssetFormat): string {
  return `${ASSET_DIR}/${sha256}.${format}`
}

/** The sha256 an asset path names (its file name without the extension). */
export function assetHashOf(path: string): string {
  const name = path.slice(ASSET_DIR.length + 1)
  return name.slice(0, name.indexOf('.'))
}

/** An asset stored in the working folder, as `ProjectSession.importAsset` returns it. */
export interface AssetRef {
  readonly path: string
  readonly sha256: string
  readonly size: number
}

/**
 * Every asset path named anywhere in `value` (deep scan of strings). Conservative on purpose:
 * a string that names an asset keeps the file, so a scan can never drop data still referenced.
 */
export function assetPathsIn(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (typeof value === 'string') {
    if (isAssetPath(value)) into.add(value)
  } else if (Array.isArray(value)) for (const v of value) assetPathsIn(v, into)
  else if (typeof value === 'object' && value !== null)
    for (const v of Object.values(value)) assetPathsIn(v, into)
  return into
}

/**
 * Assets the document's records reference: `references/*.asset.path` (v0.2) and the font of a
 * text feature (docs/modes/text.md). A feature's other fields are not scanned: its text is the
 * user's and may say anything.
 */
export function referencedAssets(doc: {
  readonly references?: unknown
  readonly parts?: unknown
}): Set<string> {
  const out = assetPathsIn(doc.references)
  for (const part of Object.values((doc.parts ?? {}) as Record<string, unknown>)) {
    const features = (part as { features?: unknown } | null)?.features
    if (!Array.isArray(features)) continue
    for (const f of features as ({ kind?: unknown; font?: unknown } | null)[])
      if (f?.kind === 'text') assetPathsIn(f.font, out)
  }
  return out
}

/**
 * Assets named by an undo or redo entry (e.g. the record of an undone import), so redo still
 * finds its file after a save and reopen within the session.
 */
export function historyAssets(history: HistoryView, into: Set<string> = new Set()): Set<string> {
  for (const e of [...history.undoable, ...history.redoable]) {
    for (const p of e.patches) assetPathsIn(p.value, into)
    for (const p of e.inversePatches) assetPathsIn(p.value, into)
  }
  return into
}
