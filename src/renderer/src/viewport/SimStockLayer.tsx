// The simulated stock in the run scene (hardening DF227 SM4): the column map's top, bottom and
// side walls as a lit surface, displaced in the vertex shader from one RG32F height texture
// (top, −bottom per cell) on a fixed 64 × 64-cell patch drawn once per tile (instanced), so a
// changed tile is a texture sub-upload (`copyTextureToTexture` from the window's map copy), never
// a new mesh. Owed tiles are uploaded once per rendered frame; nothing runs while no tile
// changed (frameloop "demand": a message invalidates). Material colours from `--vp-stock`: raw,
// machined (lighter, less saturated, widened to the rim) and the darker sides and bottom. An
// empty column (through cut) is not drawn; the walls meet in it. Finding markers: small
// `--danger` rings at their positions, drawn over the stock. Drawn in the setup's WCS through
// the pose. Props only. Doc: docs/modes/run-simulation.md#implementation-sm4
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useState } from 'react'
import {
  BackSide,
  Box2,
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  FloatType,
  FrontSide,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Matrix4,
  MeshStandardMaterial,
  NearestFilter,
  RGFormat,
  SRGBColorSpace,
  Vector2,
  type WebGLProgramParametersWithUniforms,
} from 'three'
import type { Palette, Rgb } from './colours'
import type { SimStockSource } from '../modes/run/sim-stock-store'
import {
  patchGeometry,
  simColours,
  simStockMatrix,
  takePending,
  tileOrigins,
  wallGeometry,
  type SimSurfaceData,
} from './sim-surface'
import type { SimTilesHeader } from '../../../core/run/sim/tiles'

/** What the run layer draws for the simulated stock (`RunScene.simStock`). */
export interface SimStockView {
  /** The window's map copy (changes in place; the layer subscribes). */
  readonly source: SimStockSource
  /** MPos → the scene's work coordinates: −WCO, plus the zero level in Z (as the tool marker). */
  readonly offset: readonly [number, number, number]
}

/** The simulation's findings in the run scene (`RunScene.simFindings`), work coordinates. */
export interface SimFindingsView {
  readonly points: readonly (readonly [number, number, number])[]
  /** The one chosen in the Simulation tab (index into `points`). */
  readonly chosen?: number | undefined
}

const noRaycast = (): void => {}

type Variant = 'top' | 'bottom' | 'wall'

const VERTEX_HEAD = /* glsl */ `
uniform sampler2D simMap;
uniform vec4 simGrid;
uniform vec2 simSize;
#ifndef SIM_WALL
attribute vec2 simTile;
#endif
varying float vSimMachined;
varying float vSimEmpty;
const float SIM_EPS = 1e-3;
ivec2 simClamp(ivec2 c) {
  return clamp(c, ivec2(0), ivec2(int(simGrid.x) - 1, int(simGrid.y) - 1));
}
// top and bottom of a cell (the texture holds top and −bottom)
vec2 simTopBot(ivec2 c) {
  vec2 t = texelFetch(simMap, simClamp(c), 0).rg;
  return vec2(t.r, -t.g);
}
bool simEmpty(vec2 tb) { return tb.x - tb.y <= SIM_EPS; }
// the surface's height; in an empty column top and bottom meet in between, inside the stock
float simZ(vec2 tb, bool bottom) {
  if (simEmpty(tb)) return clamp(0.5 * (tb.x + tb.y), 0.0, simGrid.w);
  return bottom ? tb.y : tb.x;
}
float simMachinedAt(vec2 tb) {
#if defined(SIM_WALL)
  return (tb.x < simGrid.w - SIM_EPS || tb.y > SIM_EPS) ? 1.0 : 0.0;
#elif defined(SIM_BOTTOM)
  return tb.y > SIM_EPS ? 1.0 : 0.0;
#else
  return tb.x < simGrid.w - SIM_EPS ? 1.0 : 0.0;
#endif
}
// cell centres; the border cells reach the stock's faces
float simX(int i) {
  return i <= 0 ? 0.0 : i >= int(simGrid.x) - 1 ? simSize.x : (float(i) + 0.5) * simGrid.z;
}
float simY(int j) {
  return j <= 0 ? 0.0 : j >= int(simGrid.y) - 1 ? simSize.y : (float(j) + 0.5) * simGrid.z;
}
`

