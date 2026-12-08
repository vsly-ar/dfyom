// PW14b: the drawing's relief of a decorative pass (core `toolpath/decor-relief.ts`): its toolpath
// stamped on a fine grid and shaded, as an image laid under the toolpath in the plan view, so the
// pattern's look shows before simulating. Computed once per toolpath and tool (about 50 ms for a
// 60 × 40 mm floor), drawn through a canvas as a PNG data URL; none where there is no canvas
// (jsdom).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw14b
import type { Tool } from '../../../../../../core/library/tool'
import { decorRelief, reliefPixels } from '../../../../../../core/toolpath/decor-relief'
import { toolpathTool } from '../../../../../../core/toolpath/inputs'
import type { Toolpath } from '../../../../../../core/toolpath/model'

/** The relief image and where it lies in the toolpath's frame (mm). */
export interface ReliefImage {
  readonly href: string
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
}

/** Per toolpath (immutable replies) the relief made with a tool (by its plan copy's id). */
const made = new WeakMap<Toolpath, { tool: string; image: ReliefImage | undefined }>()

/** The relief of `toolpath` cut by the plan's tool copy `toolId` (`tool`); cached per toolpath. */
export function useDecorRelief(
  toolpath: Toolpath | undefined,
  tool: Tool | undefined,
  toolId: string | undefined,
): ReliefImage | undefined {
  if (toolpath === undefined || tool === undefined || toolId === undefined) return undefined
  const hit = made.get(toolpath)
  if (hit?.tool === toolId) return hit.image
  const image = reliefImage(toolpath, tool, toolId)
  made.set(toolpath, { tool: toolId, image })
  return image
}

function reliefImage(toolpath: Toolpath, tool: Tool, toolId: string): ReliefImage | undefined {
  if (typeof document === 'undefined') return undefined
  const r = decorRelief(toolpath, toolpathTool(tool, toolId))
  if (r === undefined) return undefined
  const canvas = document.createElement('canvas')
  canvas.width = r.nu
  canvas.height = r.nv
  let ctx: CanvasRenderingContext2D | null
  try {
    ctx = canvas.getContext('2d')
  } catch {
    return undefined
  }
  if (ctx === null) return undefined
  const img = ctx.createImageData(r.nu, r.nv)
  img.data.set(reliefPixels(r))
  ctx.putImageData(img, 0, 0)
  return {
    href: canvas.toDataURL('image/png'),
    x0: r.x0,
    y0: r.y0,
    x1: r.x0 + r.nu * r.cell,
    y1: r.y0 + r.nv * r.cell,
  }
}
