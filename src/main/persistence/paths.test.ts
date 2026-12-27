// `<appData>` resolution: `--data-dir`, and Electron's default `userData` without Electron (CLI).
// Spec: docs/architecture/persistence.md#files-and-folders, docs/architecture/llm-api.md#implementation-task-310
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { APP_COPIES, APP_NAME } from '../../shared/identity'
import { defaultAppData, otherCopies, resolveAppData } from './paths'

describe('app data paths', () => {
  it('--data-dir wins over the given userData', () => {
    expect(resolveAppData(['x', '--data-dir', '/d'], '/u')).toBe('/d')
    expect(resolveAppData(['--data-dir=/e'], '/u')).toBe('/e')
    expect(resolveAppData([], '/u')).toBe('/u')
  })

  it("matches Electron's default userData per platform", () => {
    expect(defaultAppData('darwin', {}, '/h')).toBe(
      join('/h', 'Library', 'Application Support', APP_NAME),
    )
    expect(defaultAppData('win32', { APPDATA: 'C:\\A' }, '/h')).toBe(join('C:\\A', APP_NAME))
    expect(defaultAppData('linux', {}, '/h')).toBe(join('/h', '.config', APP_NAME))
    expect(defaultAppData('linux', { XDG_CONFIG_HOME: '/x' }, '/h')).toBe(join('/x', APP_NAME))
  })

  it('the other copies of the app lie beside the real data folder, not beside another (DF1536)', () => {
    // this copy is on the list the others have, else they never look at its record
    expect(APP_COPIES).toContain(APP_NAME)
    expect(APP_COPIES).toEqual(['DFYOM', 'DFYSM'])
    const real = resolve('/h/.config', APP_NAME)
    const others = APP_COPIES.filter((n) => n !== APP_NAME)
    expect(otherCopies(real, real)).toEqual(
      others.map((name) => ({ name, folder: resolve('/h/.config', name) })),
    )
    expect(otherCopies('/tmp/x', real)).toBeUndefined()
    expect(otherCopies(resolve('/tmp', APP_NAME), real)).toBeUndefined()
  })
})
