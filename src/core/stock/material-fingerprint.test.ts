// The truth's bytes pinned in `npm run check` (docs/architecture/stock-model.md#material-fingerprints):
// the enclosure programs swept at 1 mm from the top and bottom, from a side face and tilted 15°,
// each model's material fingerprint fixed. `tri-dexel.perf.ts` pins the same cases at 0.25 mm,
// but `npm run perf` is outside the check; a change that cuts differently fails here and updates
// these values (and the perf file's) with its reason.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { Vec3 } from '../toolpath/model'
import {
  ENCLOSURE_BOTTOM_NC,
  ENCLOSURE_STOCK,
  ENCLOSURE_TOP_NC,
  parseGcode,
  readGcode,
} from '../toolpath/testing/gcode'
import { toolProfile } from '../toolpath/tool-profile'
import { turnFrame } from './frames'
import { faceSetupFrame, snapshotKey } from './query'
import { simulateStock } from './simulate-stock'
import { materialFingerprint } from './testing/fingerprint'
import { TriDexel } from './tri-dexel'

const top = () => parseGcode(readGcode(ENCLOSURE_TOP_NC))
const bottom = () => parseGcode(readGcode(ENCLOSURE_BOTTOM_NC))
const S = ENCLOSURE_STOCK

describe('material fingerprints of the enclosure at 1 mm', () => {
  it('top + bottom into three families', () => {
    const sim = expectOk(
      simulateStock(
        {
          stock: S,
          cell: 1,
          setups: [
            { direction: '+z', rotation: 0, toolpaths: top() },
            { direction: '-z', rotation: 0, toolpaths: bottom() },
          ],
        },
        { families: 'xyz' },
      ),
    )
    expect(materialFingerprint(sim.model.snapshot())).toBe('1e0b995a04243896')
  })

  it('the top program from a +y side face', () => {
    const sim = expectOk(
      simulateStock({
        stock: { length: S.length, width: S.thickness, thickness: S.width },
        cell: 1,
        setups: [{ direction: '+y', rotation: 0, toolpaths: top() }],
      }),
    )
    expect(materialFingerprint(sim.model.snapshot())).toBe('c362e4c70c0b5a37')
  })

  it('the top program tilted 15° about the front edge', () => {
    const face = faceSetupFrame('+z', S)
    const frame = turnFrame(face, face.u, (-15 * Math.PI) / 180, face.origin)
    const m = new TriDexel(S, 1, { families: 'xyz' })
    for (const { tool, toolpath } of top()) {
      const profile = toolProfile(tool)
      let at: Vec3 | undefined
      for (const pass of toolpath.passes)
        at = expectOk(m.sweepFrame(frame, profile, at, pass.moves, { defer: true }))
    }
    m.flush()
    expect(materialFingerprint(m.snapshot())).toBe('5d592033657ba827')
  })

  it('leaves the content key out: the same material under another key reads the same', () => {
    const m = new TriDexel({ length: 10, width: 8, thickness: 4 }, 1)
    const before = materialFingerprint(m.snapshot())
    m.key = snapshotKey('another key')
    expect(materialFingerprint(m.snapshot())).toBe(before)
    m.z.remove(0, 0, 1, 2)
    expect(materialFingerprint(m.snapshot())).not.toBe(before)
  })
})
