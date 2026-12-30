import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { DamageNotice } from '../../shared/preload-api'
import { DEFAULT_SETTINGS } from '../../shared/settings'
import { createTestLogger } from '../../shared/testing/logger'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { faultFs, useTempDir } from '../persistence/fs.testing'
import { createSettingsStore, loadSettings, SETTINGS_FILE } from './store'

const tmp = useTempDir()

describe('settings store', () => {
  it('starts from the defaults without a file', async () => {
    const log = createTestLogger()
    expect(await loadSettings(tmp.dir, log)).toEqual(DEFAULT_SETTINGS)
    expect(DEFAULT_SETTINGS).toMatchObject({
      theme: 'system',
      reduceMotion: false,
      allowLocalAgents: true,
      defaultAnchor: { u: 'centre', v: 'centre' },
    })
    expect(log.at('warn')).toEqual([])
  })

  it('persists an update and loads it again; missing fields take their defaults', async () => {
    const log = createTestLogger()
    const store = createSettingsStore({ appData: tmp.dir, initial: DEFAULT_SETTINGS, log })
    expectOk(
      store.update({ theme: 'dark', panelSizes: { shell: { navigator: 320, inspector: 400 } } }),
    )
    expectOk(
      store.update({
        allowLocalAgents: false,
        panelSizes: { shell: { navigator: 300 }, other: { a: 100 } },
      }),
    )
    expectOk(store.update({ lastMachine: 'machine-1' }))
    await store.flush()
    const loaded = await loadSettings(tmp.dir, log)
    expect(loaded).toEqual({
      theme: 'dark',
      reduceMotion: false,
      showWhy: false,
      allowLocalAgents: false,
      panelSizes: { shell: { navigator: 300, inspector: 400 }, other: { a: 100 } },
      defaultAnchor: { u: 'centre', v: 'centre' },
      libraryUnits: 'mm',
      libraryGroups: {},
      snapGrid: { mm: 1, inch: 1 / 16 },
      autoApplyDelay: 10,
      sidePanels: {},
      lastMachine: 'machine-1',
      lastStock: null,
      jogKeys: 'game',
      skipHomeConfirm: [],
      autoReconnect: true,
      holdSpindleStop: false,
      probeToneMuted: false,
      advancedUser: false,
      storedWorkZeroUnhomed: false,
      limitBackOff: 3,
      jogFeed: {},
      cuttingJogFeed: {},
      jogStep: {},
      inspectorGroups: {},
      showPlanes: true,
      turnToSide: true,
      inspectorTabs: {},
      infoChoices: {},
      dockLayouts: {},
      experimental: false,
      simQuality: 'balanced',
      simPractice: false,
      homingRepeatability: {},
      hotkeys: {},
      customJogKeys: {},
      calibration: {},
      surfaceMaps: {},
      surfaceMapMaxRange: 1,
      bedMaps: {},
      bedMapMaxAge: 30,
      quickSlots: {},
      quickSlotFrame: 'machine',
    })

    await writeFile(join(tmp.dir, SETTINGS_FILE), JSON.stringify({ reduceMotion: true }))
    expect(await loadSettings(tmp.dir, log)).toEqual({ ...DEFAULT_SETTINGS, reduceMotion: true })
  })

  it('notifies listeners with the previous settings', async () => {
    const store = createSettingsStore({
      appData: tmp.dir,
      initial: DEFAULT_SETTINGS,
      log: createTestLogger(),
    })
    const listener = vi.fn()
    store.onChange(listener)
    const next = expectOk(store.update({ reduceMotion: true }))
    expect(listener).toHaveBeenCalledWith(next, DEFAULT_SETTINGS)
    await store.flush()
  })

  it('rejects unknown fields and wrong values without changing anything', async () => {
    const store = createSettingsStore({
      appData: tmp.dir,
      initial: DEFAULT_SETTINGS,
      log: createTestLogger(),
    })
    expectErrCode(store.update({ theme: 'blue' }), 'input.malformed')
    expectErrCode(store.update({ token: 'x' }), 'input.malformed')
    expectErrCode(store.update({ defaultAnchor: { u: 'left', v: 'min' } }), 'input.malformed')
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    const next = expectOk(store.update({ defaultAnchor: { u: 'min', v: 'max' } }))
    expect(next.defaultAnchor).toEqual({ u: 'min', v: 'max' })
    await store.flush()
  })

  it('DF227 SM4b: remembers the simulation quality; a bad one reads as Balanced', async () => {
    const log = createTestLogger()
    const store = createSettingsStore({ appData: tmp.dir, initial: DEFAULT_SETTINGS, log })
    expect(store.get().simQuality).toBe('balanced')
    expectErrCode(store.update({ simQuality: 'ultra' }), 'input.malformed')
    expectOk(store.update({ simQuality: 'fine' }))
    await store.flush()
    expect((await loadSettings(tmp.dir, log)).simQuality).toBe('fine')
    await writeFile(join(tmp.dir, SETTINGS_FILE), JSON.stringify({ simQuality: 'ultra' }))
    expect((await loadSettings(tmp.dir, log)).simQuality).toBe('balanced')
  })

  it('DF227 SM8: remembers practice errors, off by default; a bad value reads as off', async () => {
    const log = createTestLogger()
    const store = createSettingsStore({ appData: tmp.dir, initial: DEFAULT_SETTINGS, log })
    expect(store.get().simPractice).toBe(false)
    expectErrCode(store.update({ simPractice: 'yes' as never }), 'input.malformed')
    expectOk(store.update({ simPractice: true }))
    await store.flush()
    expect((await loadSettings(tmp.dir, log)).simPractice).toBe(true)
    await writeFile(join(tmp.dir, SETTINGS_FILE), JSON.stringify({ simPractice: 3 }))
    expect((await loadSettings(tmp.dir, log)).simPractice).toBe(false)
  })

  it('DF228 RL5: remembers the active (i) picks, replaced whole; a bad record reads as none', async () => {
    const log = createTestLogger()
    const store = createSettingsStore({ appData: tmp.dir, initial: DEFAULT_SETTINGS, log })
    expect(store.get().infoChoices).toEqual({})
    expectOk(store.update({ infoChoices: { 'run.homing': 'show', 'run.probeZ': 'anim' } }))
    expectOk(store.update({ infoChoices: { 'run.homing': 'anim' } }))
    expect(store.get().infoChoices).toEqual({ 'run.homing': 'anim' })
    expectErrCode(store.update({ infoChoices: { '': 'anim' } }), 'input.malformed')
    await store.flush()
    expect((await loadSettings(tmp.dir, log)).infoChoices).toEqual({ 'run.homing': 'anim' })
    await writeFile(join(tmp.dir, SETTINGS_FILE), JSON.stringify({ infoChoices: [1] }))
    expect((await loadSettings(tmp.dir, log)).infoChoices).toEqual({})
  })

  const calibration = (n: number) => ({
    date: `2026-12-${String(n).padStart(2, '0')}`,
    test: 'dimension',
    tool: { name: '1/4 1F', diameter: 6.35 },
    planId: 'p',
    setupId: 's',
    footprint: { x: [0, 10], y: [0, 10] },
    depth: 2,
  })
  const bedMap = {
    date: '2026-12-01',
    probe: 'plate',
    margin: 5,
    origin: [0, 0],
    spacing: [10, 10],
    cols: 2,
    rows: 2,
    z: [0, 0.1, null, 0.2],
    homing: { travel: [300, 200, 80], pullOff: 2, homingMask: 0 },
    workArea: null,
    repeatability: null,
  }
  /** Loads `content` as the settings file; what was told, and the kept copies. */
  async function damaged(content: string) {
    const file = join(tmp.dir, SETTINGS_FILE)
    await writeFile(file, content)
    const told: DamageNotice[] = []
    const log = createTestLogger()
    const settings = await loadSettings(tmp.dir, log, { onDamage: (n) => told.push(n) })
    const kept = (await readdir(tmp.dir)).filter((n) => n.includes('.damaged-'))
    return { settings, told, kept, log, file }
  }

  it('a bad value costs only itself: calibration and bed maps stay (EX5)', async () => {
    const content = JSON.stringify({
      theme: 'sepia',
      reduceMotion: true,
      calibration: { m1: [calibration(1), { ...calibration(2), depth: 'deep' }, calibration(3)] },
      bedMaps: { m1: bedMap, m2: { ...bedMap, cols: 'many' } },
      hotkeys: { stop: 'Mod+Period', nothing: 'Mod+K' },
      jogFeed: [1],
    })
    const { settings, told, kept, file } = await damaged(content)
    expect(settings).toEqual({
      ...DEFAULT_SETTINGS,
      reduceMotion: true,
      calibration: { m1: [calibration(1), calibration(3)] },
      bedMaps: { m1: bedMap },
      hotkeys: { stop: 'Mod+Period' },
    })
    expect(kept).toHaveLength(1)
    expect(await readFile(join(tmp.dir, kept[0]!), 'utf8')).toBe(content)
    expect(told).toEqual([
      {
        kind: 'settings',
        file: join(tmp.dir, kept[0]!),
        dropped: [
          { field: 'theme' },
          { field: 'hotkeys', entries: 1 },
          { field: 'jogFeed' },
          { field: 'calibration', entries: 1 },
          { field: 'bedMaps', entries: 1 },
        ],
      },
    ])
    // the file itself is only written by the next change
    expect(await readFile(file, 'utf8')).toBe(content)
  })

  it('more calibration cuts than allowed: the newest stay', async () => {
    const cuts = Array.from({ length: 60 }, (_, i) => ({ ...calibration(1), depth: i + 1 }))
    const { settings } = await damaged(JSON.stringify({ calibration: { m1: cuts } }))
    expect(settings.calibration['m1']!.length).toBeGreaterThan(40)
    expect(settings.calibration['m1']!.at(-1)!.depth).toBe(60)
  })

  it('the same damage is kept and told once; another one again, at most ten copies', async () => {
    const first = await damaged('{ not json')
    expect(first.settings).toEqual(DEFAULT_SETTINGS)
    expect(first.told).toMatchObject([{ kind: 'settings', dropped: 'all' }])
    const again = await damaged('{ not json')
    expect(again.told).toEqual([])
    expect(again.kept).toEqual(first.kept)
    for (let i = 0; i < 12; i++) expect((await damaged(`{ broken ${i}`)).told).toHaveLength(1)
    expect((await damaged('{ broken 11')).kept).toHaveLength(10)
  })

  it('a valid file makes no copy and no notice', async () => {
    const { settings, told, kept, log } = await damaged(
      JSON.stringify({ theme: 'dark', fromLater: 1, calibration: { m1: [calibration(1)] } }),
    )
    expect(settings).toEqual({
      ...DEFAULT_SETTINGS,
      theme: 'dark',
      calibration: { m1: [calibration(1)] },
    })
    expect([told, kept, log.at('warn')]).toEqual([[], [], []])
  })

  it('a file that cannot be read is moved aside, or the next change would replace it', async () => {
    await writeFile(join(tmp.dir, SETTINGS_FILE), 'secret')
    const told: DamageNotice[] = []
    const fs = faultFs((op) => (op === 'readFile' ? 'fail' : undefined))
    const log = createTestLogger()
    expect(await loadSettings(tmp.dir, log, { fs, onDamage: (n) => told.push(n) })).toEqual(
      DEFAULT_SETTINGS,
    )
    expect(told).toHaveLength(1)
    expect(await readFile(told[0]!.file!, 'utf8')).toBe('secret')
  })

  it('keeps the settings in memory when the write fails, and logs it', async () => {
    const log = createTestLogger()
    const fs = faultFs((op) => (op === 'rename' ? 'fail' : undefined))
    const store = createSettingsStore({ appData: tmp.dir, initial: DEFAULT_SETTINGS, log, fs })
    expectOk(store.update({ theme: 'light' }))
    await store.flush()
    expect(store.get().theme).toBe('light')
    expect(log.at('warn').map((e) => e.msg)).toEqual(['settings not saved'])
    await expect(readFile(join(tmp.dir, SETTINGS_FILE))).rejects.toThrow()
  })
})
