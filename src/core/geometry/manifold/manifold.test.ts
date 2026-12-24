import { beforeAll, describe, expect, it } from 'vitest'
import { fail, Ok } from '../../../shared/result'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { offsetLoft, type LabelledMesh } from '../loft'
import { translation } from '../model'
import type { SolidKernel } from '../solid-port'
import { signedVolume } from '../testing/mesh-oracles'
import { nodeManifoldSource } from '../testing/node-wasm'
import { loadManifold } from './index'

const box = (length: number, width: number, height: number, faces = 1): LabelledMesh =>
  offsetLoft(
    { kind: 'rectangle', length, width, cornerRadius: 0 },
    [
      { offset: 0, z: height },
      { offset: 0, z: 0 },
    ],
    { band: () => faces, top: faces + 1, bottom: faces + 2 },
  ).unwrap()

let kernel: SolidKernel

beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

describe('loadManifold', () => {
  it('loads with the package lookup and with a binary passed in by the host', async () => {
    const hosted = expectOk(await loadManifold(nodeManifoldSource()))
    expect(hosted.heapBytes().unwrap()).toBeGreaterThan(0)
    expect(kernel.heapBytes().isNone()).toBe(true)
  })

  it('fails with geometry.evaluation for a broken binary', async () => {
    expectErrCode(
      await loadManifold({ wasmBinary: new Uint8Array([0, 1, 2, 3]) }),
      'geometry.evaluation',
    )
  })
})

