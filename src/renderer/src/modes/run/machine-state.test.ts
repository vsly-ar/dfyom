import { describe, expect, it } from 'vitest'
import type { TouchOffPlace } from '../../../../core/plan/touch-off'
import { topPlaceText } from '../../messages/run'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { jogUnconfirmed } from '../../../../core/run/jog-unconfirmed'
import {
  actionTitle,
  actionText,
  canResume,
  clampJogFeed,
  formatFeed,
  formatLength,
  formatStep,
  goToGate,
  goToOpenGate,
  fromMm,
  holdSpindleAutoDue,
  holdSpindleView,
  jogFeedRange,
  jogPresetOf,
  jogStepMm,
  machineView,
  needsHoming,
  positionKnown,
  runGates,
  stopGate,
  toMm,
  surfaceName,
  touchOffMoves,
  topPlace,
} from './machine-state'

const open = (patch: Partial<RunStatus> = {}): RunStatus => ({
  ...closedStatus(),
  connection: { state: 'open', target: 'virtual', timeScale: 10 },
  state: 'Idle',
  homed: true,
  ...patch,
})
const job = (phase: NonNullable<RunStatus['job']>['phase'], extra = {}) => ({
  job: { jobId: 'j', phase, line: 1, startedAt: '', elapsedSeconds: 0, ...extra },
})

describe('machineView', () => {
  it.each([
    [closedStatus(), 'offline', 'Not connected'],
    [open(), 'idle', 'Idle'],
    [open({ state: 'Alarm' }), 'alarm', 'Alarm'],
    // DF46: GRBL's start-up lock (no alarm code, not homed) is no error
    [open({ state: 'Alarm', homed: false }), 'needsHoming', 'Needs homing'],
    [
      open({ state: 'Alarm', homed: false, alarm: { code: 3, text: '' } }),
      'alarm',
      'Alarm 3: reset while moving',
    ],
    [open({ state: 'Alarm', alarm: { code: 2, text: '' } }), 'alarm', 'Alarm 2: soft limit'],
    [open({ state: 'Home' }), 'moving', 'Homing'],
    [open({ state: 'Jog' }), 'moving', 'Jogging'],
    [open({ state: 'Run', ...job('streaming') }), 'moving', 'Running'],
    [open({ state: 'Hold:0', ...job('held') }), 'hold', 'Feed hold'],
    // DF82: still decelerating after the hold (the job is not paused yet)
    [open({ state: 'Hold:1', ...job('held') }), 'hold', 'Holding…'],
    [open({ state: 'Run', ...job('held') }), 'hold', 'Holding…'],
    [open({ state: 'Hold:1' }), 'hold', 'Holding…'],
    [open({ state: 'Hold:0', ...job('programPause') }), 'hold', 'Paused by program'],
    // DF82: holds DFYOM did not send – the machine's hold button, its safety door
    [open({ state: 'Hold:0', holdBy: 'machine', ...job('held') }), 'hold', 'Held (machine button)'],
    [open({ state: 'Hold:0', holdBy: 'machine' }), 'hold', 'Held (machine button)'],
    [open({ state: 'Hold:0', holdBy: 'app', ...job('held') }), 'hold', 'Feed hold'],
    [open({ state: 'Hold:1', holdBy: 'machine' }), 'hold', 'Holding…'],
    [open({ state: 'Door:2', ...job('streaming') }), 'hold', 'Door open'],
    [open({ state: 'Door:1', ...job('held') }), 'hold', 'Door open'],
    [open({ state: 'Door:0', ...job('held') }), 'hold', 'Held (door closed)'],
    [open({ state: 'Door:3', ...job('held') }), 'hold', 'Resuming…'],
    [open({ ...job('toolChange', { toolChange: { n: 2, name: 'x' } }) }), 'action', 'Tool change'],
    [open({ state: 'Jog', ...job('toolChange') }), 'moving', 'Jogging'],
    [open({ ...job('done') }), 'idle', 'Idle'],
  ] as const)('%#: %s', (status, state, label) => {
    expect(machineView(status)).toEqual({ state, label })
  })

  it('a setup change between runs shows like a tool change while idle (E2)', () => {
    const setupChange = { setupChange: true }
    expect(machineView(open(), setupChange)).toEqual({ state: 'action', label: 'Setup change' })
    expect(machineView(open({ ...job('done') }), setupChange).label).toBe('Setup change')
    // moving, alarms and a running job still win
    expect(machineView(open({ state: 'Jog' }), setupChange).label).toBe('Jogging')
    expect(machineView(open({ state: 'Alarm' }), setupChange).label).toBe('Alarm')
    expect(machineView(open({ state: 'Run', ...job('streaming') }), setupChange).label).toBe(
      'Running',
    )
  })
})

