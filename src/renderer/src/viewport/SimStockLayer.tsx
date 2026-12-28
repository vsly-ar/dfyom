// The simulated stock in the run scene (hardening DF227 SM4): the column map's top, bottom and
// side walls as a lit surface, displaced in the vertex shader from one RG32F height texture
// (top, −bottom per cell) on a fixed 64 × 64-cell patch drawn once per tile (instanced), so a
// changed tile is a texture sub-upload (`copyTextureToTexture` from the window's map copy), never
// a new mesh. Owed tiles are uploaded once per rendered frame; nothing runs while no tile
// changed (frameloop "demand": a message invalidates). An empty column (through cut) is not
// drawn; the walls meet in it. Finding markers: small `--danger` rings at their positions, drawn
// over the stock. Drawn in the setup's WCS through the pose. Props only.
// SM4b, render parity with the user's cnc-code Render view (its looks.ts, material.ts and
// partMesh.ts, copied with the user's leave, TG #677, D103): the stock's Material look (raw and
// machined colour, roughness and metalness, the wood, plywood, MDF, plastic and metal patterns
// in the fragment shader from the stock-frame position, noise functions as cnc-code's), Sobel
// normals, reflections of a neutral room (`RoomEnvironment`), and, added here, a cavity term in
// the vertex shader (the material around a point of the up face shades it) so depth reads at a
// glance; since DF1595 its edges too (`creaseShade`), so a shallow engraving reads. SM7: the colour modes (`sim-colours.ts`): Deviation from the design (a second RG32F
// texture of the design's top and under per cell, or its sentinels, compared per vertex with the
// heights: neutral within the threshold, over-cut and material left ramps, the Material look
// outside the part) and Tool (an R8 texture of the map's plan-wide tool byte, uploaded with the
// heights; the tool colours in turn, the Material look on raw cells).
// STQ10: a tilted stock on its fixture is the truth's surface (`SimSurfaceData.mesh`, the part
// frame lifted onto the stock frame), drawn through the same pose in the raw colour of the
// Material look, lit and reflecting the same room; the colour modes read the column map only.
// Doc: docs/modes/run-simulation.md#implementation-sm4, #implementation-sm4b, #implementation-sm7,
// docs/architecture/stock-model.md#tilted-playback-and-run-live-stq10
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
  PMREMGenerator,
  RedFormat,
  RGFormat,
  SRGBColorSpace,
  UnsignedByteType,
  type Texture,
  Vector2,
  Vector4,
  type WebGLProgramParametersWithUniforms,
} from 'three'
import type { Palette, Rgb } from './colours'
import type { SimStockSource } from '../modes/run/sim-stock-store'
import { simLook, simLookKey, type SimMaterialRef } from './sim-looks'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import {
  isSoftwareRenderer,
  SIM_CREASE_FROM,
  SIM_CREASE_FULL,
  SIM_CREASE_SHADE,
  patchGeometry,
  patchStride,
  simStockMatrix,
  takePending,
  tileOrigins,
  wallGeometry,
  type SimSurfaceData,
} from './sim-surface'
import { rendererName } from './software-gl'
import type { SimTilesHeader } from '../../../core/run/sim/tiles'
import { DESIGN_EMPTY } from '../../../core/design/reference-compare-sim'
import {
  SIM_DEVIATION_FULL,
  SIM_DEVIATION_THRESHOLD,
  SIM_MODE_ID,
  toolColours,
  type SimColourMode,
} from './sim-colours'