describe('withSolids', () => {
  it('builds a solid from a labelled mesh with status NoError and its volume', () => {
    const r = kernel.withSolids((s) => {
      const id = expectOk(s.reserveOriginalId())
      const solid = expectOk(s.fromMesh(box(10, 6, 2), id))
      return Ok({ status: expectOk(s.status(solid)), volume: expectOk(s.volume(solid)) })
    })
    expect(expectOk(r)).toEqual({ status: 'NoError', volume: expect.closeTo(120, 6) })
    expect(kernel.liveObjects()).toBe(0)
  })

  it('keeps (original id, face) labels through booleans and translation', () => {
    const r = kernel.withSolids((s) => {
      const a = expectOk(s.reserveOriginalId())
      const b = expectOk(s.reserveOriginalId())
      const big = expectOk(s.fromMesh(box(10, 10, 10, 1), a))
      const small = expectOk(
        s.transform(expectOk(s.fromMesh(box(4, 4, 20, 5), b)), translation([0, 0, 5])),
      )
      const cut = expectOk(s.subtract(big, small))
      return s.toMesh(cut).map((m) => ({ m, a, b, volume: expectOk(s.volume(cut)) }))
    })
    const { m, a, b, volume } = expectOk(r)
    expect(volume).toBeCloseTo(1000 - 16 * 5, 6)
    const keys = new Set<string>()
    for (let t = 0; t < m.triangleFace.length; t++)
      keys.add(`${m.triangleOriginal[t]}:${m.triangleFace[t]}`)
    // big: walls, top (pierced), bottom; small: its walls and bottom (the floor of the hole)
    expect(keys).toEqual(new Set([`${a}:1`, `${a}:2`, `${a}:3`, `${b}:5`, `${b}:7`]))
    expect(m.indices.length).toBe(3 * m.triangleFace.length)
    expect(
      signedVolume({ positions: Float64Array.from(m.positions), triangles: m.indices }),
    ).toBeCloseTo(volume, 3)
    expect(kernel.liveObjects()).toBe(0)
  })

  it('places a solid with an exact axis rotation plus translation, labels and volume kept', () => {
    // u → −y, v → +z, n → −x (u × v = n), origin (100, 50, −20)
    const r = kernel.withSolids((s) => {
      const id = expectOk(s.reserveOriginalId())
      const placed = expectOk(
        s.transform(expectOk(s.fromMesh(box(10, 6, 2, 3), id)), {
          origin: [100, 50, -20],
          u: [0, -1, 0],
          v: [0, 0, 1],
          n: [-1, 0, 0],
        }),
      )
      return s.toMesh(placed).map((m) => ({ m, volume: expectOk(s.volume(placed)) }))
    })
    const { m, volume } = expectOk(r)
    expect(volume).toBeCloseTo(120, 6)
    const axis = (a: number) => {
      const vs = Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[3 * i + a]!)
      return [Math.min(...vs), Math.max(...vs)]
    }
    // local x ∈ ±5 → y = 50 ∓ x; local y ∈ ±3 → z = −20 + y; local z ∈ 0..2 → x = 100 − z
    expect(axis(0)).toEqual([98, 100])
    expect(axis(1)).toEqual([45, 55])
    expect(axis(2)).toEqual([-23, -17])
    expect(new Set(m.triangleFace)).toEqual(new Set([3, 4, 5]))
    expect(
      signedVolume({ positions: Float64Array.from(m.positions), triangles: m.indices }),
    ).toBeCloseTo(120, 3)
    expect(kernel.liveObjects()).toBe(0)
  })

  it('decomposes into pieces and unions a batch', () => {
    const r = kernel.withSolids((s) => {
      const id = expectOk(s.reserveOriginalId())
      const one = expectOk(s.fromMesh(box(1, 1, 1), id))
      const two = expectOk(
        s.transform(expectOk(s.fromMesh(box(1, 1, 1), id)), translation([5, 0, 0])),
      )
      const both = expectOk(s.union([one, two]))
      const overlap = expectOk(s.intersect(both, one))
      return Ok({
        pieces: expectOk(s.decompose(both)).length,
        overlap: expectOk(s.volume(overlap)),
      })
    })
    expect(expectOk(r)).toEqual({ pieces: 2, overlap: expect.closeTo(1, 9) })
  })

  it('frees every object on Err and on a thrown bug', () => {
    const err = kernel.withSolids((s) => {
      expectOk(s.fromMesh(box(1, 1, 1), expectOk(s.reserveOriginalId())))
      return fail('internal.unexpected', 'stop')
    })
    expectErrCode(err, 'internal.unexpected')
    expect(kernel.liveObjects()).toBe(0)
    expect(() =>
      kernel.withSolids((s) => {
        expectOk(s.fromMesh(box(1, 1, 1), expectOk(s.reserveOriginalId())))
        throw new Error('bug')
      }),
    ).toThrow('bug')
    expect(kernel.liveObjects()).toBe(0)
  })

  it('wraps library exceptions: an open mesh is geometry.evaluation', () => {
    const open = box(1, 1, 1)
    const torn: LabelledMesh = {
      positions: open.positions,
      triangles: open.triangles.slice(3),
      faces: open.faces.slice(1),
    }
    const e = kernel.withSolids((s) => s.fromMesh(torn, expectOk(s.reserveOriginalId())))
    expectErrCode(e, 'geometry.evaluation')
    expect(kernel.liveObjects()).toBe(0)
  })

  // 40 000 WASM calls: ~1 s alone, several under a parallel `npm test` (docs/conventions/testing.md#commands)
  it(
    'frees the library object of a rejected mesh (heap stays flat)',
    { tags: ['heavy'] },
    async () => {
      const hosted = expectOk(await loadManifold(nodeManifoldSource()))
      const ring = offsetLoft(
        { kind: 'rectangle', length: 1, width: 1, cornerRadius: 0 },
        [
          { offset: 0, z: 1 },
          { offset: 0, z: 0 },
        ],
        { band: () => 1, top: 2, bottom: 3 },
      ).unwrap()
      const torn: LabelledMesh = {
        positions: ring.positions,
        triangles: ring.triangles.slice(3),
        faces: ring.faces.slice(1),
      }
      const reject = () =>
        hosted.withSolids((s) => s.fromMesh(torn, expectOk(s.reserveOriginalId())))
      expectErrCode(reject(), 'geometry.evaluation')
      for (let i = 0; i < 50; i++) reject()
      const warm = hosted.heapBytes().unwrap()
      // heapBytes is the linear memory size, which only moves when the free heap (≈ 7 MB of the
      // initial 16 MB) runs out: ~190 B leaked per call before the fix, so 40 000 calls are needed
      // to show a leak. A plain check per call (≈ 14 µs; expect() costs about as much again) keeps
      // the loop well under a second.
      let wrong = 0
      for (let i = 0; i < 40000; i++) {
        const r = reject()
        if (!r.isErr() || r.unwrapErr().code !== 'geometry.evaluation') wrong++
      }
      expect(wrong).toBe(0)
      expect(hosted.heapBytes().unwrap() - warm).toBeLessThan(2 ** 20)
      expect(hosted.liveObjects()).toBe(0)
    },
  )

  it('a scope frees its own when it ends, and uses what lies round it', () => {
    kernel
      .withSolids((s) => {
        const make = (p: typeof s) =>
          expectOk(p.fromMesh(box(2, 2, 2), expectOk(p.reserveOriginalId())))
        const outer = make(s)
        const before = kernel.liveObjects()
        let inner: typeof outer | undefined
        const left = s.scope((k) => {
          inner = make(k)
          return k.scope((q) => q.subtract(outer, inner!).andThen((x) => q.volume(x)))
        })
        expect(expectOk(left)).toBeCloseTo(0, 9)
        expect(kernel.liveObjects()).toBe(before)
        expectErrCode(s.volume(inner!), 'internal.unexpected')
        expect(expectOk(s.volume(outer))).toBeCloseTo(8, 9)
        // the arena outside does not take what is made in an open scope
        s.scope((k) => {
          expectErrCode(s.volume(make(k)), 'internal.unexpected')
          return Ok(undefined)
        }).unwrap()
        expect(() =>
          s.scope((k) => {
            make(k)
            throw new Error('bug')
          }),
        ).toThrow('bug')
        expect(kernel.liveObjects()).toBe(before)
        return Ok(undefined)
      })
      .unwrap()
    expect(kernel.liveObjects()).toBe(0)
  })

  it('rejects a solid used outside its arena', () => {
    const leaked = expectOk(
      kernel.withSolids((s) => s.fromMesh(box(1, 1, 1), expectOk(s.reserveOriginalId()))),
    )
    const e = kernel.withSolids((s) => s.volume(leaked))
    expectErrCode(e, 'internal.unexpected')
  })
})