describe('canResume (DF82)', () => {
  it.each([
    ['Hold:0', true],
    ['Door:0', true],
    ['Hold:1', false],
    ['Door:1', false],
    ['Door:2', false],
    ['Door:3', false],
  ] as const)('%s: %s', (state, resumable) => {
    expect(canResume(open({ state, ...job('held') }))).toBe(resumable)
  })
})

describe('runGates', () => {
  it('explains every disabled control', () => {
    expect(runGates(closedStatus(), { planChosen: true }).jog).toBe('Connect to a machine first.')
    const alarm = runGates(open({ state: 'Alarm', homed: false }), { planChosen: true })
    expect(alarm).toMatchObject({ home: null, unlock: null, jog: 'Home the machine first.' })
    expect(alarm.start).toBe('Home the machine first.')
    expect(runGates(open(), { planChosen: false }).start).toBe('Choose a plan first.')
    expect(runGates(open(), { planChosen: true })).toMatchObject({ start: null, jog: null })
    // DF1532: a plan on a round bar never starts; the machine is free for the rest
    expect(runGates(open(), { planChosen: true, roundBar: true })).toMatchObject({
      start: 'A round bar cannot be run yet: it can be designed and simulated.',
      jog: null,
      workZero: null,
    })
  })

  it('allows jog and work zero during a tool change only', () => {
    const tc = runGates(open(job('toolChange')), { planChosen: true })
    expect(tc).toMatchObject({ jog: null, workZero: null, home: 'Not while a run is going.' })
    expect(runGates(open({ state: 'Run', ...job('streaming') }), { planChosen: true }).jog).toBe(
      'Not while a run is going.',
    )
  })

  it('a critical alarm needs a reset first', () => {
    const g = runGates(open({ state: 'Alarm', alarm: { code: 1, text: '' } }), {
      planChosen: true,
    })
    expect(g.home).toMatch(/^Reset the controller first/)
  })

  // DF134: Reset (immediate) used to leave every control on "Reset the machine first"
  it('after the reset: home and unlock allowed; a pressed switch or an open door says what to do', () => {
    const reset = { state: 'Alarm', alarm: { code: 1, text: '', reset: true as const } }
    expect(runGates(open(reset), { planChosen: true })).toMatchObject({ home: null, unlock: null })
    const pressed = runGates(open({ ...reset, pins: 'XZ' }), { planChosen: true })
    expect(pressed).toMatchObject({
      home: 'Release the X and Z limit switches first.',
      unlock: null,
    })
    // DF173 G4: a switch known to be at its homing end allows Home; one at the far end says so
    const envelope = {
      travel: [300, 200, 80] as const,
      homingMask: 0,
      pullOff: 1,
      softLimits: true,
    }
    const homeEnd = runGates(open({ ...reset, envelope, pins: 'X', switchEnds: { X: 1 } }), {
      planChosen: true,
    })
    expect(homeEnd.home).toBeNull()
    const farEnd = runGates(open({ ...reset, envelope, pins: 'X', switchEnds: { X: -1 } }), {
      planChosen: true,
    })
    expect(farEnd.home).toBe('The X limit switch is pressed at the far end: jog off it first.')
    const door = runGates(open({ ...reset, pins: 'D' }), { planChosen: true })
    expect(door).toMatchObject({
      home: 'Close the safety door first.',
      unlock: 'Close the safety door first.',
    })
  })
})

