// What File › Import… does with a path, by its extension (v0.6 IM9): a drawing (SVG, DXF), a
// model (STL, STEP), a DWG (refused with "save as DXF") or another file. Also read by Open
// project (UX audit 3 M10: a model or drawing chosen there is offered as an import) and the
// reference-first start (H1: the project and its part are named after the file).
// Doc: docs/modes/import.md#ui
export type ImportKind = 'drawing' | 'model' | 'dwg' | 'other'

export function importKindOf(path: string): ImportKind {
  const ext = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase()
  if (ext === 'svg' || ext === 'dxf') return 'drawing'
  if (ext === 'stl' || ext === 'step' || ext === 'stp') return 'model'
  return ext === 'dwg' ? 'dwg' : 'other'
}

/** The file's name without its folder and extension ("tray" for /jobs/tray.step). */
export function fileStem(path: string): string {
  const name = path.split(/[\\/]/).at(-1) ?? path
  const stem = name.replace(/\.[^.]+$/, '').trim()
  return stem.length > 0 ? stem : name
}
