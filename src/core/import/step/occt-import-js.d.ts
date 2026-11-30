// The part of occt-import-js 0.0.23's API DFYOM uses (ADR 0022). Only src/core/import/step/occt.ts
// loads it, inside the import worker.
declare module 'occt-import-js' {
  export interface OcctParams {
    linearUnit?: 'millimeter' | 'centimeter' | 'meter' | 'inch' | 'foot'
    linearDeflectionType?: 'bounding_box_ratio' | 'absolute_value'
    linearDeflection?: number
    angularDeflection?: number
  }
  export interface OcctMesh {
    name?: string
    color?: readonly number[]
    brep_faces?: readonly { first: number; last: number; color?: readonly number[] | null }[]
    attributes: {
      position: { array: ArrayLike<number> }
      normal?: { array: ArrayLike<number> }
    }
    index: { array: ArrayLike<number> }
  }
  export interface OcctNode {
    name?: string
    meshes: readonly number[]
    children: readonly OcctNode[]
  }
  export interface OcctResult {
    success: boolean
    root: OcctNode
    meshes: readonly OcctMesh[]
  }
  export interface OcctModule {
    ReadStepFile(content: Uint8Array, params: OcctParams | null): OcctResult
  }
  const factory: (options?: { wasmBinary?: ArrayBuffer | Uint8Array }) => Promise<OcctModule>
  export default factory
}