describe('formatting', () => {
  it('shows lengths and feeds in the project units, without negative zero', () => {
    expect(formatLength(-401, 'mm')).toBe('-401.000')
    expect(formatLength(-0.0001, 'mm')).toBe('0.000')
    expect(formatLength(25.4, 'inch')).toBe('1.0000')
    expect(formatFeed(2540, 'inch')).toBe('100.0')
    expect(toMm(0.1, 'inch')).toBeCloseTo(2.54)
  })
})

describe('jog step and feed (DF88)', () => {
  it('finds the preset of a step in either unit system, else it is custom', () => {
    expect(jogPresetOf(10, 'mm')).toBe(10)
    expect(jogPresetOf(2.54, 'inch')).toBe(0.1)
    expect(jogPresetOf(10, 'inch')).toBeUndefined()
    expect(jogPresetOf(2.5, 'mm')).toBeUndefined()
    expect(jogStepMm(undefined, 'mm')).toBe(10)
    expect(jogStepMm(undefined, 'inch')).toBeCloseTo(2.54)
    expect(formatStep(fromMm(10, 'inch'))).toBe('0.393701')
  })

  it('ranges the jog feed in 100 mm/min steps up to the machine limit', () => {
    const r = jogFeedRange('mm', 4250)
    expect(r).toEqual({ min: 100, max: 4200, step: 100 })
    expect(clampJogFeed(2049, r)).toBe(2000)
    expect(clampJogFeed(9000, r)).toBe(4200)
    expect(clampJogFeed(0, r)).toBe(100)
    expect(jogFeedRange('mm', undefined).max).toBe(5000)
    expect(jogFeedRange('inch', 2540).step).toBeCloseTo(127)
  })
})

describe('stopGate (DF35)', () => {
  it.each([
    [closedStatus(), 'Connect to a machine first.'],
    [open(), 'Nothing to stop: the machine is not moving.'],
    [open({ state: 'Alarm' }), 'Nothing to stop: the machine is not moving.'],
    [open({ ...job('done') }), 'Nothing to stop: the machine is not moving.'],
    [open({ state: 'Jog' }), null],
    [open({ state: 'Home' }), null],
    [open({ state: 'Run' }), null],
    [open({ state: 'Hold:1' }), null],
    [open({ state: 'Door:0' }), null],
    [open({ ...job('toolChange') }), null],
  ] as const)('%#', (status, reason) => {
    expect(stopGate(status)).toBe(reason)
  })
})

describe('actionText (DF33)', () => {
  const travel = (data: Record<string, unknown>) => ({
    code: 'run.travel' as const,
    message: 'm',
    issues: [],
    frames: [{ where: 'machineHost.jog', data }],
  })
  it('words a travel refusal in the project unit; other codes keep their message', () => {
    expect(actionText(travel({ axis: 'x', target: 1, min: -800, max: 0 }), 'mm')).toBe(
      'X would leave the travel: max 0.000 mm, the jog would end at 1.000 mm.',
    )
    expect(actionText(travel({ axis: 'y', target: -812.8, min: -800, max: 0 }), 'inch')).toBe(
      'Y would leave the travel: min -31.4961 in, the jog would end at -32.0000 in.',
    )
    expect(actionText(travel({}), 'mm')).toBe(
      'The jog would leave the machine travel (soft limits).',
    )
    expect(
      actionText({ code: 'run.state', message: 'm', issues: [], frames: [] }, 'mm'),
    ).toBeUndefined()
  })

  it('DF1660: a jog without an answer says to check the position', () => {
    const e = jogUnconfirmed('test').toJSON()
    expect(actionTitle(e)).toBe('Jog not confirmed')
    expect(actionText(e, 'mm')).toContain('Check the position.')
  })

  it('DF173 G8: a jog into a pressed switch says which way is free', () => {
    const e = {
      code: 'run.state' as const,
      message: 'm',
      issues: [{ path: ['by'], rule: 'limitPressedJog', message: 'jog the other way' }],
      frames: [{ where: 'machineHost.jog', data: { axis: 'x', end: 1 } }],
    }
    expect(actionText(e, 'mm')).toBe('The X limit switch is pressed at X+: jog X− to move off it.')
  })
})

