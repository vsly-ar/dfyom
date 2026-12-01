/**
 * Linked sources (IM5): the `SourceFiles` port that fingerprints a local file (main: stat and
 * sha-256, cached by size and mtime; no watchers), a record read the same way old and new
 * (`linkedSource`), the group keys an update matches by, and a file's state against a record.
 * Doc: docs/modes/import.md#source-record, docs/modes/import.md#change-detection-and-update
 */
import type { AsyncAppResult, AppResult } from '../../shared/result'
import type { ImportSource, SourceFormat } from './import-source.dto'

/** A local file's size, modification time (ms) and sha-256 (hex). */
export interface FileFingerprint {
  readonly size: number
  readonly mtime: number
  readonly sha256: string
}

/**
 * Fingerprints a source file; `input.malformed` (`absolutePath`, `notAFile`) or `persist.io`
 * (`data.missing`) when it cannot be read. Injected by the host; absent in core tests without one.
 */
export interface SourceFiles {
  fingerprint(path: string): AsyncAppResult<FileFingerprint>
}

/** What this record came from in its file. */
export interface SourceGroup {
  readonly element?: string | undefined
  readonly index?: number | undefined
  readonly body?: string | undefined
}

/** A record read the same way whatever its age (an SVG's `{ file, element }` before IM5). */
export interface LinkedSource {
  readonly path: string
  /** The file name, for display. */
  readonly name: string
  readonly format: SourceFormat | undefined
  readonly group: SourceGroup
  readonly size?: number | undefined
  readonly mtime?: number | undefined
  readonly sha256?: string | undefined
  readonly options?: Readonly<Record<string, unknown>> | undefined
  readonly gone: boolean
}

/** The file name of a path (either separator). */
export const fileName = (path: string): string => path.split(/[\\/]/).pop() || path

/** The format of a path by its extension. */
export function formatOf(path: string): SourceFormat | undefined {
  const ext = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase()
  return ext === 'svg' || ext === 'dxf' || ext === 'stl'
    ? ext
    : ext === 'step' || ext === 'stp'
      ? 'step'
      : undefined
}

export function linkedSource(s: ImportSource): LinkedSource {
  const path = s.path ?? s.file ?? ''
  const element = s.group?.element ?? s.element
  return {
    path,
    name: fileName(path),
    format: s.format ?? formatOf(path),
    group: {
      ...(element === undefined ? {} : { element }),
      ...(s.group?.index === undefined ? {} : { index: s.group.index }),
      ...(s.group?.body === undefined ? {} : { body: s.group.body }),
    },
    size: s.size,
    mtime: s.mtime,
    sha256: s.sha256,
    options: s.options,
    gone: s.gone === true,
  }
}

/** The key an update matches a group by: its element (layer), then its order within it. */
export const groupKey = (g: SourceGroup): string =>
  g.body !== undefined ? `body:${g.body}` : `${g.element ?? ''}#${g.index ?? 0}`

/** The groups of a file's shapes in order: each element, numbered when it gives several. */
export function groupsOf(elements: readonly string[]): SourceGroup[] {
  const seen = new Map<string, number>()
  return elements.map((element) => {
    const index = seen.get(element) ?? 0
    seen.set(element, index + 1)
    return index === 0 ? { element } : { element, index }
  })
}

/** A source file against the records: up to date, changed, missing, or unknown (no fingerprint). */
export type SourceState = 'current' | 'changed' | 'missing' | 'unknown'

/**
 * The state of a file read now (`fp`; undefined = no port) against the records made from it:
 * changed when any record's hash (else size and mtime) differs.
 */
export function sourceState(
  records: readonly LinkedSource[],
  fp: AppResult<FileFingerprint> | undefined,
): SourceState {
  if (fp === undefined) return 'unknown'
  if (fp.isErr()) return 'missing'
  const now = fp.unwrap()
  let known = false
  for (const r of records) {
    // a group no longer in the file keeps the fingerprint it was last read with
    if (r.gone) continue
    if (r.sha256 !== undefined) {
      known = true
      if (r.sha256 !== now.sha256) return 'changed'
    } else if (r.size !== undefined && r.mtime !== undefined) {
      known = true
      if (r.size !== now.size || r.mtime !== now.mtime) return 'changed'
    }
  }
  return known ? 'current' : 'unknown'
}

/** The fingerprint of a source file at import; undefined without the port or when it fails. */
export async function fingerprint(
  ctx: { readonly services: { readonly sourceFiles?: SourceFiles | undefined } },
  path: string,
): Promise<FileFingerprint | undefined> {
  const fp = await ctx.services.sourceFiles?.fingerprint(path)
  return fp === undefined || fp.isErr() ? undefined : fp.unwrap()
}

/** The fingerprint fields a record stores. */
export const fingerprintFields = (fp: FileFingerprint | undefined) =>
  fp === undefined ? {} : { size: fp.size, mtime: fp.mtime, sha256: fp.sha256 }
