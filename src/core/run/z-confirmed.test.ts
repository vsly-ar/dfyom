// "Z0 confirmed" as a fact about exact values (DF1675): any value that differs drops it, any
// machine action not named as harmless drops it, and what confirming asks for.
// Doc: docs/modes/run.md#z0-confirmed-df1675
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { MachineActionSchema, type MachineAction } from './host/protocol'
import type { JobAbout } from './service'
import {
  confirmZ,
  keptByAction,
  keptByJob,
  zFacts,
  zRefusal,
  zStands,
  type ZConfirmAsk,
  type ZFacts,
  type ZHost,
} from './z-confirmed'

const tool = { key: 'flat6@20', name: 'Flat 6' }
const host: ZHost = {
  state: 'Idle',
  homed: true,
  mpos: [-90, -70, -20],
  wpos: [10, 10, 10],
  workZero: [-100, -80, -30],
}
const ask: ZConfirmAsk = {
  planId: 'p',
  setupId: 's',
  planHash: 'h',
  toolKey: tool.key,
  workZero: [-100, -80, -30],
}
const confirm = (h: ZHost = host, a = ask, more: object = {}) =>
  confirmZ({ host: h, tool, busy: false, ...more }, a, 'test')
const record = expectOk(confirm())

describe('it stands only while every value is the confirmed one', () => {
  /** One change per fact; the type asks for a new fact's. */
  const changed: { [K in keyof Required<ZFacts>]: Partial<ZHost>[] | 'tool' } = {
    tool: 'tool',
    workZero: [
      { workZero: [-100.001, -80, -30] },
      { workZero: [-100, -80.001, -30] },
      { workZero: [-100, -80, -30.001] },
    ],
    // the controller counts from another zero than the one read (written by a pendant)
    reported: [{ wpos: [10, 10, 10.5] }, { wpos: [9, 10, 10] }],
    level: [{ zeroLevel: -0.5 }],
    surface: [{ zeroSurface: 'Pocket 1 floor' }],
    levelUnknown: [{ zeroLevelUnknown: true }],
    workOffset: [{ workOffset: { g92: [0, 0, 1] } }, { workOffset: { toolLength: [0, 0, 1] } }],
    modes: [{ leftModes: ['G55'] }, { leftModes: ['G91'] }],
    homed: [{ homed: false }],
    homedAxes: [{ homedAxes: ['Z'] }],
    positionUnverified: [{ positionUnverified: true }],
    alarm: [{ alarm: { code: 1, text: 'hard limit' } }],
    laserMode: [{ laserMode: true }],
    settingsWrites: [{ settingsWrites: 1 }],
  }

  it('the same values: it stands, also while a program or a jog moves or holds', () => {
    for (const state of ['Idle', 'Run', 'Jog', 'Hold:0', 'Hold:1'])
      expect(
        zStands(record, { ...host, state, mpos: [-50, -70, -25], wpos: [50, 10, 5.001] }, tool),
      ).toBe(record)
  })

  it.each(Object.entries(changed).filter((c) => c[1] !== 'tool'))('another %s', (_name, hosts) => {
    for (const h of hosts as Partial<ZHost>[])
      expect(zStands(record, { ...host, ...h }, tool)).toBeUndefined()
  })

  it('every fact has its change above', () => {
    expect(Object.keys(zFacts(host, tool)).sort()).toEqual(Object.keys(changed).sort())
  })

  it('another tool, another stickout, a tool not known, no status', () => {
    expect(zStands(record, host, { ...tool, key: 'flat3@20' })).toBeUndefined()
    expect(zStands(record, host, { ...tool, key: 'flat6@21' })).toBeUndefined()
    expect(zStands(record, host, undefined)).toBeUndefined()
    expect(zStands(record, undefined, tool)).toBeUndefined()
  })

  it.each(['Home', 'Alarm', 'Door:1', 'Check', 'Sleep', 'Tool', ''])('state "%s"', (state) => {
    expect(zStands(record, { ...host, state }, tool)).toBeUndefined()
  })
})

