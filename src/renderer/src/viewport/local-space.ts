// DF1200: Design's layers work in the part frame while the scene is posed (Scene's `PoseGroup`): the
// pointer's ray and the camera read in a layer's own frame, its points projected through it. Pure.
// Doc: docs/conventions/ui.md#the-selected-side-up-df1200
import { Matrix4, Vector3, type Camera, type Object3D, type Ray } from 'three'
import type { Vec3 } from './mesh'

/** A world ray in the object's frame. */
export const localRay = (ray: Ray, o: Object3D | null): Ray =>
  o === null ? ray.clone() : ray.clone().applyMatrix4(new Matrix4().copy(o.matrixWorld).invert())

/** A point of the object's frame in the world. */
export const worldPoint = (p: Vec3, o: Object3D | null, to = new Vector3()): Vector3 => {
  to.set(p[0], p[1], p[2])
  return o === null ? to : to.applyMatrix4(o.matrixWorld)
}

/** Where the camera looks (unit), in the object's frame. */
export const localLook = (camera: Camera, o: Object3D | null, to = new Vector3()): Vector3 => {
  camera.getWorldDirection(to)
  return o === null ? to : to.transformDirection(new Matrix4().copy(o.matrixWorld).invert())
}
