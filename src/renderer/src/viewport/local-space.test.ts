import { Group, PerspectiveCamera, Ray, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { localLook, localRay, worldPoint } from './local-space'

/** A group rolled over the X axis and moved, as the scene with the bottom up. */
function rolled(): Group {
  const g = new Group()
  g.rotation.x = Math.PI
  g.position.set(0, 60, -20)
  g.updateMatrixWorld(true)
  return g
}
const near = (v: Vector3, x: number, y: number, z: number) =>
  expect(v.distanceTo(new Vector3(x, y, z))).toBeLessThan(1e-9)

describe('local-space (DF1200)', () => {
  it('reads the pointer and the camera in the part frame of a turned scene', () => {
    const g = rolled()
    near(worldPoint([10, 5, -20], g), 10, 55, 0)
    const ray = localRay(new Ray(new Vector3(10, 55, 100), new Vector3(0, 0, -1)), g)
    near(ray.origin, 10, 5, -120)
    near(ray.direction, 0, 0, 1)
    const camera = new PerspectiveCamera()
    camera.updateMatrixWorld(true)
    near(localLook(camera, g), 0, 0, 1)
  })

  it('without a layer yet: the world', () => {
    near(worldPoint([1, 2, 3], null), 1, 2, 3)
    near(localRay(new Ray(new Vector3(1, 0, 0), new Vector3(0, 1, 0)), null).direction, 0, 1, 0)
  })
})
