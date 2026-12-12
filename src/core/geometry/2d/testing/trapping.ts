/**
 * Test-only 2D port whose library calls trap on demand (DF629): every instance, the restarted
 * ones included, has its `shape_offset`, `pline_offset` and `pline_boolean` wrapped; `trapIf`
 * picks the calls (numbered from 0 across instances, retries included) that throw as a trap does.
 * Doc: docs/architecture/shapes.md#traps-of-the-library
 */
import { bindCavalierExports } from '../cavalier/binding'
import { createCavalierPort } from '../cavalier'
import type { Region2dPort } from '../port'
import { nodeCavalierWasm } from './node-wasm'

interface Wasm {
  Module: new (b: Uint8Array) => object
  Instance: new (m: object, i: object) => { exports: Record<string, unknown> }
}

const CALLS = ['shape_offset', 'pline_offset', 'pline_boolean'] as const

export interface TrappingRegion2d {
  readonly port: Region2dPort
  /** Library calls so far (trapped ones and retries included). */
  calls(): number
  /** Which calls trap from now on (by number); `reset` clears it and the count. */
  trapIf(pick: ((call: number) => boolean) | undefined): void
  reset(): void
}

export function trappingRegion2d(): TrappingRegion2d {
  const wasm = (globalThis as unknown as { WebAssembly: Wasm }).WebAssembly
  const module = new wasm.Module(nodeCavalierWasm())
  let calls = 0
  let pick: ((call: number) => boolean) | undefined
  const instance = (): Record<string, unknown> => {
    const real = new wasm.Instance(module, {}).exports
    const out: Record<string, unknown> = { ...real }
    for (const k of CALLS) {
      const f = real[k] as (...a: number[]) => number
      out[k] = (...a: number[]) => {
        const c = calls++
        if (pick?.(c) === true) throw new RangeError('injected trap (out of memory)')
        return f(...a)
      }
    }
    return out
  }
  const binding = bindCavalierExports(module, instance(), instance).expect('the 2D module binds')
  return {
    port: createCavalierPort(binding),
    calls: () => calls,
    trapIf: (p) => {
      pick = p
    },
    reset: () => {
      calls = 0
      pick = undefined
    },
  }
}
