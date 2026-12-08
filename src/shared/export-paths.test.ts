// Hardening DF303: the files "Export all setups" writes beside the chosen one.
// Doc: docs/conventions/ui.md#plan-mode-task-37
import { describe, expect, it } from 'vitest'
import { setupExportPaths } from './export-paths'

describe('setupExportPaths (DF303)', () => {
  it('numbers the setups after the chosen stem, keeping its folder and extension', () => {
    expect(setupExportPaths('/out/lid.nc', 2)).toEqual(['/out/lid-s1.nc', '/out/lid-s2.nc'])
    expect(setupExportPaths('C:\\cnc\\lid.gcode', 1)).toEqual(['C:\\cnc\\lid-s1.gcode'])
    // no extension: .nc, as the export dialog adds it
    expect(setupExportPaths('/out/lid', 1)).toEqual(['/out/lid-s1.nc'])
    // a dot-file name is a stem, not an extension
    expect(setupExportPaths('/out/.lid', 1)).toEqual(['/out/.lid-s1.nc'])
  })
})
