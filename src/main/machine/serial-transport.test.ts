// `SerialTransport` over serialport's mock binding (no hardware), and `nodeSerialPorts` loading the
// real native binding. Spec: docs/modes/run-machine.md#testing
import { afterEach, describe, expect, it } from 'vitest'
import { SerialPortMock } from 'serialport'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import {
  nodeSerialPorts,
  portInfo,
  serialPortsOf,
  withoutDevice,
  type PortStream,
} from './serial-transport'

const MockBinding = SerialPortMock.binding

const PATH = '/dev/cu.usbmodemTEST'

const mockPorts = serialPortsOf(async () => ({
  list: () => SerialPortMock.list(),
  create: (path, baudRate) =>
    new SerialPortMock({ path, baudRate, autoOpen: false }) as unknown as PortStream,
}))

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

afterEach(() => MockBinding.reset())

describe('SerialTransport (mock binding)', () => {
  it('lists ports with USB info', async () => {
    MockBinding.createPort(PATH, { echo: false, record: true, vendorId: '2341', productId: '0043' })
    MockBinding.createPort('/dev/ttyS0', { echo: false, record: false })
    const ports = expectOk(await mockPorts.list())
    const usb = ports.find((p) => p.path === PATH)
    expect(usb).toMatchObject({ vendorId: '2341', productId: '0043', usb: true })
  })

  it('writes bytes, delivers received ones, closes without a lost-connection report', async () => {
    MockBinding.createPort(PATH, { echo: false, record: true })
    const t = expectOk(await mockPorts.open(PATH, 115_200))
    const got: number[] = []
    t.onData((b) => got.push(...b))
    const lost: string[] = []
    t.onClose?.((r) => lost.push(r))
    expectOk(await t.write(new TextEncoder().encode('$$\n')))
    const port = (t as unknown as { port: SerialPortMock }).port
    expect(new TextDecoder().decode(port.port?.recording)).toBe('$$\n')
    port.port?.emitData(Buffer.from('ok\r\n'))
    await sleep(20)
    expect(new TextDecoder().decode(new Uint8Array(got))).toBe('ok\r\n')
    expectOk(await t.close())
    expect(lost).toEqual([])
    expectErrCode(await t.write(new Uint8Array([0x3f])), 'machine.connection')
  })

  it('a port that goes away reports close once', async () => {
    MockBinding.createPort(PATH, { echo: false, record: false })
    const t = expectOk(await mockPorts.open(PATH, 115_200))
    const lost: string[] = []
    t.onClose?.((r) => lost.push(r))
    const port = (t as unknown as { port: SerialPortMock }).port
    port.emit('close', Object.assign(new Error('device disconnected'), { disconnected: true }))
    port.emit('error', new Error('again'))
    expect(lost).toEqual(['device disconnected'])
  })

  it('opening a missing port fails with machine.connection and the path', async () => {
    const r = await mockPorts.open('/dev/missing', 115_200)
    expectErrCode(r, 'machine.connection')
    expect(r.unwrapErr().message).toContain('/dev/missing')
  })

  it('a module that does not load fails as machine.connection', async () => {
    const broken = serialPortsOf(() => Promise.reject(new Error('no binding')))
    expectErrCode(await broken.list(), 'machine.connection')
    expectErrCode(await broken.open(PATH, 115_200), 'machine.connection')
  })

  it('maps port info', () => {
    expect(portInfo({ path: '/dev/ttyS0', manufacturer: '' })).toEqual({
      path: '/dev/ttyS0',
      usb: false,
    })
  })
})

describe('ports without a device (DF1508)', () => {
  /** `/sys` of a PC with one real UART (ttyS0), and what else a tty may say. */
  const sys: Record<string, string> = {
    'ttyS0/type': '4\n',
    'ttyS0/iomem_base': '0x0\n',
    'ttyS1/type': '0\n',
    'ttyS1/iomem_base': '0x0\n',
    // registers mapped in memory, its type not known
    'ttyS4/type': '0\n',
    'ttyS4/iomem_base': '0xFE030000\n',
    // an older kernel: no iomem_base
    'ttyS5/type': '0\n',
    'ttyS6/type': '\n',
    'ttyS6/iomem_base': '0x0\n',
    // never asked for: not one of the PC's own ports
    'ttyUSB0/type': '0\n',
    'ttyUSB0/iomem_base': '0x0\n',
    'ttyAMA0/type': '0\n',
    'ttyAMA0/iomem_base': '0x0\n',
  }
  const read = (path: string) => {
    const v = sys[path.replace('/sys/class/tty/', '')]
    return v === undefined ? Promise.reject(new Error('ENOENT')) : Promise.resolve(v)
  }

  it('leaves out only a ttyS the kernel found no UART behind; keeps every other one', async () => {
    const names = ['S0', 'S1', 'S4', 'S5', 'S6', 'S7', 'USB0', 'AMA0']
    const list = () => Promise.resolve(names.map((n) => ({ path: `/dev/tty${n}` })))
    const create = () => {
      throw new Error('listing opens nothing')
    }
    const ports = expectOk(await serialPortsOf(async () => ({ list, create }), read).list())
    expect(ports.map((p) => p.path)).toEqual(
      names.filter((n) => n !== 'S1').map((n) => `/dev/tty${n}`),
    )
    // without a reader (macOS, Windows) nothing is judged
    const all = expectOk(await serialPortsOf(async () => ({ list, create })).list())
    expect(all).toHaveLength(names.length)
  })

  it('keeps a port with a USB vendor id whatever its name', async () => {
    expect(await withoutDevice({ path: '/dev/ttyS1', usb: true }, read)).toBe(false)
    expect(await withoutDevice({ path: '/dev/ttyS1', usb: false }, read)).toBe(true)
  })
})

describe('nodeSerialPorts (native binding)', () => {
  it('loads serialport and lists the ports of this machine', async () => {
    const ports = expectOk(await nodeSerialPorts.list())
    expect(Array.isArray(ports)).toBe(true)
  })
})
