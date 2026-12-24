// The icon of each tool type (B22, decision D33): a side view told apart by its amber tip, always
// shown next to the tool's name. Doc: docs/conventions/ui.md#icons
import type { ToolType } from '../../../core/library/tool.dto'
import type { IconName } from '../ui'

export const TOOL_TYPE_ICON = {
  flatEndMill: 'flat-end-mill',
  bullNoseEndMill: 'bull-nose-end-mill',
  ballEndMill: 'ball-end-mill',
  drill: 'drill',
  chamferMill: 'chamfer-mill',
  taperedBallEndMill: 'tapered-ball-end-mill',
  cornerRoundingMill: 'corner-rounding-mill',
  brush: 'brush-tool',
} as const satisfies Record<ToolType, IconName>
