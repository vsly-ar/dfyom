// A window whose WebGL has no GPU (SwiftShader, llvmpipe: Linux CI, a VM, a blocklisted driver)
// shades every pixel on the CPU: there the 3D view draws without multisampling and at one device
// pixel per CSS pixel, and the simulated stock in its plain look (hardening DF446). A GPU keeps
// everything. Doc: docs/modes/run-simulation.md#implementation-sm4
import { isSoftwareRenderer } from './sim-surface'

/** The renderer's name (`UNMASKED_RENDERER_WEBGL`) of a context, or undefined. */
export function rendererName(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
): string | undefined {
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  return info === null ? undefined : String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))
}

/** The Canvas settings for a GPU and for a software renderer. */
export function canvasSettings(software: boolean): {
  readonly antialias: boolean
  readonly dpr: readonly [number, number]
} {
  // multisampling roughly doubled a frame on SwiftShader (≈ 380 → 200 ms, CI run 48507955134)
  return software ? { antialias: false, dpr: [1, 1] } : { antialias: true, dpr: [1, 2] }
}

let probed: boolean | undefined

/**
 * Whether this window's WebGL is a software renderer, asked once of a throwaway context (the
 * 3D view's own context is made with the answer). False without WebGL 2 (tests, jsdom).
 */
export function softwareWebGl(
  create: () => WebGL2RenderingContext | null = () =>
    typeof WebGL2RenderingContext === 'undefined'
      ? null
      : document.createElement('canvas').getContext('webgl2'),
): boolean {
  if (probed !== undefined) return probed
  const gl = create()
  probed = gl !== null && isSoftwareRenderer(rendererName(gl))
  gl?.getExtension('WEBGL_lose_context')?.loseContext()
  return probed
}

/** Tests: forget the answer. */
export function resetSoftwareWebGl(): void {
  probed = undefined
}
