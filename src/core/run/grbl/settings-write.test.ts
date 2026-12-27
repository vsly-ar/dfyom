// Hardening DF233: GRBL settings writes – checks, warnings, order, the runner (on the emulator and
// a scripted port), the settings file. Doc: docs/modes/run-grbl-settings.md
import { describe, expect, it } from 'vitest'
import type { MachineValuesDTO } from '../../library/machine.dto'
import { len, machineValues } from '../../library/library.fixture'
import { fail, Ok } from '../../../shared/result'
import { expectErrCode, expectOk } from '../../../shared/testing/result'

const expectErr = <T>(r: Parameters<typeof expectErrCode<T>>[0]) =>
  expectErrCode(r, 'input.malformed')
import { connected, drive, machine } from './sender.fixture'
import { GRBL_SETTINGS } from './settings-catalog'
import {
  checkSettingChanges,
  libraryMachineChanges,
  orderChanges,
  settingsFileChanges,
  settingsFileText,
  settingValueIssue,
  settingWarnings,
  writeSettings,
  type SettingsWritePort,
} from './settings-write'

const CURRENT: Record<string, number> = {
  '0': 10,
  '10': 1,
  '20': 1,
  '22': 1,
  '110': 5000,
  '130': 300,
}

describe('checkSettingChanges', () => {
  it('drops unchanged values and orders $22=1 first, $22=0 last', () => {
    const ok = expectOk(
      checkSettingChanges(
        [
          { n: 130, value: 400 },
          { n: 110, value: 5000 },
          { n: 0, value: 12 },
        ],
        CURRENT,
      ),
    )
    expect(ok).toEqual([
      { n: 0, value: 12 },
      { n: 130, value: 400 },
    ])
    expect(
      orderChanges([
        { n: 20, value: 1 },
        { n: 22, value: 1 },
      ]).map((c) => c.n),
    ).toEqual([22, 20])
    expect(
      orderChanges([
        { n: 22, value: 0 },
        { n: 21, value: 0 },
      ]).map((c) => c.n),
    ).toEqual([21, 22])
  })

  it('reports every bad change at once: range, integer, precision, unknown, duplicate, $10', () => {
    const e = expectErr(
      checkSettingChanges(
        [
          { n: 0, value: 2 },
          { n: 1, value: 2.5 },
          { n: 110, value: 1000.1234 },
          { n: 40, value: 1 },
          { n: 0, value: 5 },
          { n: 10, value: 0 },
        ],
        CURRENT,
      ),
    )
    expect(e.code).toBe('input.malformed')
    expect(e.issues.map((i) => [i.path.join('.'), i.rule])).toEqual([
      ['changes.0.value', 'range'],
      ['changes.1.value', 'integer'],
      ['changes.2.value', 'precision'],
      ['changes.3.value', 'unknownSetting'],
      ['changes.4.value', 'duplicate'],
      ['changes.5.value', 'statusReport'],
    ])
    expect(e.issues[0]?.params).toEqual({ min: 3, max: 255, unit: 'µs' })
  })

  it('$10 takes 1 or 3 only (MPos); $20=1 needs homing; nothing to write is refused', () => {
    expect(settingValueIssue(10, 3)).toBeUndefined()
    expect(settingValueIssue(10, 2)?.rule).toBe('statusReport')
    const soft = expectErr(
      checkSettingChanges(
        [
          { n: 22, value: 0 },
          { n: 20, value: 1 },
        ],
        { ...CURRENT, '20': 0 },
      ),
    )
    expect(soft.issues.map((i) => i.rule)).toEqual(['softLimitsNeedHoming'])
    expect(expectErr(checkSettingChanges([{ n: 110, value: 5000 }], CURRENT)).issues[0]?.rule).toBe(
      'noChanges',
    )
  })

  it('every catalogue setting has a range its default fits', () => {
    for (const [n, info] of GRBL_SETTINGS) {
      expect(info.min, `$${n}`).toBeLessThanOrEqual(info.max)
      if (info.unit === 'boolean') expect([info.min, info.max, info.integer]).toEqual([0, 1, true])
    }
  })
})

describe('settingWarnings', () => {
  it('names the dangerous settings', () => {
    expect(
      settingWarnings([
        { n: 1, value: 255 },
        { n: 3, value: 1 },
        { n: 13, value: 1 },
        { n: 20, value: 0 },
        { n: 22, value: 0 },
        { n: 23, value: 3 },
        { n: 32, value: 1 },
        { n: 100, value: 80 },
        { n: 110, value: 4000 },
        { n: 131, value: 500 },
      ]),
    ).toEqual([
      { n: 1, kind: 'stepIdle' },
      { n: 3, kind: 'signals' },
      { n: 13, kind: 'inches' },
      { n: 20, kind: 'limitsOff' },
      { n: 22, kind: 'homingOff' },
      { n: 23, kind: 'homeAgain' },
      { n: 32, kind: 'laserMode' },
      { n: 100, kind: 'homeAgain' },
      { n: 131, kind: 'travel' },
    ])
  })
})

