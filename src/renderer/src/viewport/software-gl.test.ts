// A software renderer's 3D view: no multisampling, one device pixel per CSS pixel (DF446).
// Doc: docs/modes/run-simulation.md#implementation-sm4
import { afterEach, describe, expect, it, vi } from 'vitest'
import { canvasSettings, resetSoftwareWebGl, softwareWebGl } from './software-gl'

const context = (renderer: string) => {
  const lose = vi.fn()
  const gl = {
    getExtension: (name: string) =>
      name === 'WEBGL_debug_renderer_info'
        ? { UNMASKED_RENDERER_WEBGL: 0x9246 }
        : name === 'WEBGL_lose_context'
          ? { loseContext: lose }
          : null,
    getParameter: (p: number) => (p === 0x9246 ? renderer : null),
  } as unknown as WebGL2RenderingContext
  return { gl, lose }
}

describe('software WebGL', () => {
  afterEach(() => resetSoftwareWebGl())

  it('asks a throwaway context once and lets it go', () => {
    const { gl, lose } = context('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))')
    const create = vi.fn(() => gl)
    expect(softwareWebGl(create)).toBe(true)
    expect(softwareWebGl(create)).toBe(true)
    expect(create).toHaveBeenCalledTimes(1)
    expect(lose).toHaveBeenCalledTimes(1)
  })

  it('a GPU, or no WebGL 2 at all, is not software', () => {
    expect(
      softwareWebGl(() => context('ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro)').gl),
    ).toBe(false)
    resetSoftwareWebGl()
    expect(softwareWebGl(() => null)).toBe(false)
  })

  it('draws without multisampling and at 1 × on a software renderer only', () => {
    expect(canvasSettings(true)).toEqual({ antialias: false, dpr: [1, 1] })
    expect(canvasSettings(false)).toEqual({ antialias: true, dpr: [1, 2] })
  })
})
