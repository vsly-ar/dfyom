import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createTestLogger } from '../../shared/testing/logger'
import { faultFs, useTempDir } from '../persistence/fs.testing'
import {
  APP_STATE_FILE,
  createAppStateStore,
  EMPTY_APP_STATE,
  loadAppState,
  PROJECT_VIEWS,
} from './app-state'

const tmp = useTempDir()
const WINDOW = {
  bounds: { x: 40, y: 60, width: 1300, height: 820 },
  maximized: true,
  fullScreen: false,
}

describe('app state store', () => {
  it('starts empty without a file', async () => {
    const log = createTestLogger()
    expect(await loadAppState(tmp.dir, log)).toEqual({
      dialogFolders: {},
      recentRunFiles: [],
      recentProjects: [],
      projectViews: [],
      machinePorts: [],
    })
    expect(log.at('warn')).toEqual([])
  })

  it('persists the last window and the dialog folders and loads them again', async () => {
    const log = createTestLogger()
    const store = createAppStateStore({ appData: tmp.dir, initial: EMPTY_APP_STATE, log })
    store.setWindow({ ...WINDOW, maximized: false })
    store.setWindow(WINDOW)
    store.setLibraryWindow({ ...WINDOW, maximized: false })
    store.setShapeEditorWindow({ ...WINDOW, fullScreen: true })
    store.setHelpWindow({ ...WINDOW, maximized: false })
    store.rememberDialogFolder('project', '/work/parts')
    store.rememberDialogFolder('reference-import', '/work/models')
    expect(store.dialogFolder('project')).toBe('/work/parts')
    expect(store.dialogFolder('gcode-export')).toBeUndefined()
    await store.flush()
    expect(await loadAppState(tmp.dir, log)).toEqual({
      window: WINDOW,
      libraryWindow: { ...WINDOW, maximized: false },
      shapeEditorWindow: { ...WINDOW, fullScreen: true },
      helpWindow: { ...WINDOW, maximized: false },
      dialogFolders: { project: '/work/parts', 'reference-import': '/work/models' },
      recentRunFiles: [],
      recentProjects: [],
      projectViews: [],
      machinePorts: [],
    })
  })

  it('keeps the recently run gCode files, newest first, at most 8 (DF93)', async () => {
    const log = createTestLogger()
    const store = createAppStateStore({ appData: tmp.dir, initial: EMPTY_APP_STATE, log })
    for (let i = 1; i <= 10; i++) store.rememberRunFile(`/cam/${i}.nc`)
    store.rememberRunFile('/cam/5.nc')
    store.forgetRunFile('/cam/9.nc')
    await store.flush()
    expect((await loadAppState(tmp.dir, log)).recentRunFiles).toEqual([
      '/cam/5.nc',
      '/cam/10.nc',
      '/cam/8.nc',
      '/cam/7.nc',
      '/cam/6.nc',
      '/cam/4.nc',
      '/cam/3.nc',
    ])
  })

  it('keeps the recent projects, newest first, deduplicated, at most 8 (DF114)', async () => {
    const log = createTestLogger()
    const store = createAppStateStore({ appData: tmp.dir, initial: EMPTY_APP_STATE, log })
    for (let i = 1; i <= 10; i++) store.rememberProject(`/work/${i}.dfyom`, i * 1000)
    store.rememberProject('/work/5.dfyom', 20_000)
    store.forgetProject('/work/9.dfyom')
    store.forgetProject('/work/unknown.dfyom')
    await store.flush()
    expect((await loadAppState(tmp.dir, log)).recentProjects).toEqual([
      { path: '/work/5.dfyom', openedAt: 20_000 },
      { path: '/work/10.dfyom', openedAt: 10_000 },
      { path: '/work/8.dfyom', openedAt: 8000 },
      { path: '/work/7.dfyom', openedAt: 7000 },
      { path: '/work/6.dfyom', openedAt: 6000 },
      { path: '/work/4.dfyom', openedAt: 4000 },
      { path: '/work/3.dfyom', openedAt: 3000 },
    ])
    store.clearProjects()
    await store.flush()
    expect((await loadAppState(tmp.dir, log)).recentProjects).toEqual([])
  })

  it('remembers where each project was left and each machine’s last port, newest first (DF362, DF363)', async () => {
    const log = createTestLogger()
    const store = createAppStateStore({ appData: tmp.dir, initial: EMPTY_APP_STATE, log })
    for (let i = 1; i <= PROJECT_VIEWS + 2; i++)
      store.rememberProjectView(`/work/${i}.dfyom`, { mode: 'design' })
    store.rememberProjectView('/work/3.dfyom', { mode: 'plan', planId: 'p1', selection: 's1' })
    store.rememberMachinePort('m1', { path: '/dev/cu.usbmodem1101', baud: 115_200 })
    store.rememberMachinePort('m2', {
      path: '/dev/cu.wchusbserial14220',
      baud: 250_000,
      serialNumber: 'A1',
      vendorId: '1a86',
      productId: '7523',
    })
    store.rememberMachinePort('m1', { path: '/dev/cu.usbmodem1201', baud: 57_600 })
    await store.flush()
    const state = await loadAppState(tmp.dir, log)
    expect(state.projectViews).toHaveLength(PROJECT_VIEWS)
    expect(state.projectViews[0]).toEqual({
      path: '/work/3.dfyom',
      mode: 'plan',
      planId: 'p1',
      selection: 's1',
    })
    // the oldest left the list
    expect(state.projectViews.some((v) => v.path === '/work/1.dfyom')).toBe(false)
    expect(state.machinePorts.map((p) => p.machineId)).toEqual(['m1', 'm2'])
    const again = createAppStateStore({ appData: tmp.dir, initial: state, log })
    expect(again.projectView('/work/3.dfyom')).toEqual({
      mode: 'plan',
      planId: 'p1',
      selection: 's1',
    })
    expect(again.projectView('/work/unknown.dfyom')).toBeUndefined()
    expect(again.machinePort('m1')).toEqual({ path: '/dev/cu.usbmodem1201', baud: 57_600 })
    expect(again.machinePort('m2')).toMatchObject({ serialNumber: 'A1', baud: 250_000 })
    expect(again.machinePort('m3')).toBeUndefined()
  })

  it('drops a bad remembered view or port alone (DF362, DF363)', async () => {
    const log = createTestLogger()
    await writeFile(
      join(tmp.dir, APP_STATE_FILE),
      JSON.stringify({
        projectViews: [
          { path: '/a.dfyom', mode: 'cam' },
          { path: '/b.dfyom', mode: 'run' },
        ],
        machinePorts: [{ machineId: 'm1', path: '/dev/x', baud: -1 }],
        recentRunFiles: ['/cam/1.nc'],
      }),
    )
    const state = await loadAppState(tmp.dir, log)
    expect(state.projectViews).toEqual([{ path: '/b.dfyom', mode: 'run' }])
    expect(state.machinePorts).toEqual([])
    expect(state.recentRunFiles).toEqual(['/cam/1.nc'])
  })

  it('drops a damaged recent projects list alone (DF114)', async () => {
    const log = createTestLogger()
    await writeFile(
      join(tmp.dir, APP_STATE_FILE),
      JSON.stringify({ dialogFolders: { project: '/p' }, recentProjects: [{ path: 3 }] }),
    )
    const state = await loadAppState(tmp.dir, log)
    expect(state.recentProjects).toEqual([])
    expect(state.dialogFolders).toEqual({ project: '/p' })
  })

  it('writes once after changes settle', async () => {
    const log = createTestLogger()
    const store = createAppStateStore({
      appData: tmp.dir,
      initial: EMPTY_APP_STATE,
      log,
      delayMs: 20,
    })
    store.setWindow(WINDOW)
    await expect(readFile(join(tmp.dir, APP_STATE_FILE))).rejects.toThrow()
    await new Promise((r) => setTimeout(r, 60))
    await store.flush()
    expect((await loadAppState(tmp.dir, log)).window).toEqual(WINDOW)
  })

  it('keeps the valid parts of a damaged file; garbage gives the empty state with a warning', async () => {
    const log = createTestLogger()
    const file = join(tmp.dir, APP_STATE_FILE)
    await writeFile(
      file,
      JSON.stringify({ window: { bounds: 'x' }, dialogFolders: { project: '/p' } }),
    )
    expect(await loadAppState(tmp.dir, log)).toEqual({
      dialogFolders: { project: '/p' },
      recentRunFiles: [],
      recentProjects: [],
      projectViews: [],
      machinePorts: [],
    })
    await writeFile(file, '{ not json')
    expect(await loadAppState(tmp.dir, log)).toEqual(EMPTY_APP_STATE)
    expect(log.at('warn')).toHaveLength(1)
  })

  it('keeps the state in memory when the write fails, and logs it', async () => {
    const log = createTestLogger()
    const fs = faultFs((op) => (op === 'rename' ? 'fail' : undefined))
    const store = createAppStateStore({ appData: tmp.dir, initial: EMPTY_APP_STATE, log, fs })
    store.rememberDialogFolder('project', '/p')
    await store.flush()
    expect(store.dialogFolder('project')).toBe('/p')
    expect(log.at('warn').map((e) => e.msg)).toEqual(['app state not saved'])
  })
})