/** What the run layer draws for the simulated stock (`RunScene.simStock`). */
export interface SimStockView {
  /** The window's map copy (changes in place; the layer subscribes). */
  readonly source: SimStockSource
  /** MPos → the scene's work coordinates: −WCO, plus the zero level in Z (as the tool marker). */
  readonly offset: readonly [number, number, number]
  /** DF227 SM4b: the stock's library Material (its look); absent: the neutral look. */
  readonly material?: SimMaterialRef | undefined
  /**
   * DF227 SM7: the colour mode and, for Deviation, the design texture on this grid
   * (`simDesignTexture`); Deviation without one draws the Material look. Absent: Material.
   */
  readonly colours?:
    { readonly mode: SimColourMode; readonly design?: Float32Array | undefined } | undefined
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
uniform sampler2D simDesign;
uniform sampler2D simTools;
uniform float simMode;
uniform vec4 simGrid;
uniform vec2 simSize;
#ifndef SIM_WALL
attribute vec2 simTile;
#endif
varying float vSimDev;
varying float vSimDevMask;
flat varying float vSimTool;
varying float vSimMachined;
varying float vSimEmpty;
varying vec3 vSimPos;
varying float vSimUp;
varying float vSimAo;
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
#if defined(SIM_BOTTOM)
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
float simZAt(ivec2 c, bool bottom) { return simZ(simTopBot(c), bottom); }
// SM7: the plan-wide tool that last cut a cell (0 = raw)
float simToolOf(ivec2 c) { return floor(texelFetch(simTools, simClamp(c), 0).r * 255.0 + 0.5); }
// raw, a neighbour's: the rim and wall of a cut read as cut, as the machined widening
float simToolNear(ivec2 c) {
  float t = simToolOf(c);
  if (t > 0.5) return t;
  return max(max(simToolOf(c - ivec2(1, 0)), simToolOf(c + ivec2(1, 0))),
    max(simToolOf(c - ivec2(0, 1)), simToolOf(c + ivec2(0, 1))));
}
#ifndef SIM_WALL
// SM4b: how much the material around shades a point of the up face (a pocket floor by its walls,
// a groove's bottom): the steepest rise to the four sides at two distances, 0 (open) .. 1
float simCavity(ivec2 c, float z) {
  float occ = 0.0;
  for (int k = 0; k < 2; k++) {
    int r = k == 0 ? 2 : 6;
    float d = float(r) * simGrid.z;
    occ += clamp((simZAt(c + ivec2(r, 0), false) - z) / d, 0.0, 1.0);
    occ += clamp((simZAt(c - ivec2(r, 0), false) - z) / d, 0.0, 1.0);
    occ += clamp((simZAt(c + ivec2(0, r), false) - z) / d, 0.0, 1.0);
    occ += clamp((simZAt(c - ivec2(0, r), false) - z) / d, 0.0, 1.0);
  }
  return occ / 8.0;
}
// DF1595: sim-surface.ts creaseShade
float simCrease(float z, float l, float r, float d, float u) {
  float bend = max(abs(l + r - 2.0 * z), abs(d + u - 2.0 * z));
  return mix(1.0, ${SIM_CREASE_SHADE.toFixed(3)},
    smoothstep(${SIM_CREASE_FROM.toFixed(3)}, ${SIM_CREASE_FULL.toFixed(3)}, bend));
}
#endif
`

const VERTEX_MAIN = /* glsl */ `
#ifdef SIM_WALL
  ivec2 simC = simClamp(ivec2(position.xy));
  vec2 simTB = simTopBot(simC);
  vec3 simPos = vec3(simX(simC.x), simY(simC.y), simZ(simTB, position.z < 0.5));
  vec3 objectNormal = normal;
  // DF1608: the stock's own sides stay raw: a cut that reaches one only lowers its edge there
  vSimMachined = 0.0;
  vSimEmpty = 0.0;
  vSimUp = 0.0;
  vSimAo = 1.0;
  // SM7: the outer walls are not compared, and no tool cut them (Material)
  vSimDev = 0.0;
  vSimDevMask = 1.0;
  vSimTool = 0.0;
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
  // SM4b, after cnc-code's partMesh: Sobel (the rows beside weigh in), so walls at an angle to
  // the grid shade evenly instead of in stripes (the bottom's normal points down, back side)
  float zL = simZ(tbL, simBottom), zR = simZ(tbR, simBottom);
  float zD = simZ(tbD, simBottom), zU = simZ(tbU, simBottom);
  float gx = 2.0 * (zR - zL)
    + simZAt(ivec2(simR.x, simU.y), simBottom) - simZAt(ivec2(simL.x, simU.y), simBottom)
    + simZAt(ivec2(simR.x, simD.y), simBottom) - simZAt(ivec2(simL.x, simD.y), simBottom);
  float gy = 2.0 * (zU - zD)
    + simZAt(ivec2(simR.x, simU.y), simBottom) - simZAt(ivec2(simR.x, simD.y), simBottom)
    + simZAt(ivec2(simL.x, simU.y), simBottom) - simZAt(ivec2(simL.x, simD.y), simBottom);
  float dzdx = simDx > 0.0 ? gx / (4.0 * simDx) : 0.0;
  float dzdy = simDy > 0.0 ? gy / (4.0 * simDy) : 0.0;
  vec3 objectNormal = normalize(vec3(-dzdx, -dzdy, 1.0));
  vec3 simPos = vec3(simX(simC.x), simY(simC.y), simZ(simTB, simBottom));
  // machined widened by a cell, so a pocket's rim and wall read as cut
  vSimMachined = max(simMachinedAt(simTB), max(max(simMachinedAt(tbL), simMachinedAt(tbR)),
    max(simMachinedAt(tbD), simMachinedAt(tbU))));
  vSimEmpty = simEmpty(simTB) ? 1.0 : 0.0;
  vSimUp = simBottom ? -objectNormal.z : objectNormal.z;
#ifdef SIM_BOTTOM
  vSimAo = 1.0;
#else
  // depth at a glance: shaded by the material around, and a little by depth below the up face
  float simDepth = simGrid.w - simPos.z;
  vSimAo = (1.0 - 0.55 * simCavity(simC, simPos.z)) * (1.0 - 0.18 * smoothstep(0.0, 12.0, simDepth));
  // a cut too shallow or narrow for that reads by its edges (the darker of the two, not both)
  vSimAo = min(vSimAo, simCrease(simPos.z, zL, zR, zD, zU));
#endif
#endif
#ifndef SIM_WALL
  // SM7: deviation from the design per vertex (simulated − designed: + material left); the
  // design texture holds sentinels where the compare leaves a cell out (outside, edge band)
  vSimDev = 0.0;
  vSimDevMask = 1.0;
  if (simMode > 0.5 && simMode < 1.5) {
    vec2 simD = texelFetch(simDesign, simC, 0).rg;
    float simRef = simBottom ? simD.g : simD.r;
    vSimDevMask = simRef < -1.5e6 ? 2.0 : simRef < -5.0e5 ? 1.0 : 0.0;
    if (vSimDevMask < 0.5 && !simEmpty(simTB))
      // DF1608, sim-colours.ts emptyDeviation: off the part, what stands higher than a tab
      vSimDev = simRef < ${(DESIGN_EMPTY / 2).toFixed(1)}
        ? (simTB.x - simTB.y <= ${DESIGN_EMPTY.toFixed(1)} - simRef + ${SIM_DEVIATION_THRESHOLD.toFixed(3)}
          ? 0.0 : simTB.x - simTB.y)
        : (simBottom ? -simTB.y : simTB.x) - simRef;
  }
  vSimTool = simMode > 1.5 ? simToolNear(simC) : 0.0;
#endif
  vSimPos = simPos;
`

const FRAGMENT_HEAD = /* glsl */ `
uniform vec3 simRaw;
uniform vec3 simMachined;
uniform vec3 simGrain;
uniform vec4 simSurface;
uniform float simPattern;
uniform float simThickness;
uniform float simMode;
uniform float simThreshold;
uniform vec3 simNeutral;
uniform vec3 simOver;
uniform vec3 simUnder;
uniform vec3 simToolColours[8];
varying float vSimDev;
varying float vSimDevMask;
flat varying float vSimTool;
varying float vSimMachined;
varying float vSimEmpty;
varying vec3 vSimPos;
varying float vSimUp;
varying float vSimAo;
float simRough;
float simMetal;

// value noise and fbm, from the user's cnc-code Render view (material.ts: pHash, pNoise, pFbm)
float pHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float pNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(pHash(i), pHash(i + vec3(1, 0, 0)), f.x),
        mix(pHash(i + vec3(0, 1, 0)), pHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(pHash(i + vec3(0, 0, 1)), pHash(i + vec3(1, 0, 1)), f.x),
        mix(pHash(i + vec3(0, 1, 1)), pHash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
// SM7, as sim-colours.ts deviationColour: neutral within the threshold, then part-way to full
vec3 simDevColour(float dev) {
  float a = abs(dev);
  if (a < simThreshold) return simNeutral;
  vec3 full = dev < 0.0 ? simOver : simUnder;
  float t = clamp((a - simThreshold) / max(1e-6, ${SIM_DEVIATION_FULL.toFixed(3)} - simThreshold), 0.0, 1.0);
  return mix(mix(simNeutral, full, 0.45), full, t);
}
float pFbm(vec3 p) {
  float amp = 0.5, sum = 0.0, norm = 0.0;
  for (int k = 0; k < 3; k++) {
    sum += amp * pNoise(p);
    norm += amp;
    p = p * 2.03 + vec3(1.7, 9.2, 3.1);
    amp *= 0.5;
  }
  return sum / norm;
}
`

// SIM_PATTERN_ID (sim-looks.ts): 0 none, 1 wood, 2 plywood, 3 fibre (MDF), 4 plastic, 5 metal.
// Positions in mm in the stock frame; wood grain runs along X, the board's usual long side.
const FRAGMENT_COLOUR = /* glsl */ `
#include <color_fragment>
  // a triangle whose corners are all empty columns is a through cut: nothing there
  if (vSimEmpty > 0.99) discard;
  float pM = step(0.5, vSimMachined);
  vec3 p = vSimPos;
  vec3 pRawC = simRaw;
  vec3 pCutC = simMachined;
  float pRawR = simSurface.x;
  float pCutR = simSurface.y;
  float pWall = 1.0 - smoothstep(0.35, 0.7, abs(vSimUp));
#ifndef SIM_PLAIN
  if (simPattern > 0.5 && simPattern < 2.5) {
    // wood, after cnc-code: growth rings round an axis along X below the board, warped by
    // noise, fibres along X; raw darker, blotchy and greyed by age (plywood: sanded, less so)
    float warp = pFbm(p * vec3(0.012, 0.08, 0.08));
    float wobble = pFbm(p * vec3(0.05, 0.4, 0.4) + 5.0);
    float ring = fract(length(p.yz - vec2(-40.0, -70.0)) * 0.3 + warp * 7.0 + wobble * 0.6);
    float late = smoothstep(0.5, 0.8, ring) * (1.0 - smoothstep(0.88, 1.0, ring));
    float fibre = pNoise(p * vec3(0.12, 5.0, 5.0));
    float t = clamp(late * 0.85 + fibre * 0.25, 0.0, 1.0);
    float age = simPattern < 1.5 ? 1.0 : 0.4;
    pCutC = mix(simMachined, simGrain, t * (simPattern < 1.5 ? 1.0 : 0.55));
    float weather = pFbm(p * 0.07 + 13.0);
    pRawC = mix(simRaw, simRaw * 0.7, t) * mix(1.0 - 0.28 * age, 1.0 + 0.08 * age, weather);
    pRawC = mix(pRawC, vec3(dot(pRawC, vec3(0.3333))), 0.3 * age * weather);
    pCutR += 0.1 * (fibre - 0.5);
    if (simPattern > 1.5) {
      // plywood: the veneer layers show on every wall, raw edge or cut, with dark glue lines;
      // a ply's grain turns 90° from the next, so every other layer shows end grain, darker
      float plies = max(3.0, floor(simThickness / 1.6 + 0.5));
      float ply = simThickness / plies;
      float layer = floor(p.z / ply);
      float f = fract(p.z / ply);
      float glue = 1.0 - smoothstep(0.0, 0.09, min(f, 1.0 - f));
      float endGrain = mod(layer, 2.0);
      vec3 edge = mix(simMachined, simGrain, 0.25 + 0.3 * endGrain + 0.15 * fibre);
      edge = mix(edge, simGrain * 0.55, glue);
      pRawC = mix(pRawC, edge, pWall);
      pCutC = mix(pCutC, edge, pWall);
    }
  } else if (simPattern > 2.5 && simPattern < 3.5) {
    // MDF: fine even fibre; a cut face is fuzzy and lighter than the pressed skin
    float n = pFbm(p * 1.4);
    pCutC = simMachined * (0.93 + 0.1 * n);
    pRawC = simRaw * (0.95 + 0.06 * pFbm(p * 0.2 + 7.0));
    pCutR += 0.05 * (n - 0.5);
  } else if (simPattern > 3.5 && simPattern < 4.5) {
    // plastic, after cnc-code
    float n = pFbm(p * 0.6);
    pCutC = simMachined * (0.95 + 0.07 * n);
    pRawC = simRaw * (0.92 + 0.1 * pFbm(p * 0.05 + 7.0));
    pCutR += 0.12 * (n - 0.5);
  } else if (simPattern > 4.5) {
    // metal, after cnc-code: machined, fine tool-mark swirl; raw, oxide or tarnish blotches
    float swirl = pFbm(p * 2.5);
    pCutC = simMachined * (0.9 + 0.14 * swirl);
    float blotch = pFbm(p * 0.12 + 3.0);
    pRawC = simRaw * mix(0.78, 1.08, blotch);
    pRawR += 0.25 * (blotch - 0.5);
    pCutR += 0.14 * (swirl - 0.5);
  }
#endif
  diffuseColor.rgb = mix(pRawC, pCutC, pM) * vSimAo;
  simRough = clamp(mix(pRawR, pCutR, pM), 0.04, 1.0);
#ifdef SIM_PLAIN
  // no room to reflect: metal would render black
  simMetal = 0.0;
#else
  simMetal = mix(simSurface.z, simSurface.w, pM);
#endif
  // SM7: Deviation and Tool colours over the look (matte, so the colours read under any light)
  if (simMode > 0.5) {
    vec3 pC = vec3(-1.0);
    if (simMode < 1.5) {
      if (vSimDevMask < 0.5) pC = simDevColour(vSimDev);
      else if (vSimDevMask > 1.5) pC = simNeutral;
    } else {
      int k = int(vSimTool + 0.5);
      if (k > 0) pC = simToolColours[(k - 1) % 8];
    }
    if (pC.r >= 0.0) {
      diffuseColor.rgb = pC * vSimAo;
      simRough = 0.7;
      simMetal = 0.0;
    }
  }
`

interface SimUniforms {
  simMap: { value: DataTexture | null }
  /** SM7: the design texture (Deviation), the tool texture (Tool) and the mode (`SIM_MODE_ID`). */
  simDesign: { value: DataTexture | null }
  simTools: { value: DataTexture | null }
  simMode: { value: number }
  simThreshold: { value: number }
  simNeutral: { value: Color }
  simOver: { value: Color }
  simUnder: { value: Color }
  simToolColours: { value: Color[] }
  simGrid: { value: [number, number, number, number] }
  simSize: { value: Vector2 }
  simRaw: { value: Color }
  simMachined: { value: Color }
  simGrain: { value: Color }
  /** Raw and machined roughness, raw and machined metalness. */
  simSurface: { value: Vector4 }
  simPattern: { value: number }
  simThickness: { value: number }
}

/**
 * A standard (lit) material whose vertices the height texture displaces. `plain` (a software
 * renderer, `env` null): no material pattern and no reflections, so a fragment costs a fraction
 * (hardening DF446).
 */
function simMaterial(
  variant: Variant,
  uniforms: SimUniforms,
  env: Texture | null,
  reflect: number,
  plain = false,
): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ roughness: 0.85, metalness: 0 })
  m.side = variant === 'bottom' ? BackSide : FrontSide
  // SM4b: reflections of a neutral room (metal renders black without), this material only
  m.envMap = env
  m.envMapIntensity = reflect
  // pushed back a little: the toolpath lines on a cut floor stay in front of it
  m.polygonOffset = true
  m.polygonOffsetFactor = 1
  m.polygonOffsetUnits = 2
  m.defines = {
    ...(variant === 'bottom' ? { SIM_BOTTOM: '' } : variant === 'wall' ? { SIM_WALL: '' } : {}),
    ...(plain ? { SIM_PLAIN: '' } : {}),
  }
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_HEAD}`)
      .replace('#include <beginnormal_vertex>', VERTEX_MAIN)
      .replace('#include <begin_vertex>', 'vec3 transformed = simPos;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_HEAD}`)
      .replace('#include <color_fragment>', FRAGMENT_COLOUR)
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor = simRough;',
      )
      .replace(
        '#include <metalnessmap_fragment>',
        '#include <metalnessmap_fragment>\nmetalnessFactor = simMetal;',
      )
  }
  m.customProgramCacheKey = () => `dfyom-sim-stock-df1595-${variant}${plain ? '-plain' : ''}`
  return m
}