describe('machine actions', () => {
  it('only the ones named here keep it: an action added later drops it', () => {
    const kinds = MachineActionSchema.options.map((o) => o.shape.kind.value)
    const keeps = kinds.filter((kind) =>
      keptByAction({ kind, ...(kind === 'console' ? { line: 'G0' } : {}) } as MachineAction),
    )
    expect(keeps.sort()).toEqual(
      [
        'jog',
        'jogCancel',
        'feedHold',
        'cycleStart',
        'override',
        'overrideTo',
        'spindle',
        'holdSpindle',
        'workArea',
        'floor',
        // without anything but its kind: it changes nothing
        'simStock',
      ].sort(),
    )
  })

  it('a console line keeps it only when it reads', () => {
    const line = (l: string) => keptByAction({ kind: 'console', line: l })
    for (const l of ['?', '$$', ' $# ', '$G', '$I', '$N']) expect(line(l)).toBe(true)
    for (const l of [
      'G10 L20 P1 Z0',
      'G92 Z0',
      'G92.1',
      'G43.1 Z1',
      'G55',
      'G54',
      'T2 M6',
      '$H',
      '$X',
      '$100=80',
      '$RST=#',
      '$N0=G55',
      'G0 X1',
      'M8',
      '',
    ])
      expect(line(l), l).toBe(false)
  })

  it('the simulated stock turned, laid or replaced drops it; its picture does not', () => {
    expect(keptByAction({ kind: 'simStock', snapshot: true })).toBe(true)
    expect(keptByAction({ kind: 'simStock', reset: true })).toBe(false)
    expect(keptByAction({ kind: 'simStock', turn: 'x180' } as unknown as MachineAction)).toBe(false)
    expect(keptByAction({ kind: 'simStock', layAtZero: true })).toBe(false)
  })
})

describe('the start of a job', () => {
  const about = (over: object = {}, plan: object = {}) =>
    ({
      plan: { planId: 'p', setupId: 's', ...plan },
      operations: [],
      planHash: 'h',
      ...over,
    }) as unknown as JobAbout

  it('the confirmed plan and setup on the same piece keep it; nothing else does', () => {
    expect(keptByJob(record, about(), false)).toBe(true)
    expect(keptByJob(record, about(), true)).toBe(false)
    expect(keptByJob(record, about({ newPiece: true }), false)).toBe(false)
    expect(keptByJob(record, about({ planHash: 'other' }), false)).toBe(false)
    expect(keptByJob(record, about({ planHash: undefined }), false)).toBe(false)
    expect(keptByJob(record, about({}, { planId: 'q' }), false)).toBe(false)
    expect(keptByJob(record, about({}, { setupId: 't' }), false)).toBe(false)
    // a gCode file; a quick cut or a calibration
    expect(keptByJob(record, { file: { name: 'a.nc', path: '/a.nc' } }, false)).toBe(false)
    expect(keptByJob(record, undefined, false)).toBe(false)
  })

  it('at a tool change: only of the plan and setup that run', () => {
    const at = (a: unknown, zUnset = false) =>
      confirm(host, ask, { job: { about: a as JobAbout, waits: true, zUnset } })
    expectOk(at(about()))
    // the new piece is the one on the machine by now
    expectOk(at(about({ newPiece: true })))
    for (const other of [
      undefined,
      { file: { name: 'a.nc', path: '/a.nc' } },
      about({}, { setupId: 't' }),
      about({ planHash: 'other' }),
    ])
      expect(expectErrCode(at(other), 'run.state').issues[0]?.rule).toBe('otherRun')
    expect(expectErrCode(at(about(), true), 'run.state').issues[0]?.rule).toBe('zeroUnset')
  })
})

describe('what confirming needs', () => {
  it.each<[string, Partial<ZHost>]>([
    ['home', { homed: false }],
    ['home', { positionUnverified: true }],
    ['home', { alarm: { code: 9, text: '' } }],
    ['busy', { state: 'Jog' }],
    ['busy', { state: 'Run' }],
    ['busy', { state: 'Hold:0' }],
    ['busy', { state: 'Door:0' }],
    ['laser', { laserMode: true }],
    ['zeroUnset', { workZero: [0, 0, 0] }],
    ['surfaceUnknown', { zeroLevelUnknown: true }],
    ['workOffset', { workOffset: { g92: [0, 0, 1] } }],
    ['workOffset', { leftModes: ['G56'] }],
    ['workOffset', { wpos: [10, 10, 11] }],
  ])('%s: %o', (rule, h) => {
    const r = confirm({ ...host, ...h }, { ...ask, workZero: h.workZero ?? ask.workZero })
    expect(expectErrCode(r, 'run.state').issues[0]?.rule).toBe(rule)
  })

  it('a tool that is known, nothing under way, and what the window showed', () => {
    const rule = (r: ReturnType<typeof confirm>) => expectErrCode(r, 'run.state').issues[0]?.rule
    expect(rule(confirm(host, ask, { tool: undefined }))).toBe('toolUnknown')
    expect(rule(confirm(host, ask, { busy: true }))).toBe('busy')
    expect(
      rule(confirm(host, ask, { job: { about: undefined, waits: false, zUnset: false } })),
    ).toBe('busy')
    expect(rule(confirm(host, { ...ask, toolKey: 'flat6@21' }))).toBe('changed')
    expect(rule(confirm(host, { ...ask, workZero: [-100, -80, -29.999] }))).toBe('changed')
    expect(zRefusal(host, tool)).toBeUndefined()
  })
})
