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

describe('portChoice (DF363)', () => {
  const base = { portPath: undefined, baud: 115_200, rememberedPort: undefined, portChosen: false }

  it('without memory: the port shown if still there, else the first USB one', () => {
    expect(portChoice({ ...base, ports: [BT, CH340, USB] })).toEqual({
      portPath: CH340.path,
      baud: 115_200,
    })
    expect(portChoice({ ...base, ports: [BT, USB], portPath: BT.path }).portPath).toBe(BT.path)
    expect(portChoice({ ...base, ports: undefined, portPath: 'x' })).toEqual({
      portPath: 'x',
      baud: 115_200,
    })
  })

  it('the machine’s last port and baud when present, found again by serial number if renamed', () => {
    const remembered = { path: BT.path, baud: 57_600 }
    expect(portChoice({ ...base, ports: [USB, BT], rememberedPort: remembered })).toEqual({
      portPath: BT.path,
      baud: 57_600,
    })
    const renamed = { path: '/dev/cu.usbmodem1201', baud: 250_000, serialNumber: 'A1' }
    expect(portChoice({ ...base, ports: [BT, USB], rememberedPort: renamed })).toEqual({
      portPath: USB.path,
      baud: 250_000,
    })
    // not plugged in: today's order
    expect(
      portChoice({ ...base, ports: [BT, CH340], rememberedPort: { path: USB.path, baud: 9600 } }),
    ).toEqual({ portPath: CH340.path, baud: 115_200 })
  })

  it('the window’s own choice wins while its port is there', () => {
    const s = {
      ports: [USB, BT],
      portPath: USB.path,
      baud: 230_400,
      rememberedPort: { path: BT.path, baud: 57_600 },
      portChosen: true,
    }
    expect(portChoice(s)).toEqual({ portPath: USB.path, baud: 230_400 })
    expect(portChoice({ ...s, ports: [BT] })).toEqual({ portPath: BT.path, baud: 230_400 })
  })
})