const VERTEX_MAIN = /* glsl */ `
#ifdef SIM_WALL
  ivec2 simC = simClamp(ivec2(position.xy));
  vec2 simTB = simTopBot(simC);
  vec3 simPos = vec3(simX(simC.x), simY(simC.y), simZ(simTB, position.z < 0.5));
  vec3 objectNormal = normal;
  vSimMachined = simMachinedAt(simTB);
  vSimEmpty = 0.0;
#else
#ifdef SIM_BOTTOM
  const bool simBottom = true;
#else
  const bool simBottom = false;
#endif
  ivec2 simC = simClamp(ivec2(simTile + position.xy));
  vec2 simTB = simTopBot(simC);
  ivec2 simL = simClamp(simC - ivec2(1, 0));
  ivec2 simR = simClamp(simC + ivec2(1, 0));
  ivec2 simD = simClamp(simC - ivec2(0, 1));
  ivec2 simU = simClamp(simC + ivec2(0, 1));
  vec2 tbL = simTopBot(simL);
  vec2 tbR = simTopBot(simR);
  vec2 tbD = simTopBot(simD);
  vec2 tbU = simTopBot(simU);
  float simDx = simX(simR.x) - simX(simL.x);
  float simDy = simY(simU.y) - simY(simD.y);
  // central differences (the bottom's normal points down through the back side)
  float dzdx = simDx > 0.0 ? (simZ(tbR, simBottom) - simZ(tbL, simBottom)) / simDx : 0.0;
  float dzdy = simDy > 0.0 ? (simZ(tbU, simBottom) - simZ(tbD, simBottom)) / simDy : 0.0;
  vec3 objectNormal = normalize(vec3(-dzdx, -dzdy, 1.0));
  vec3 simPos = vec3(simX(simC.x), simY(simC.y), simZ(simTB, simBottom));
  // machined widened by a cell, so a pocket's rim and wall read as cut
  vSimMachined = max(simMachinedAt(simTB), max(max(simMachinedAt(tbL), simMachinedAt(tbR)),
    max(simMachinedAt(tbD), simMachinedAt(tbU))));
  vSimEmpty = simEmpty(simTB) ? 1.0 : 0.0;
#endif
`

const FRAGMENT_HEAD = /* glsl */ `
uniform vec3 simRaw;
uniform vec3 simMachined;
varying float vSimMachined;
varying float vSimEmpty;
`

const FRAGMENT_COLOUR = /* glsl */ `
#include <color_fragment>
  // a triangle whose corners are all empty columns is a through cut: nothing there
  if (vSimEmpty > 0.99) discard;
  diffuseColor.rgb = mix(simRaw, simMachined, step(0.5, vSimMachined));
`

interface SimUniforms {
  simMap: { value: DataTexture | null }
  simGrid: { value: [number, number, number, number] }
  simSize: { value: Vector2 }
  simRaw: { value: Color }
  simMachined: { value: Color }
}

/** A standard (lit) material whose vertices the height texture displaces. */
function simMaterial(variant: Variant, uniforms: SimUniforms): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ roughness: 0.85, metalness: 0 })
  m.side = variant === 'bottom' ? BackSide : FrontSide
  // pushed back a little: the toolpath lines on a cut floor stay in front of it
  m.polygonOffset = true
  m.polygonOffsetFactor = 1
  m.polygonOffsetUnits = 2
  m.defines = variant === 'bottom' ? { SIM_BOTTOM: '' } : variant === 'wall' ? { SIM_WALL: '' } : {}
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_HEAD}`)
      .replace('#include <beginnormal_vertex>', VERTEX_MAIN)
      .replace('#include <begin_vertex>', 'vec3 transformed = simPos;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_HEAD}`)
      .replace('#include <color_fragment>', FRAGMENT_COLOUR)
  }
  m.customProgramCacheKey = () => `dfyom-sim-stock-${variant}`
  return m
}

const linear = (c: Rgb): Color => new Color(c[0], c[1], c[2])

/** The whole height texture goes to the GPU with the next draw. */
function uploadWhole(t: DataTexture): void {
  t.needsUpdate = true
}

