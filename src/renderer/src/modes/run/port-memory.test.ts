import { describe, expect, it } from 'vitest'
import type { SerialPortInfo } from '../../../../core/run/serial'
import { serialPortName } from './machine-state'
import { portChoice } from './run-store'

const USB: SerialPortInfo = { path: '/dev/cu.usbmodem1101', usb: true, serialNumber: 'A1' }
const CH340: SerialPortInfo = { path: '/dev/cu.wchusbserial14220', usb: true }
const BT: SerialPortInfo = { path: '/dev/tty.Bluetooth-Incoming-Port', usb: false }

describe('serialPortName (DF360)', () => {
  it('names the port by its last segment without the macOS cu./tty. prefix', () => {
    expect(serialPortName('/dev/cu.wchusbserial14220')).toBe('wchusbserial14220')
    expect(serialPortName('/dev/tty.usbserial-1420')).toBe('usbserial-1420')
    expect(serialPortName('/dev/ttyUSB0')).toBe('ttyUSB0')
    expect(serialPortName('COM3')).toBe('COM3')
    expect(serialPortName('\\\\.\\COM12')).toBe('COM12')
  })
})

describe('portChoice (DF363, DF1480)', () => {
  const base = {
    portPath: undefined,
    baud: 115_200,
    rememberedPort: undefined,
    chosenPort: undefined,
    baudChosen: false,
  }
  const NONE = { chosenPort: undefined, portNote: undefined }

  it('without memory: the port shown if still there, else the first USB one, else none', () => {
    expect(portChoice({ ...base, ports: [BT, CH340, USB] })).toEqual({
      ...NONE,
      portPath: CH340.path,
      baud: 115_200,
    })
    expect(portChoice({ ...base, ports: [BT, USB], portPath: BT.path }).portPath).toBe(BT.path)
    expect(portChoice({ ...base, ports: undefined, portPath: 'x' })).toEqual({
      ...NONE,
      portPath: 'x',
      baud: 115_200,
    })
    expect(portChoice({ ...base, ports: [BT] }).portPath).toBeUndefined()
  })

  it('the machine’s last port and baud when present, found again by serial number if renamed', () => {
    const remembered = { path: BT.path, baud: 57_600 }
    expect(portChoice({ ...base, ports: [USB, BT], rememberedPort: remembered })).toEqual({
      ...NONE,
      portPath: BT.path,
      baud: 57_600,
    })
    const renamed = { path: '/dev/cu.usbmodem1201', baud: 250_000, serialNumber: 'A1' }
    expect(portChoice({ ...base, ports: [BT, USB], rememberedPort: renamed })).toEqual({
      ...NONE,
      portPath: USB.path,
      baud: 250_000,
    })
  })

  it('the window’s own choice wins while its port is there; its baud stays', () => {
    const s = {
      ports: [USB, BT],
      portPath: USB.path,
      baud: 230_400,
      rememberedPort: { path: BT.path, baud: 57_600 },
      chosenPort: USB.path,
      baudChosen: true,
    }
    expect(portChoice(s)).toMatchObject({ portPath: USB.path, baud: 230_400 })
    expect(portChoice({ ...s, ports: [BT] })).toEqual({
      ...NONE,
      portPath: BT.path,
      baud: 230_400,
    })
  })

  describe('an adapter without a serial number beside a PC’s built-in ports (DF1480)', () => {
    const S0: SerialPortInfo = { path: '/dev/ttyS0', usb: false }
    const ch = (path: string): SerialPortInfo => ({
      path,
      usb: true,
      vendorId: '1a86',
      productId: '7523',
    })
    const USB0 = ch('/dev/ttyUSB0')
    const last = { path: USB0.path, baud: 115_200, vendorId: '1a86', productId: '7523' }
    const linux = { ...base, rememberedPort: last }

    it('switched off and on again after a choice in the list: its port again, not ttyS0', () => {
      let s = {
        ...linux,
        ports: [USB0, S0],
        portPath: USB0.path,
        chosenPort: USB0.path as string | undefined,
      }
      // off: Refresh selects nothing in its place and drops the choice
      const off = portChoice({ ...s, ports: [S0] })
      expect(off).toMatchObject({ portPath: undefined, chosenPort: undefined })
      s = { ...s, ...off } as typeof s
      expect(portChoice({ ...s, ports: [USB0, S0] })).toMatchObject({
        portPath: USB0.path,
        portNote: undefined,
      })
    })

    it('back under another path: selected as the only one of its kind, and said so', () => {
      expect(portChoice({ ...linux, ports: [ch('/dev/ttyUSB1'), S0] })).toMatchObject({
        portPath: '/dev/ttyUSB1',
        portNote: 'otherPath',
      })
    })

    it('several of its kind: never one of them by guess; at the last path with a note', () => {
      expect(
        portChoice({ ...linux, ports: [ch('/dev/ttyUSB1'), ch('/dev/ttyUSB2')] }),
      ).toMatchObject({ portPath: undefined, portNote: undefined })
      expect(portChoice({ ...linux, ports: [USB0, ch('/dev/ttyUSB1')] })).toMatchObject({
        portPath: USB0.path,
        portNote: 'severalAlike',
      })
    })

    it('another kind of device at the path, or elsewhere: not selected', () => {
      const ftdi = { ...USB0, vendorId: '0403', productId: '6001' }
      expect(portChoice({ ...linux, ports: [ftdi, S0] }).portPath).toBeUndefined()
      expect(portChoice({ ...linux, ports: [{ ...ftdi, path: '/dev/ttyUSB1' }] }).portPath).toBe(
        undefined,
      )
    })
  })
})