describe('needs homing and the known position (DF46)', () => {
  it('needs homing only in Alarm without a code before homing', () => {
    expect(needsHoming(open({ state: 'Alarm', homed: false }))).toBe(true)
    expect(needsHoming(open({ state: 'Alarm', homed: true }))).toBe(false)
    expect(needsHoming(open({ state: 'Idle', homed: false }))).toBe(false)
    expect(needsHoming(closedStatus())).toBe(false)
    // the gates stay those of Alarm
    const gates = runGates(open({ state: 'Alarm', homed: false }), { planChosen: true })
    expect(gates.jog).toBe('Home the machine first.')
    expect(gates.home).toBeNull()
  })

  it('the position is known only once homed', () => {
    expect(positionKnown(closedStatus())).toBe(false)
    expect(positionKnown(open({ homed: false }))).toBe(false)
    expect(positionKnown(open())).toBe(true)
  })

  // DF173 G3, DF177: Go to before homing
  it('Go to before homing: a work zero set in this connection, or the stored one with the setting', () => {
    const unknown = 'Home the machine first: the position is unknown.'
    const stored = open({ homed: false, workZero: [-30, -20, -10] })
    expect(goToOpenGate(stored)).toBe(unknown)
    expect(goToOpenGate(stored, { storedZero: true })).toBeNull()
    expect(goToOpenGate(open({ homed: false }), { storedZero: true })).toBe(unknown)
    expect(goToOpenGate(open({ homed: false, workZeroSet: true }))).toBeNull()
    expect(goToGate(open({ homed: false, workZeroSet: true }))).toBeNull()
    // still locked: the jog gate's reason
    expect(goToGate(open({ homed: false, workZeroSet: true, state: 'Alarm' }))).toBe(
      'Home the machine first.',
    )
  })
})

// docs/modes/z-reference.md#dfyom-run (DF69)
describe('touchOffMoves', () => {
  const wz = [-400, -300, -60] as const
  it('rises to the clearance height of the current zero first, never lowers Z', () => {
    // Z0 on the stock top: clearance 10 → MPos Z −50
    expect(touchOffMoves({ mpos: [-10, -10, -58], workZero: [...wz] }, [50, 30], 10)).toEqual([
      [-10, -10, -50],
      [-350, -270, -50],
    ])
    // Z0 on a floor 0.5 below the top: the top (and the clearance) is 0.5 higher
    expect(
      touchOffMoves({ mpos: [-10, -10, -58], workZero: [...wz], zeroLevel: -0.5 }, [50, 30], 10),
    ).toEqual([
      [-10, -10, -49.5],
      [-350, -270, -49.5],
    ])
    expect(touchOffMoves({ mpos: [-10, -10, -5], workZero: [...wz] }, [50, 30], 10)).toEqual([
      [-350, -270, -5],
    ])
    // capped at the machine top
    expect(touchOffMoves({ mpos: [-10, -10, -5], workZero: [-400, -300, -2] }, [0, 0], 10)).toEqual(
      [
        [-10, -10, 0],
        [-400, -300, 0],
      ],
    )
  })

  it('offers nothing at the spot', () => {
    expect(touchOffMoves({ mpos: [-350, -270, -58], workZero: [...wz] }, [50, 30], 10)).toEqual([])
  })

  it('names the surface without its level', () => {
    expect(surfaceName('Facing 1 floor, 0.50 below the stock top')).toBe('Facing 1 floor')
    expect(surfaceName('Pocket 2 floor')).toBe('Pocket 2 floor')
  })
})

