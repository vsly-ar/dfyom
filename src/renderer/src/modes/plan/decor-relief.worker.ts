/**
 * PW15b: the plan window's relief worker (a module Web Worker, bundled by Vite from
 * `new Worker(new URL(...))` in `decor-relief-client.ts`): a decorative pass's relief and its
 * images off the window's main thread (`decor-relief-work.ts`), the drawing's then encoded to a
 * PNG data URL here (`OffscreenCanvas`) so the window only lays it out.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw15b
 */
import { handleRelief, type ReliefReply, type ReliefRequest } from './decor-relief-work'

/** The drawing's image as a PNG data URL; undefined where this worker cannot encode one. */
async function encode(pixels: Uint8ClampedArray, nu: number, nv: number) {
  if (typeof OffscreenCanvas === 'undefined') return undefined
  const canvas = new OffscreenCanvas(nu, nv)
  const ctx = canvas.getContext('2d')
  if (ctx === null) return undefined
  const img = ctx.createImageData(nu, nv)
  img.data.set(pixels)
  ctx.putImageData(img, 0, 0)
  const bytes = new Uint8Array(
    await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer(),
  )
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return `data:image/png;base64,${btoa(bin)}`
}

self.onmessage = async (e: MessageEvent<ReliefRequest>) => {
  const t0 = performance.now()
  const { transfer, ...reply } = handleRelief(e.data)
  const r = reply.relief
  let out: ReliefReply = reply
  let send = transfer
  if (r?.draw !== undefined) {
    const href = await encode(r.draw, r.nu, r.nv).catch(() => undefined)
    if (href !== undefined) {
      const { draw: _, ...rest } = r
      out = { id: reply.id, relief: { ...rest, href, ms: performance.now() - t0 } }
      send = [r.multiply.buffer]
    }
  }
  self.postMessage(out, { transfer: send })
}
