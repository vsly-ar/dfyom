/**
 * The material fingerprint of a stock snapshot, for tests that pin the truth's bytes
 * (docs/architecture/stock-model.md#material-fingerprints): FNV-1a in two lanes over the snapshot's
 * values, keys sorted, typed arrays byte for byte.
 *
 * The snapshot's content `key` (SM-5, docs/architecture/stock-model.md#snapshots-and-their-keys) is
 * left out, at every level: it names how the material was reached (the toolpaths, tools and setup
 * frames hashed), not the material, so a change of what a key hashes (SM-10r keyed the setup frame
 * by its twelve numbers) never moves a fingerprint; only a change that cuts differently does.
 */

/** A hex fingerprint of a snapshot's material (every field but the content `key`). */
export function materialFingerprint(o: unknown): string {
  let a = 0x811c9dc5
  let b = 0x01000193
  const byte = (x: number) => {
    a = Math.imul(a ^ x, 0x01000193) >>> 0
    b = Math.imul(b ^ x, 0x0100019d) >>> 0
  }
  const text = (t: string) => {
    for (let i = 0; i < t.length; i++) byte(t.charCodeAt(i) & 0xff)
  }
  const walk = (v: unknown): void => {
    if (ArrayBuffer.isView(v)) {
      text(`T${v.byteLength}`)
      const x = new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
      for (let i = 0; i < x.length; i++) byte(x[i]!)
    } else if (typeof v !== 'object' || v === null) text(`V${String(v)}`)
    else
      for (const k of Object.keys(v).sort()) {
        if (k === 'key') continue
        text(`K${k}`)
        walk((v as Record<string, unknown>)[k])
      }
  }
  walk(o)
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')
}