describe('goToGate (DF128)', () => {
  it('the recovery and Check alignment stay refused at a tool change (DF1199)', () => {
    expect(goToGate(open(job('toolChange')), { noJob: true })).toBe('Not while a run is going.')
  })

  it.each([
    [closedStatus(), 'Connect to a machine first.', 'Connect to a machine first.'],
    [
      open({ homed: false, state: 'Alarm' }),
      'Home the machine first: the position is unknown.',
      'Home the machine first: the position is unknown.',
    ],
    [open(job('streaming')), 'Not while a run is going.', 'Not while a run is going.'],
    // DF1199: at a tool change as with no run; at no other pause
    [open(job('toolChange')), null, null],
    [open({ ...job('toolChange'), spindle: 1000 }), null, 'Stop the spindle first.'],
    [open({ ...job('toolChange'), state: 'Jog' }), null, 'The machine is still jogging.'],
    ...(['programPause', 'headChange', 'held'] as const).map(
      (p) => [open(job(p)), 'Not while a run is going.', 'Not while a run is going.'] as const,
    ),
    [open({ state: 'Alarm', alarm: { code: 9, text: '' } }), null, 'Home the machine first.'],
    [open({ state: 'Hold:0' }), null, 'Not while the machine is moving.'],
    [open({ state: 'Jog' }), null, 'The machine is still jogging.'],
    [open({ spindle: 1000 }), null, 'Stop the spindle first.'],
    [open(), null, null],
  ] as const)('%#: opens %s, goes %s', (s, opens, goes) => {
    expect(goToOpenGate(s)).toBe(opens)
    expect(goToGate(s)).toBe(goes)
  })
})

describe('holdSpindleView and holdSpindleAutoDue (hardening DF243)', () => {
  const held = (patch: Partial<RunStatus> = {}) =>
    open({ state: 'Hold:0', holdBy: 'app', spindle: 12000, ...job('held'), ...patch })
  it.each([
    ['streaming', open({ state: 'Run', spindle: 12000, ...job('streaming') }), false, null],
    ['held, turning', held(), true, null],
    ['decelerating', held({ state: 'Hold:1' }), true, 'Wait until the machine stands still'],
    ['door', held({ state: 'Door:0' }), true, 'Close the door first'],
    ['stopped', held({ spindle: 0, holdSpindle: 'stopped' }), true, null],
    ['spinning up', held({ holdSpindle: 'starting' }), true, 'Spindle starting'],
    ['spindle off', held({ spindle: 0 }), false, null],
    ['laser mode', held({ laserMode: true }), false, null],
    ['tool change', held({ ...job('toolChange') }), false, null],
  ] as const)('%s', (_, s, shown, gate) => {
    const v = holdSpindleView(s)
    expect(v.shown).toBe(shown)
    if (shown) expect(v.gate).toBe(gate)
  })

  it('is due once the held run stands still with the spindle turning', () => {
    expect(holdSpindleAutoDue(held())).toBe(true)
    expect(holdSpindleAutoDue(held({ state: 'Hold:1' }))).toBe(false)
    expect(holdSpindleAutoDue(held({ spindle: 0, holdSpindle: 'stopped' }))).toBe(false)
    expect(holdSpindleAutoDue(held({ laserMode: true }))).toBe(false)
    expect(holdSpindleAutoDue(held({ ...job('programPause') }))).toBe(false)
  })
})

it('a touch-off place without a spot says what to do, and what cut since (DF1692)', () => {
  const text = (place: TouchOffPlace) => topPlaceText(topPlace(place, 'mm'), undefined)
  expect(text({ cutSince: ['Facing 1', 'clean-up.nc'] })).toBe(
    'the stock top: find a spot that is still uncut (cut since: Facing 1, clean-up.nc)',
  )
  expect(text({ cutSince: [], faced: { label: 'Facing 1' } })).toBe(
    'the stock top: find a spot that is still uncut (not Facing 1)',
  )
  expect(text({ cutSince: [] })).toBe('the stock top: find a spot that is still uncut')
})
