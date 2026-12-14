/**
 * The outline fonts installed on this computer, for texts (`services.fonts`). Only regular font
 * files inside the fixed font folders are listed, and only a listed font has a file: an id is
 * looked up here, never taken as a path.
 * From cnc-code (the user's own project, D103): `src/main/fonts.ts`; here only a file's
 * directories and names are read for the list, and reading its outlines is a worker's
 * (`text.readFont`).
 * Doc: docs/modes/text.md#reading-font-files
 */
import { open, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import type { FontCatalog, InstalledFont } from '../core/commands/context'
import { FONT_MAX_BYTES, readSfntFaces, type SfntFace } from '../core/text/sfnt'
import { tryAsync } from '../shared/result'

const FONT_EXTS = new Set(['.ttf', '.otf', '.ttc', '.otc'])
/** Deep enough for /usr/share/fonts/<format>/<family>/…, shallow enough to stay quick. */
const MAX_DEPTH = 5
const MAX_FILES = 5_000
/** Files read at a time. */
const PARALLEL = 8
/** A list is scanned again when older, so a font installed meanwhile turns up. */
const KEEP_MS = 60_000

/** Where fonts are installed, per platform. */
export function fontFolders(platform = process.platform, home = homedir()): string[] {
  if (platform === 'darwin')
    return ['/System/Library/Fonts', '/Library/Fonts', join(home, 'Library/Fonts')]
  if (platform === 'win32')
    return ['C:\\Windows\\Fonts', join(home, 'AppData\\Local\\Microsoft\\Windows\\Fonts')]
  return [
    '/usr/share/fonts',
    '/usr/local/share/fonts',
    join(home, '.local/share/fonts'),
    join(home, '.fonts'),
  ]
}

interface ListedFont extends InstalledFont {
  readonly path: string
  readonly face: number
}

/** Regular font files below `dir` (no links: a link may lead out of the folder). */
async function fontFiles(dir: string, out: string[], depth = 0): Promise<void> {
  // a folder that is missing or not readable has no fonts for the user
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (out.length >= MAX_FILES) return
    const path = join(dir, e.name)
    if (e.isDirectory()) {
      if (depth < MAX_DEPTH) await fontFiles(path, out, depth + 1)
    } else if (e.isFile() && FONT_EXTS.has(extname(e.name).toLowerCase())) out.push(path)
  }
}

/** The faces of a font file, from its directories and names; none when it is no readable font. */
async function facesOf(path: string): Promise<SfntFace[]> {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    if (size > FONT_MAX_BYTES) return []
    return await readSfntFaces(async (offset, length) => {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, offset)
      return buffer.subarray(0, bytesRead)
    }, size)
  } finally {
    await file.close()
  }
}

async function scan(folders: readonly string[]): Promise<ListedFont[]> {
  const files: string[] = []
  for (const dir of folders) await fontFiles(dir, files)
  const faces: SfntFace[][] = new Array<SfntFace[]>(files.length)
  let next = 0
  const reader = async () => {
    while (next < files.length) {
      const i = next++
      // a damaged file is no font: left out of the list
      faces[i] = await facesOf(files[i]!).catch(() => [])
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, reader))
  const out = new Map<string, ListedFont>()
  files.forEach((path, i) => {
    for (const f of faces[i]!) {
      const id = `installed:${f.family}/${f.style}`
      // a family starting with a dot is the system's own and hidden everywhere; a face in two
      // folders (the user's copy of a system font) is listed once
      if (!f.hasOutlines || f.family.startsWith('.') || out.has(id)) continue
      const name = f.style === 'Regular' ? f.family : `${f.family} ${f.style}`
      out.set(id, { id, name, path, face: f.index })
    }
  })
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, 'en'))
}

/** The installed fonts, scanned when first asked for. */
export function createFontCatalog(
  o: { readonly folders?: readonly string[]; readonly now?: () => number } = {},
): FontCatalog {
  const now = o.now ?? (() => Date.now())
  let last: { readonly at: number; readonly fonts: Promise<ListedFont[]> } | undefined
  const fonts = () => {
    if (last === undefined || now() - last.at > KEEP_MS)
      last = { at: now(), fonts: scan(o.folders ?? fontFolders()) }
    return last.fonts
  }
  const listed = () => tryAsync(fonts, 'persist.io', 'listing the installed fonts failed')
  return {
    list: async () => (await listed()).map((l) => l.map(({ id, name }) => ({ id, name }))),
    find: async (id) =>
      (await listed()).map((l) => {
        const f = l.find((x) => x.id === id)
        return f === undefined ? undefined : { path: f.path, face: f.face }
      }),
  }
}
