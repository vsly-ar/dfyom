/**
 * ASCII DXF reader (IM1): bytes → text (UTF-8, else the file's code page), group-code pairs →
 * the sections the importer needs: header variables, the layer table, blocks and model-space
 * entities (a `POLYLINE` with its `VERTEX`es, an `INSERT`'s attributes dropped). Pure and
 * headless; never throws: binary DXF, DWG and text that is not group codes are `input.malformed`
 * (rules `dxfBinary`, `dxfDwg`, `dxfSyntax`); a truncated file is read up to the cut with a
 * warning. Doc: docs/modes/import.md#reading
 */
import type { Issue } from '../../../shared/errors/app-error'
import { fail, Ok, type AppResult } from '../../../shared/result'
import { pushAll } from '../../../shared/long-arrays'

export const DXF_WHERE = 'dxf.import'

/** An `input.malformed` error for a DXF file with one issue (`path` names the file argument). */
export function dxfError(
  rule: string,
  message: string,
  params: Readonly<Record<string, unknown>> = {},
): AppResult<never> {
  const issue: Issue = { path: ['path'], rule, message, params }
  return fail('input.malformed', `not a readable DXF file: ${message}`, {
    where: DXF_WHERE,
    issues: [issue],
  })
}

export interface DxfPair {
  readonly code: number
  readonly value: string
}

/** One entity: its type, layer and every pair after `0 <TYPE>`. */
export interface DxfEntity {
  readonly type: string
  readonly layer: string
  readonly pairs: readonly DxfPair[]
  /** 1-based line of its `0` code, for warnings. */
  readonly line: number
  /** `POLYLINE`: its `VERTEX` entities. */
  readonly vertices?: readonly DxfEntity[]
}

export interface DxfLayer {
  readonly name: string
  /** AutoCAD colour index (absolute value). */
  readonly color: number
  /** Off (negative colour) or frozen (flag 1): imported, unchecked in the mapping. */
  readonly hidden: boolean
}

export interface DxfBlock {
  readonly name: string
  readonly base: { readonly x: number; readonly y: number }
  readonly entities: readonly DxfEntity[]
}

export interface DxfDocument {
  /** `$ACADVER` (`AC1009` = R12, …), when present. */
  readonly version?: string
  /** Header variables with their pairs. */
  readonly header: ReadonlyMap<string, readonly DxfPair[]>
  readonly layers: ReadonlyMap<string, DxfLayer>
  readonly blocks: ReadonlyMap<string, DxfBlock>
  readonly entities: readonly DxfEntity[]
  /** Recoverable problems of the file itself (truncated, no EOF). */
  readonly warnings: readonly { readonly rule: string; readonly message: string }[]
}

const BINARY_SENTINEL = 'AutoCAD Binary DXF'

/** Strict UTF-8 first; else the code page named by `$DWGCODEPAGE` (R12–R2004), else Latin-1. */
export function decodeDxf(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes) // the decoder drops a BOM
  } catch {
    const latin = new TextDecoder('latin1').decode(bytes)
    const m = /\$DWGCODEPAGE\s*\r?\n\s*3\s*\r?\n\s*ANSI_(\d+)/i.exec(latin.slice(0, 1 << 16))
    if (m)
      try {
        return new TextDecoder(`windows-${m[1]}`).decode(bytes)
      } catch {
        // an unknown code page: Latin-1 below
      }
    return latin
  }
}

/** `\U+XXXX` escapes (R2000–R2004 non-ASCII text) decoded. */
export const unescapeDxf = (s: string): string =>
  s.indexOf('\\U+') < 0
    ? s
    : s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))

