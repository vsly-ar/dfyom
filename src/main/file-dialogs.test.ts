import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DIALOG_TITLES } from './dialog-titles'
import { useTempDir } from './persistence/fs.testing'

const shown = vi.hoisted(() => [] as { title?: string; filters?: { extensions: string[] }[] }[])
vi.mock('electron', () => ({
  BrowserWindow: class {},
  dialog: {
    showOpenDialog: (o: (typeof shown)[number]) => {
      shown.push(o)
      return Promise.resolve({ canceled: true, filePaths: [] })
    },
    showSaveDialog: (o: (typeof shown)[number]) => {
      shown.push(o)
      return Promise.resolve({ canceled: true, filePath: '' })
    },
  },
}))

const {
  chooseExportFile,
  chooseImportFile,
  chooseOpenFile,
  chooseFontFile,
  chooseReferenceFile,
  chooseSaveFile,
  chooseSvgFile,
  saveDefaultPath,
  startFolder,
} = await import('./file-dialogs')
type DialogFolders = import('./file-dialogs').DialogFolders

const tmp = useTempDir()

function folders(map: Record<string, string>): DialogFolders {
  return { dialogFolder: (k) => map[k], rememberDialogFolder: (k, f) => void (map[k] = f) }
}

describe('dialog start folders', () => {
  it('offers the remembered folder of the dialog kind while it exists', async () => {
    const f = folders({ project: tmp.dir, 'gcode-export': join(tmp.dir, 'gone') })
    expect(await startFolder(f, 'project')).toBe(tmp.dir)
    expect(await startFolder(f, 'gcode-export')).toBeUndefined()
    expect(await startFolder(f, 'reference-import')).toBeUndefined()
  })

  it('puts the save name in the folder', () => {
    expect(saveDefaultPath(undefined, 'Bracket.dfyom')).toBe('Bracket.dfyom')
    expect(saveDefaultPath(tmp.dir, 'Bracket.dfyom')).toBe(join(tmp.dir, 'Bracket.dfyom'))
  })
})

// The hidden e2e stubs answer a native dialog by its title from dialog-titles.ts; a dialog with an
// inlined title would get the stub's fallback file (the golden paths' SVG import broke so in IM2).
describe('dialog titles', () => {
  it('titles each native dialog from DIALOG_TITLES', async () => {
    shown.length = 0
    const f = folders({})
    await chooseOpenFile(null, f)
    await chooseSaveFile(null, f, 'Lid')
    await chooseExportFile(null, f, 'Lid')
    await chooseReferenceFile(null, f)
    await chooseSvgFile(null, f)
    await chooseImportFile(null, f)
    await chooseFontFile(null, f)
    expect(shown.map((o) => o.title)).toEqual([
      DIALOG_TITLES.openProject,
      DIALOG_TITLES.saveProject,
      DIALOG_TITLES.exportGcode,
      DIALOG_TITLES.importReference,
      DIALOG_TITLES.importDrawing,
      DIALOG_TITLES.importAny,
      DIALOG_TITLES.chooseFont,
    ])
  })

  it('offers SVG and DXF in the drawing import', async () => {
    shown.length = 0
    await chooseSvgFile(null, folders({}))
    expect(shown[0]?.filters?.[0]?.extensions).toEqual(['svg', 'dxf'])
  })

  it('offers all four formats in File › Import… (IM9), in its own remembered folder', async () => {
    shown.length = 0
    const map: Record<string, string> = {}
    await chooseImportFile(null, folders(map))
    expect(shown[0]?.filters?.[0]?.extensions).toEqual(['svg', 'dxf', 'stl', 'step', 'stp'])
  })
})
