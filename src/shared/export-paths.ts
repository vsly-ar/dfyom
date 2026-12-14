// Hardening DF303 (UX audit 2026-12-08 #11): the files "Export all setups" writes, beside the one
// the save dialog chose: `<chosen stem>-s<n>.<ext>` (n: machining order, 1-based, as
// `gcodeFileStem` numbers a setup's file; `.nc` when the name has no extension). Pure, so main
// (which registers and checks them) and the renderer's test bridge share it.
// Doc: docs/conventions/ui.md#plan-mode-task-37

/**
 * DF234 LZ6: the laser's file beside a setup's milling file, `<stem>-laser.<ext>`
 * (docs/architecture/grbl.md#split-files).
 */
export function laserFilePath(chosen: string): string {
  const dot = chosen.lastIndexOf('.')
  const cut = Math.max(chosen.lastIndexOf('/'), chosen.lastIndexOf('\\'))
  return dot > cut + 1 ? `${chosen.slice(0, dot)}-laser${chosen.slice(dot)}` : `${chosen}-laser.nc`
}

/** The `count` setups' files beside `chosen`. */
export function setupExportPaths(chosen: string, count: number): string[] {
  const cut = Math.max(chosen.lastIndexOf('/'), chosen.lastIndexOf('\\')) + 1
  const file = chosen.slice(cut)
  const dot = file.lastIndexOf('.')
  const stem = dot > 0 ? file.slice(0, dot) : file
  const ext = dot > 0 ? file.slice(dot) : '.nc'
  return Array.from({ length: count }, (_, i) => `${chosen.slice(0, cut)}${stem}-s${i + 1}${ext}`)
}
