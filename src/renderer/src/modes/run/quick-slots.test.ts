// Quick slots, pure (hardening DF217/DF218): the settings key, rows, set/clear, labels, the store
// gate, the "→0" and position slot (DF242) hover targets, and the `quickSlots` setting's schema and merge.
// Spec: docs/modes/run-goto.md#quick-slots-df217, #hover-preview-df218
import { describe, expect, it } from 'vitest'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import {
  AppSettingsPatchSchema,
  AppSettingsSchema,
  mergeSettings,
} from '../../../../shared/settings'
import {
  fullCoords,
  inWork,
  NO_PROJECT_SLOTS_KEY,
  quickSlotsKey,
  shortLabel,
  slotRow,
  storeGate,
  slotHoverTarget,
  withSlot,
  workFrameGate,
  workOffsetOf,
  zeroHoverTarget,
} from './quick-slots'

const homed = (patch: Partial<RunStatus> = {}): RunStatus => ({
  ...closedStatus(),
  connection: { state: 'open', target: 'virtual', timeScale: 1 },
  state: 'Idle',
  homed: true,
  envelope: { travel: [800, 600, 100], homingMask: 0, pullOff: 1, softLimits: true },
  mpos: [-300, -200, -82],
  wpos: [-50, -50, -2],
  workZero: [-250, -150, -80],
  ...patch,
})

describe('quick slots (DF217)', () => {
  it('keys per project id, without a copy suffix; * without a project', () => {
    expect(quickSlotsKey('project-abc')).toBe('project-abc')
    expect(quickSlotsKey('project-abc~3')).toBe('project-abc')
    expect(quickSlotsKey(undefined)).toBe(NO_PROJECT_SLOTS_KEY)
  })

  it('rows are padded to four; set and clear keep the other slots and row', () => {
    expect(slotRow(undefined, 'zero')).toEqual([null, null, null, null])
    const a = withSlot(undefined, 'position', 1, { at: [1, 2, 3], date: 'd' })
    expect(a).toEqual({
      zero: [null, null, null, null],
      position: [null, { at: [1, 2, 3], date: 'd' }, null, null],
    })
    const b = withSlot(a, 'zero', 3, { at: [4, 5, 6], date: 'e' })
    expect(slotRow(b, 'position')[1]).toEqual({ at: [1, 2, 3], date: 'd' })
    expect(slotRow(withSlot(b, 'position', 1, null), 'position')).toEqual([null, null, null, null])
    // out of range: nothing changes
    expect(withSlot(b, 'zero', 9, { at: [0, 0, 0], date: 'x' })).toEqual(b)
  })

  it('labels: X Y in whole project units, full coordinates with a real minus', () => {
    expect(shortLabel([-412.3, -233.6, -5], 'mm')).toBe('−412 −234')
    expect(shortLabel([-0.2, 25.4, 0], 'mm')).toBe('0 25')
    expect(shortLabel([-254, 25.4, 0], 'inch')).toBe('−10 1')
    expect(fullCoords([-412.3, 0, -5], 'mm')).toBe('X −412.300 Y 0.000 Z −5.000')
  })

  it('DF1676: in work coordinates by the live offset, in both units; none without a work zero', () => {
    const live = homed({ workZero: [-250, -150, -80] })
    expect(workOffsetOf(live)).toEqual([-250, -150, -80])
    const at = inWork([-300, -200, -82], workOffsetOf(live))
    expect(fullCoords(at, 'mm')).toBe('X −50.000 Y −50.000 Z −2.000')
    expect(shortLabel(at, 'inch')).toBe('−2 −2')
    // G92 or a tool length counts as in the Position table
    expect(workOffsetOf(homed({ mpos: [-10, -10, -10], wpos: [0.1, 0.2, -5] }))).toEqual([
      -10.1, -10.2, -5,
    ])
    expect(workFrameGate(live)).toBeNull()
    expect(workFrameGate(homed({ workZero: [0, 0, 0] }))).toBe('No work zero is set yet.')
    expect(workFrameGate(homed({ workZero: [1, 0, 0], homed: false }))).toMatch(/^Home the machine/)
    expect(workFrameGate(closedStatus())).toBe('Connect to a machine first.')
  })

  it('stores only connected and homed (machine coordinates count from power-up before)', () => {
    expect(storeGate(closedStatus())).toBe('Connect to a machine first.')
    expect(storeGate(homed({ homed: false }))).toMatch(/^Home the machine first/)
    expect(storeGate(homed())).toBeNull()
  })

  it('"→0" hover target: X lifts to the safe height and stays up; Z alone; none unhomed', () => {
    const s = homed()
    // safe height: the stock top (work Z 0 at machine −80) + 5 mm
    expect(zeroHoverTarget(s, 'x', undefined)).toEqual([-250, -200, -75])
    expect(zeroHoverTarget(s, 'z', undefined)).toEqual([-300, -200, -80])
    expect(zeroHoverTarget(s, 'y', 10)).toEqual([-300, -150, -70])
    expect(zeroHoverTarget(homed({ homed: false }), 'x', undefined)).toBeUndefined()
  })

  it('position slot hover target (DF242): X Y of the slot, Z kept or up to the safe height', () => {
    const at = [-400, -300, -90] as const
    // above the safe height: the current Z, never the stored Z
    expect(
      slotHoverTarget(homed({ mpos: [-300, -200, -10], wpos: [-50, -50, 70] }), at, 10),
    ).toEqual([-400, -300, -10])
    // inside the stock: up to the safe height (stock top −80 + 10)
    expect(slotHoverTarget(homed(), at, 10)).toEqual([-400, -300, -70])
    expect(slotHoverTarget(homed({ homed: false }), at, 10)).toBeUndefined()
  })

  it('the setting: default empty, merged by project key, refused when malformed', () => {
    expect(AppSettingsSchema.parse({}).quickSlots).toEqual({})
    const rec = withSlot(undefined, 'zero', 0, { at: [1, 2, 3], date: 'd' })
    const patch = AppSettingsPatchSchema.parse({ quickSlots: { p1: rec } })
    const merged = mergeSettings(
      mergeSettings(AppSettingsSchema.parse({}), { quickSlots: { other: rec } }),
      patch,
    )
    expect(Object.keys(merged.quickSlots).sort()).toEqual(['other', 'p1'])
    expect(
      AppSettingsPatchSchema.safeParse({
        quickSlots: { p1: { zero: [null, null, null, null, null], position: [] } },
      }).success,
    ).toBe(false)
    expect(
      AppSettingsPatchSchema.safeParse({
        quickSlots: { p1: { zero: [{ at: [1, 2], date: 'd' }], position: [] } },
      }).success,
    ).toBe(false)
  })
})
