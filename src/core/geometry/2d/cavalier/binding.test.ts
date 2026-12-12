// The C ABI binding: version check, and recovery from a trap (a Rust panic aborts) with a fresh
// instance and one unchanged retry. Doc: docs/architecture/shapes.md#2d-port
import { describe, expect, it } from 'vitest'
import { expectErrCode } from '../../../../shared/testing/result'
import { nodeCavalierWasm } from '../testing/node-wasm'
import { bindCavalierExports, CAVALIER_ABI_VERSION } from './binding'

interface Wasm {
  Module: new (b: Uint8Array) => object
  Instance: new (m: object, i: object) => { exports: Record<string, unknown> }
}
const wasm = (globalThis as unknown as { WebAssembly: Wasm }).WebAssembly
const square = { closed: true, v: [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0] }

describe('cavalier binding', () => {
  const module = new wasm.Module(nodeCavalierWasm())
  const real = () => new wasm.Instance(module, {}).exports

  it('offsets through the C ABI', () => {
    const b = bindCavalierExports(module, real()).unwrap()
    const out = b.shapeOffset([square], 1).unwrap()
    expect(out).toHaveLength(1)
    expect(out[0]!.neg).toBe(false)
    expect(Array.from(out[0]!.v)).toHaveLength(12)
  })

  it('checks the exports and the ABI version', () => {
    const x = real()
    expectErrCode(
      bindCavalierExports(module, { ...x, pline_boolean: undefined }),
      'geometry.evaluation',
    )
    const other = bindCavalierExports(module, { ...x, abi_version: () => CAVALIER_ABI_VERSION + 1 })
    expect(expectErrCode(other, 'geometry.evaluation').issues[0]?.rule).toBe('kernel')
  })

  const trapping = () => ({
    ...real(),
    shape_offset: () => {
      throw new Error('unreachable')
    },
  })

  it('a trapped call is retried once, unchanged, on a fresh instance (DF629)', () => {
    const b = bindCavalierExports(module, trapping()).unwrap()
    const want = bindCavalierExports(module, real()).unwrap().shapeOffset([square], 1).unwrap()
    expect(b.shapeOffset([square], 1).unwrap()).toEqual(want)
    expect(b.traps()).toBe(0)
  })

  it('a second trap fails the call with rule trap; the next call runs on a fresh instance', () => {
    const b = bindCavalierExports(module, trapping(), trapping).unwrap()
    const failed = expectErrCode(b.shapeOffset([square], 1), 'geometry.evaluation')
    expect(failed.issues[0]?.rule).toBe('trap')
    expect(failed.issues[0]?.params).toEqual({ cause: 'unreachable' })
    expect(b.traps()).toBe(1)
    // the other calls run on the restarted instance
    expect(b.plineOffset(square, 1).unwrap().length).toBeGreaterThan(0)
  })
})
