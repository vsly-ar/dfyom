// Hardening DF552 (UX audit 3 M8): the tray STEP fixture's mesh, as the reference ghost shows it,
// gives its two counterbored holes' centres as snap targets: their pitch reads 80 mm, centre to
// centre (the vertex-only snap read 71.43 mm, rim to rim). Doc: docs/conventions/ui.md#snap-and-measure
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { edgeSnapFeatures } from '../geometry/snap-features'
import { stepImportTask } from '../import/step/task'
import { stepPath, stepWorkers } from '../import/step/step.testing'
import { featureEdges } from './mesh-section'

const ctl = { signal: new AbortController().signal, progress: () => undefined }

describe('edge snap targets of the tray (DF552)', () => {
  it('the counterbored holes’ centres, 80 mm apart on the top', async () => {
    const r = expectOk(await stepWorkers().run(stepImportTask, { path: stepPath('tray') }, ctl))
    const body = r.bodies[0]!
    const soup = new Float32Array(body.indices.length * 3)
    body.indices.forEach((v, i) => soup.set(body.positions.subarray(3 * v, 3 * v + 3), 3 * i))
    const f = edgeSnapFeatures(expectOk(featureEdges(soup)))
    const top = body.bounds.max.z
    // the counterbores' rims on the top face (Ø 10)
    const rims = f.circles.filter(
      (c) => Math.abs(c.centre[2] - top) < 1e-3 && Math.abs(c.radius - 5) < 0.05,
    )
    expect(rims).toHaveLength(2)
    const [a, b] = rims.map((c) => c.centre)
    expect(Math.hypot(a![0] - b![0], a![1] - b![1])).toBeCloseTo(80, 2)
    // each hole's rims are coaxial: the counterbore's step and the bore share the axis
    for (const rim of rims) {
      const axis = f.circles.filter(
        (c) => Math.hypot(c.centre[0] - rim.centre[0], c.centre[1] - rim.centre[1]) < 1e-3,
      )
      expect(axis.length).toBeGreaterThanOrEqual(2)
    }
    // the outline's straight edges give midpoints, e.g. the middle of a top edge
    expect(f.midpoints.length).toBeGreaterThan(0)
  })
})
