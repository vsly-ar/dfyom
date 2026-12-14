// Identity of the tool in the spindle and of its machine (hardening DF712).
// Spec: docs/modes/run.md#the-tool-in-the-spindle-hardening-df712
import { describe, expect, it } from 'vitest'
import { holdsCopy, holdsTool, spindleMachine, spindleToolKey, toolOn } from './spindle-tool'

type Copy = Parameters<typeof spindleToolKey>[0]
const copy = (values: object, libraryItemId = 'tool-1') =>
  ({ libraryItemId, values }) as unknown as Copy

describe('tool key', () => {
  const key = spindleToolKey(copy({ diameter: 6, flutes: 2 }), [20])
  it('is the same for the same copy, whatever the order of its values and stickouts', () => {
    expect(spindleToolKey(copy({ flutes: 2, diameter: 6 }), [20, 20.0001])).toBe(key)
    expect(spindleToolKey(copy({ diameter: 6 }), [20, 12])).toBe(
      spindleToolKey(copy({ diameter: 6 }), [12, 20]),
    )
  })
  it.each([
    ['changed in the library', copy({ diameter: 6, flutes: 3 }), [20]],
    ['another item with the same values', copy({ diameter: 6, flutes: 2 }, 'tool-2'), [20]],
    ['another stickout', copy({ diameter: 6, flutes: 2 }), [22]],
  ])('differs: %s', (_n, c, stickouts) => {
    const other = spindleToolKey(c, stickouts)
    expect(other).not.toBe(key)
    expect(holdsTool({ tool: { key, name: 'T1' } }, other)).toBe(false)
  })
  it('not known never holds; no state at all (the virtual machine) holds the first tool', () => {
    expect(holdsTool({}, key)).toBe(false)
    expect(holdsTool({}, undefined)).toBe(false)
    expect(holdsTool({ tool: { key, name: 'T1' } }, undefined)).toBe(false)
    expect(holdsTool({ tool: { key, name: 'T1' } }, key)).toBe(true)
    expect(holdsTool(undefined, key)).toBe(true)
    expect(holdsCopy({ tool: { key, name: 'T1' } }, copy({ diameter: 6, flutes: 2 }))).toBe(true)
    expect(holdsCopy({}, copy({ diameter: 6, flutes: 2 }))).toBe(false)
  })
})

describe('machine', () => {
  const c = { machineKey: 'v1', libraryMachineId: 'm1', port: { path: '/dev/a' } }
  it('is the library machine and its cable: the USB serial number, else the port', () => {
    const usb = { serialNumber: 'S1' } as Parameters<typeof spindleMachine>[0]['usb']
    const here = spindleMachine({ ...c, usb })
    const record = { format: 1, machine: here, tool: { key: 'k', name: 'T' }, at: '' } as const
    expect(toolOn(record, spindleMachine({ ...c, port: { path: '/dev/b' }, usb }))).toEqual({
      tool: record.tool,
    })
    for (const other of [
      spindleMachine(c),
      spindleMachine({ ...c, libraryMachineId: 'm2', usb }),
      spindleMachine({ machineKey: 'v1', port: c.port, usb }),
    ])
      expect(toolOn(record, other)).toEqual({})
    expect(spindleMachine(c)).not.toEqual(spindleMachine({ ...c, port: { path: '/dev/b' } }))
    expect(toolOn(undefined, here)).toEqual({})
  })
})