/** Reads the text's group-code pairs and sections. */
export function readDxf(text: string): AppResult<DxfDocument> {
  if (text.startsWith(BINARY_SENTINEL))
    return dxfError('dxfBinary', 'binary DXF is not read; save the drawing as ASCII DXF')
  if (/^AC10\d\d/.test(text))
    return dxfError('dxfDwg', 'this is a DWG file; save the drawing as DXF')
  const lines = text.split(/\r\n|\r|\n/)
  const warnings: { rule: string; message: string }[] = []
  const pairs: DxfPair[] = []
  const lineOf: number[] = []
  let k = 0
  // trailing blank lines are not a pair
  let end = lines.length
  while (end > 0 && lines[end - 1]!.trim() === '') end--
  for (; k + 1 < end; k += 2) {
    const raw = lines[k]!.trim()
    const code = /^-?\d{1,4}$/.test(raw) ? Number(raw) : NaN
    if (Number.isNaN(code)) {
      if (pairs.length === 0)
        return dxfError('dxfSyntax', `line ${k + 1} is not a group code`, { line: k + 1 })
      warnings.push({
        rule: 'dxfTruncated',
        message: `line ${k + 1} is not a group code; the file is read up to it`,
      })
      break
    }
    pairs.push({ code, value: lines[k + 1]!.trim() })
    lineOf.push(k + 1)
  }
  if (k + 1 === end && pairs.length > 0)
    warnings.push({ rule: 'dxfTruncated', message: 'the file ends inside a group; read up to it' })
  if (pairs.length === 0 || pairs[0]!.code !== 0)
    return dxfError('dxfSyntax', 'the file does not start with a DXF section', { line: 1 })

  const header = new Map<string, DxfPair[]>()
  const layers = new Map<string, DxfLayer>()
  const blocks = new Map<string, DxfBlock>()
  const entities: DxfEntity[] = []
  let sawEof = false
  let i = 0
  const is = (j: number, code: number, value?: string) =>
    j < pairs.length &&
    pairs[j]!.code === code &&
    (value === undefined || pairs[j]!.value.toUpperCase() === value)

  /** Reads the record starting at `0 <TYPE>`; returns it and the index of the next `0`. */
  const record = (at: number): { type: string; pairs: DxfPair[]; line: number; next: number } => {
    const type = pairs[at]!.value.toUpperCase()
    const own: DxfPair[] = []
    let j = at + 1
    for (; j < pairs.length && pairs[j]!.code !== 0; j++) own.push(pairs[j]!)
    return { type, pairs: own, line: lineOf[at]!, next: j }
  }
  const layerOf = (ps: readonly DxfPair[]) =>
    unescapeDxf(ps.find((p) => p.code === 8)?.value ?? '0')

  /** Entities from `at` until a `0` of a type in `stop`; POLYLINE vertices and SEQEND folded. */
  const readEntities = (
    at: number,
    stop: ReadonlySet<string>,
  ): { list: DxfEntity[]; next: number } => {
    const list: DxfEntity[] = []
    let j = at
    while (j < pairs.length) {
      if (pairs[j]!.code !== 0) {
        j++
        continue
      }
      const r = record(j)
      if (stop.has(r.type)) return { list, next: j }
      j = r.next
      if (
        r.type === 'POLYLINE' ||
        (r.type === 'INSERT' && r.pairs.some((p) => p.code === 66 && Number(p.value) === 1))
      ) {
        const vertices: DxfEntity[] = []
        while (j < pairs.length && pairs[j]!.code === 0) {
          const v = record(j)
          if (v.type === 'VERTEX')
            vertices.push({ type: v.type, layer: layerOf(v.pairs), pairs: v.pairs, line: v.line })
          else if (v.type !== 'ATTRIB' && v.type !== 'SEQEND') break
          j = v.next
          if (v.type === 'SEQEND') break
        }
        list.push({
          type: r.type,
          layer: layerOf(r.pairs),
          pairs: r.pairs,
          line: r.line,
          ...(r.type === 'POLYLINE' ? { vertices } : {}),
        })
        continue
      }
      list.push({ type: r.type, layer: layerOf(r.pairs), pairs: r.pairs, line: r.line })
    }
    return { list, next: j }
  }
  const ENDSEC = new Set(['ENDSEC', 'EOF'])

  while (i < pairs.length) {
    if (is(i, 0, 'EOF')) {
      sawEof = true
      break
    }
    if (!is(i, 0, 'SECTION')) {
      i++
      continue
    }
    const name = is(i + 1, 2) ? pairs[i + 1]!.value.toUpperCase() : ''
    i += 2
    if (name === 'HEADER') {
      let current: DxfPair[] | undefined
      for (; i < pairs.length && !is(i, 0); i++) {
        const p = pairs[i]!
        if (p.code === 9) {
          current = []
          header.set(p.value.toUpperCase(), current)
        } else current?.push(p)
      }
    } else if (name === 'TABLES') {
      while (i < pairs.length && !(is(i, 0, 'ENDSEC') || is(i, 0, 'EOF'))) {
        if (!is(i, 0)) {
          i++
          continue
        }
        const r = record(i)
        i = r.next
        if (r.type !== 'LAYER') continue
        const nm = unescapeDxf(r.pairs.find((p) => p.code === 2)?.value ?? '')
        if (nm === '') continue
        const color = Number(r.pairs.find((p) => p.code === 62)?.value ?? 7)
        const flags = Number(r.pairs.find((p) => p.code === 70)?.value ?? 0)
        layers.set(nm, {
          name: nm,
          color: Number.isFinite(color) ? Math.abs(color) : 7,
          hidden:
            (Number.isFinite(color) && color < 0) || (Number.isFinite(flags) && (flags & 1) === 1),
        })
      }
    } else if (name === 'BLOCKS') {
      while (i < pairs.length && !(is(i, 0, 'ENDSEC') || is(i, 0, 'EOF'))) {
        if (!is(i, 0, 'BLOCK')) {
          i++
          continue
        }
        const r = record(i)
        const nm = unescapeDxf(r.pairs.find((p) => p.code === 2)?.value ?? '')
        const num = (c: number) => Number(r.pairs.find((p) => p.code === c)?.value ?? 0)
        const body = readEntities(r.next, new Set(['ENDBLK', 'ENDSEC', 'EOF']))
        i = body.next
        if (is(i, 0, 'ENDBLK')) i = record(i).next
        if (nm !== '')
          blocks.set(nm.toUpperCase(), {
            name: nm,
            base: { x: finite(num(10)), y: finite(num(20)) },
            entities: body.list,
          })
      }
    } else if (name === 'ENTITIES') {
      const body = readEntities(i, ENDSEC)
      pushAll(entities, body.list)
      i = body.next
    } else {
      while (i < pairs.length && !(is(i, 0, 'ENDSEC') || is(i, 0, 'EOF'))) i++
    }
    if (is(i, 0, 'ENDSEC')) i++
  }
  if (!sawEof && warnings.length === 0)
    warnings.push({ rule: 'dxfTruncated', message: 'the file has no EOF; read up to its end' })
  const ver = header.get('$ACADVER')?.find((p) => p.code === 1)?.value
  return Ok({
    ...(ver === undefined ? {} : { version: ver.toUpperCase() }),
    header,
    layers,
    blocks,
    entities,
    warnings,
  })
}

const finite = (v: number): number => (Number.isFinite(v) ? v : 0)

/** The DXF release name of an `$ACADVER` value (`AC1009` → `R12`). */
export function releaseOf(version: string | undefined): string {
  const names: Readonly<Record<string, string>> = {
    AC1006: 'R10',
    AC1009: 'R12',
    AC1012: 'R13',
    AC1014: 'R14',
    AC1015: 'R2000',
    AC1018: 'R2004',
    AC1021: 'R2007',
    AC1024: 'R2010',
    AC1027: 'R2013',
    AC1032: 'R2018',
  }
  return version === undefined ? 'unknown' : (names[version] ?? version)
}