/** A scripted port: replies per line, then `$$`. */
function scripted(
  replies: Record<string, 'ok' | number | 'lost'>,
  readBack: Record<string, number> | 'fail',
): SettingsWritePort & { lines: string[] } {
  const lines: string[] = []
  return {
    lines,
    command: (line) => {
      lines.push(line)
      const r = replies[line] ?? 'ok'
      if (r === 'ok') return Promise.resolve(Ok([]))
      if (r === 'lost')
        return Promise.resolve(fail('machine.connection', 'port closed', { where: 'test' }))
      return Promise.resolve(
        fail('machine.error', `error:${r}`, {
          where: 'GrblSender.command',
          data: { code: r, text: 'Bad', command: line },
        }),
      )
    },
    readSettings: () => {
      lines.push('$$')
      return Promise.resolve(
        readBack === 'fail' ? fail('machine.connection', 'gone', { where: 'test' }) : Ok(readBack),
      )
    },
  }
}

describe('writeSettings (runner)', () => {
  it('error:N fails its row and the next is sent; a read-back that differs is flagged', async () => {
    const port = scripted({ '$0=12': 3 }, { ...CURRENT, '110': 4000.5, '130': 400 })
    const out = await writeSettings(
      port,
      [
        { n: 0, value: 12 },
        { n: 110, value: 4000 },
        { n: 130, value: 400 },
      ],
      CURRENT,
    )
    expect(port.lines).toEqual(['$0=12', '$110=4000', '$130=400', '$$'])
    expect(out.results).toEqual([
      { n: 0, from: 10, to: 12, status: 'error', error: { code: 3, text: 'Bad' }, readBack: 10 },
      { n: 110, from: 5000, to: 4000, status: 'differs', readBack: 4000.5 },
      { n: 130, from: 300, to: 400, status: 'written', readBack: 400 },
    ])
    expect(out.settings?.['130']).toBe(400)
    expect(out.stopped).toBeUndefined()
  })

  it('a lost connection stops the batch: the rest not sent, no read-back', async () => {
    const port = scripted({ '$110=4000': 'lost' }, CURRENT)
    const out = await writeSettings(
      port,
      [
        { n: 0, value: 12 },
        { n: 110, value: 4000 },
        { n: 130, value: 400 },
      ],
      CURRENT,
    )
    expect(port.lines).toEqual(['$0=12', '$110=4000'])
    expect(out.results.map((r) => r.status)).toEqual(['written', 'notSent', 'notSent'])
    expect(out.settings).toBeUndefined()
    expect(out.stopped).toBe('port closed')
  })

  it('a failed read-back keeps the rows as sent', async () => {
    const out = await writeSettings(scripted({}, 'fail'), [{ n: 110, value: 4000 }], CURRENT)
    expect(out.results).toEqual([{ n: 110, from: 5000, to: 4000, status: 'written' }])
    expect(out.settings).toBeUndefined()
  })

  it('on the emulator: $110 written and read back, $0=2 refused by GRBL with error:6', async () => {
    const r = await connected(machine())
    const port: SettingsWritePort = {
      command: (l) => r.sender.command(l),
      readSettings: () => r.sender.readSettings(),
    }
    const before = expectOk(await drive(r.clock, r.sender.readSettings()))
    const out = await drive(
      r.clock,
      writeSettings(
        port,
        [
          { n: 0, value: 2 },
          { n: 110, value: 4321.5 },
        ],
        before,
      ),
    )
    expect(out.results.map((x) => [x.n, x.status, x.readBack])).toEqual([
      [0, 'error', before['0']],
      [110, 'written', 4321.5],
    ])
    expect(out.results[0]?.error?.code).toBe(6)
  })
})

describe('settings file', () => {
  it('exports $$ lines after a comment and reads them back as changes', () => {
    const text = settingsFileText({ '110': 4000, '0': 10, '12': 0.002 }, 'DFYOM GRBL settings')
    expect(text).toBe('; DFYOM GRBL settings\n$0=10\n$12=0.002\n$110=4000\n')
    const read = expectOk(
      settingsFileChanges(`${text}$999=1\n>>> $130=400.000 (x max travel)\n`, CURRENT),
    )
    expect(read.changes).toEqual([
      { n: 12, value: 0.002 },
      { n: 110, value: 4000 },
      { n: 130, value: 400 },
    ])
    expect(read.unknown).toEqual([999])
    expect(read.same).toBe(1)
    expect(expectErr(settingsFileChanges('hello', CURRENT)).issues[0]?.rule).toBe('noSettings')
  })
})

describe('libraryMachineChanges (DF1481)', () => {
  const machine = (over: object = {}) => ({ ...machineValues(), ...over }) as MachineValuesDTO
  // $130–$132 of the fixture's 800 mm travel, a controller calibrated and in laser mode
  const now = { '20': 0, '23': 5, '32': 1, '110': 5000, '130': 304.3, '131': 800.0004 }

  it('gives the values the machine sets and the controller has otherwise', () => {
    // equal within GRBL's 3 decimals, laser mode and a Z that homes down: nothing
    expect(libraryMachineChanges(now, machine())).toEqual([{ n: 130, value: 800 }])
    const inch = machine({ travel: { ...machineValues().travel, x: len('304.30049') } })
    expect(libraryMachineChanges(now, inch)).toEqual([])
  })

  it('writes soft limits and the homing corner only when the machine says them', () => {
    const at = { '20': 0, '23': 3 }
    expect(libraryMachineChanges(at, machine())).toEqual([])
    expect(
      libraryMachineChanges(at, machine({ softLimits: true, homingCorner: 'backRight' })),
    ).toEqual([
      { n: 20, value: 1 },
      { n: 23, value: 0 },
    ])
  })
})