const linear = (c: Rgb): Color => new Color(c[0], c[1], c[2])
/** SM7: a token colour (sRGB) as the shader's working colour, so it reads as its swatch. */
const fromToken = (c: Rgb): Color => new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace)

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
  const software = useMemo(() => isSoftwareRenderer(rendererName(gl.getContext())), [gl])
  const { source } = stock
  // React re-renders on a new grid only; tiles go straight to the GPU
  const [data, setData] = useState<SimSurfaceData | undefined>(() => source.get())
  // STQ10: a tilted stock's surface (a new mesh per message)
  const [posed, setPosed] = useState(() => source.get()?.mesh)
  useEffect(() => {
    const sync = () => {
      const d = source.get()
      setData((now) => (now?.heights === d?.heights ? now : d))
      setPosed(d?.mesh)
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
  // SM7: the tool byte per cell (Tool colours), drawn and uploaded as the heights are
  const toolBytes = data?.tool
  const tools = useMemo(() => {
    if (toolBytes === undefined || nu === undefined || nv === undefined) return undefined
    const make = () => {
      const t = new DataTexture(toolBytes, nu, nv, RedFormat, UnsignedByteType)
      t.magFilter = NearestFilter
      t.minFilter = NearestFilter
      t.generateMipmaps = false
      t.unpackAlignment = 1
      t.needsUpdate = true
      return t
    }
    return { texture: make(), upload: make() }
  }, [toolBytes, nu, nv])
  // SM7: the design (Deviation), on this grid
  const designData = stock.colours?.design
  const design = useMemo(() => {
    if (designData === undefined || nu === undefined || nv === undefined) return undefined
    if (designData.length !== 2 * nu * nv) return undefined
    const t = new DataTexture(designData, nu, nv, RGFormat, FloatType)
    t.magFilter = NearestFilter
    t.minFilter = NearestFilter
    t.generateMipmaps = false
    t.needsUpdate = true
    return t
  }, [designData, nu, nv])
  useEffect(
    () => () => {
      texture?.dispose()
      upload?.dispose()
      tools?.texture.dispose()
      tools?.upload.dispose()
      design?.dispose()
    },
    [texture, upload, tools, design],
  )

  // SM4b: the stock's Material look (`sim-looks.ts`) and a neutral room to reflect
  const lookKey = simLookKey(stock.material)
  const look = useMemo(() => simLook(lookKey, palette), [lookKey, palette])
  // DF446: a software renderer gets no reflections (the room's lookups cost most of a fragment)
  const env = useMemo(() => {
    if (software) return null
    const pmrem = new PMREMGenerator(gl)
    const room = new RoomEnvironment()
    const t = pmrem.fromScene(room, 0.04).texture
    room.dispose()
    pmrem.dispose()
    return t
  }, [gl, software])
  useEffect(() => () => env?.dispose(), [env])
  const uniforms = useMemo(() => {
    const u = (): SimUniforms => ({
      simMap: { value: null },
      simGrid: { value: [1, 1, 1, 1] },
      simSize: { value: new Vector2(1, 1) },
      simRaw: { value: linear(look.raw) },
      simMachined: { value: linear(look.cut) },
      simGrain: { value: linear(look.grain) },
      simSurface: {
        value: new Vector4(
          look.rawRoughness,
          look.cutRoughness,
          look.rawMetalness,
          look.cutMetalness,
        ),
      },
      simPattern: { value: look.pattern },
      simThickness: { value: 1 },
      simDesign: { value: null },
      simTools: { value: null },
      simMode: { value: 0 },
      simThreshold: { value: SIM_DEVIATION_THRESHOLD },
      simNeutral: { value: fromToken(palette.devNeutral) },
      simOver: { value: fromToken(palette.danger) },
      simUnder: { value: fromToken(palette.info) },
      simToolColours: { value: toolColours(palette).map(fromToken) },
    })
    return { top: u(), bottom: u(), wall: u() }
  }, [look, palette])
  const materials = useMemo(
    () => ({
      top: simMaterial('top', uniforms.top, env, look.reflect, software),
      bottom: simMaterial('bottom', uniforms.bottom, env, look.reflect, software),
      wall: simMaterial('wall', uniforms.wall, env, look.reflect, software),
    }),
    [uniforms, env, look.reflect, software],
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
      u.simThickness.value = stockBox.thickness
    }
    invalidate()
  }, [texture, uniforms, nu, nv, cell, stockBox, invalidate])
  // SM7: the colour mode and its textures (Deviation without a design: the Material look)
  const asked = stock.colours?.mode ?? 'material'
  const mode = asked === 'deviation' && design === undefined ? 'material' : asked
  useEffect(() => {
    for (const u of [uniforms.top, uniforms.bottom, uniforms.wall]) {
      u.simMode.value = SIM_MODE_ID[mode]
      u.simTools.value = tools?.texture ?? null
      // the samplers must stay bound to a texture: the design falls back to the heights
      u.simDesign.value = design ?? texture ?? null
    }
    invalidate()
  }, [mode, tools, design, texture, uniforms, invalidate])

  const patch = useMemo(() => {
    if (nu === undefined || nv === undefined) return undefined
    const p = patchGeometry(patchStride({ nu, nv }, software))
    const g = new InstancedBufferGeometry()
    g.setAttribute('position', new BufferAttribute(p.positions, 3))
    g.setIndex(new BufferAttribute(p.index, 1))
    const origins = tileOrigins({ nu, nv })
    g.setAttribute('simTile', new InstancedBufferAttribute(origins, 2))
    g.instanceCount = origins.length / 2
    return g
  }, [nu, nv, software])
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
      if (tools !== undefined) uploadWhole(tools.texture)
      return
    }
    for (const r of owed.rects) {
      const box = new Box2(new Vector2(r.x, r.y), new Vector2(r.x + r.width, r.y + r.height))
      const at = new Vector2(r.x, r.y)
      gl.copyTextureToTexture(upload, texture, box, at)
      if (tools !== undefined) gl.copyTextureToTexture(tools.upload, tools.texture, box, at)
    }
  })

  // STQ10: the tilted stock's surface, the part frame lifted onto the stock frame
  const thickness = header?.stock.thickness
  const posedGeometry = useMemo(() => {
    if (posed === undefined || thickness === undefined) return undefined
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(posed.positions, 3))
    g.setIndex(new BufferAttribute(posed.indices, 1))
    g.computeVertexNormals()
    g.translate(0, 0, thickness)
    return g
  }, [posed, thickness])
  useEffect(() => () => posedGeometry?.dispose(), [posedGeometry])
  const posedMaterial = useMemo(
    () =>
      new MeshStandardMaterial({
        color: linear(look.raw),
        roughness: look.rawRoughness,
        metalness: look.rawMetalness,
        envMap: env,
        envMapIntensity: look.reflect,
        side: FrontSide,
      }),
    [look, env],
  )
  useEffect(() => () => posedMaterial.dispose(), [posedMaterial])

  const pose = header?.pose
  const [ox, oy, oz] = stock.offset
  const matrix = useMemo(
    () =>
      pose === undefined ? undefined : new Matrix4().fromArray(simStockMatrix(pose, [ox, oy, oz])),
    [pose, ox, oy, oz],
  )
  useEffect(() => invalidate(), [matrix, invalidate])
  if (matrix !== undefined && header?.tilted === true)
    return posedGeometry === undefined ? null : (
      <group matrix={matrix} matrixAutoUpdate={false}>
        <mesh
          geometry={posedGeometry}
          material={posedMaterial}
          raycast={noRaycast}
          renderOrder={1}
        />
      </group>
    )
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