export function SimStockLayer({
  stock,
  palette,
}: {
  stock: SimStockView
  palette: Palette
}): React.JSX.Element | null {
  const invalidate = useThree((s) => s.invalidate)
  const gl = useThree((s) => s.gl)
  const { source } = stock
  // React re-renders on a new grid only; tiles go straight to the GPU
  const [data, setData] = useState<SimSurfaceData | undefined>(() => source.get())
  useEffect(() => {
    const sync = () => {
      const d = source.get()
      setData((now) => (now?.heights === d?.heights ? now : d))
      invalidate()
    }
    sync()
    return source.subscribe(sync)
  }, [source, invalidate])
  const header: SimTilesHeader | undefined = data?.header
  const nu = header?.nu
  const nv = header?.nv
  const heights = data?.heights

  const texture = useMemo(() => {
    if (heights === undefined || nu === undefined || nv === undefined) return undefined
    const t = new DataTexture(heights, nu, nv, RGFormat, FloatType)
    t.magFilter = NearestFilter
    t.minFilter = NearestFilter
    t.generateMipmaps = false
    t.needsUpdate = true
    return t
  }, [heights, nu, nv])
  // the same map as an upload source: never drawn, so `copyTextureToTexture` reads its data
  const upload = useMemo(() => {
    if (heights === undefined || nu === undefined || nv === undefined) return undefined
    return new DataTexture(heights, nu, nv, RGFormat, FloatType)
  }, [heights, nu, nv])
  useEffect(
    () => () => {
      texture?.dispose()
      upload?.dispose()
    },
    [texture, upload],
  )

  const colours = useMemo(() => simColours(palette.stock), [palette])
  const uniforms = useMemo(() => {
    const u = (raw: Rgb): SimUniforms => ({
      simMap: { value: null },
      simGrid: { value: [1, 1, 1, 1] },
      simSize: { value: new Vector2(1, 1) },
      simRaw: { value: linear(raw) },
      simMachined: { value: linear(colours.machined) },
    })
    return { top: u(colours.raw), bottom: u(colours.side), wall: u(colours.side) }
  }, [colours])
  const materials = useMemo(
    () => ({
      top: simMaterial('top', uniforms.top),
      bottom: simMaterial('bottom', uniforms.bottom),
      wall: simMaterial('wall', uniforms.wall),
    }),
    [uniforms],
  )
  useEffect(
    () => () => {
      materials.top.dispose()
      materials.bottom.dispose()
      materials.wall.dispose()
    },
    [materials],
  )
  // the grid's uniforms (shared objects: the compiled programs read them each frame)
  const stockBox = header?.stock
  const cell = header?.cell
  useEffect(() => {
    if (texture === undefined || stockBox === undefined || cell === undefined) return
    for (const u of [uniforms.top, uniforms.bottom, uniforms.wall]) {
      u.simMap.value = texture
      u.simGrid.value = [nu ?? 1, nv ?? 1, cell, stockBox.thickness]
      u.simSize.value.set(stockBox.length, stockBox.width)
    }
    invalidate()
  }, [texture, uniforms, nu, nv, cell, stockBox, invalidate])

  const patch = useMemo(() => {
    if (nu === undefined || nv === undefined) return undefined
    const p = patchGeometry()
    const g = new InstancedBufferGeometry()
    g.setAttribute('position', new BufferAttribute(p.positions, 3))
    g.setIndex(new BufferAttribute(p.index, 1))
    const origins = tileOrigins({ nu, nv })
    g.setAttribute('simTile', new InstancedBufferAttribute(origins, 2))
    g.instanceCount = origins.length / 2
    return g
  }, [nu, nv])
  const walls = useMemo(() => {
    if (nu === undefined || nv === undefined) return undefined
    const w = wallGeometry({ nu, nv })
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(w.positions, 3))
    g.setAttribute('normal', new BufferAttribute(w.normals, 3))
    g.setIndex(new BufferAttribute(w.index, 1))
    return g
  }, [nu, nv])
  useEffect(
    () => () => {
      patch?.dispose()
      walls?.dispose()
    },
    [patch, walls],
  )

  // once per rendered frame: the owed tiles to the GPU (the whole texture after a new map)
  useFrame(() => {
    const d = source.get()
    if (d === undefined || texture === undefined || upload === undefined) return
    if (d.heights !== texture.image.data) return
    const owed = takePending(d)
    if (owed.whole) {
      uploadWhole(texture)
      return
    }
    for (const r of owed.rects)
      gl.copyTextureToTexture(
        upload,
        texture,
        new Box2(new Vector2(r.x, r.y), new Vector2(r.x + r.width, r.y + r.height)),
        new Vector2(r.x, r.y),
      )
  })

  const pose = header?.pose
  const [ox, oy, oz] = stock.offset
  const matrix = useMemo(
    () =>
      pose === undefined ? undefined : new Matrix4().fromArray(simStockMatrix(pose, [ox, oy, oz])),
    [pose, ox, oy, oz],
  )
  useEffect(() => invalidate(), [matrix, invalidate])
  if (patch === undefined || walls === undefined || matrix === undefined) return null
  return (
    <group matrix={matrix} matrixAutoUpdate={false}>
      <mesh
        geometry={patch}
        material={materials.top}
        raycast={noRaycast}
        frustumCulled={false}
        renderOrder={1}
      />
      <mesh
        geometry={patch}
        material={materials.bottom}
        raycast={noRaycast}
        frustumCulled={false}
        renderOrder={1}
      />
      <mesh
        geometry={walls}
        material={materials.wall}
        raycast={noRaycast}
        frustumCulled={false}
        renderOrder={1}
      />
    </group>
  )
}

/** The findings' markers: a small ring each, the chosen one larger, over everything. */
export function SimFindingMarkers({
  findings,
  palette,
}: {
  findings: SimFindingsView
  palette: Palette
}): React.JSX.Element {
  const invalidate = useThree((s) => s.invalidate)
  const colour = useMemo(() => {
    const c = palette.danger
    return new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace)
  }, [palette])
  useEffect(() => invalidate(), [findings, invalidate])
  return (
    <group>
      {findings.points.map((p, i) => {
        const chosen = findings.chosen === i
        return (
          <mesh key={i} position={[p[0], p[1], p[2]]} raycast={noRaycast} renderOrder={5}>
            <ringGeometry args={chosen ? [2.4, 3.2, 32] : [1.4, 2, 24]} />
            <meshBasicMaterial
              color={colour}
              transparent
              opacity={chosen ? 1 : 0.85}
              depthTest={false}
              depthWrite={false}
            />
          </mesh>
        )
      })}
    </group>
  )
}
