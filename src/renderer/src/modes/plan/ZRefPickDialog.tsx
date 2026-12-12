// Hardening DF670: the semi-manual touch-off pick. When no surface qualifies for a tool run's Z
// reference (`plan.zRef` `none`, a surface cut away), the user picks one of the run's upward
// surfaces (`pickable`) and the touch-off spot on it, and confirms: one `plan.operation.update
// { zRef: { surface, at, manual: true } }` on the run's first operation. A spot over a cut shows
// "Over a cut" at once (the surface's flat patch comes with the run), the plan keeps a warning.
// Doc: docs/modes/z-reference.md#bridged-touch-off-df670, docs/conventions/ui.md#labels-not-sentences-df228
import { useState } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import { lengthSource } from '../../messages/dfm'
import { PLAN_ARTICLES } from '../../messages/plan-help'
import { areaText, planMessages, sentence } from '../../messages/plan'
import {
  Button,
  Dialog,
  DialogClose,
  Field,
  Icon,
  QuantityInput,
  Select,
  type FieldMessage,
} from '../../ui'
import { defaultUnit } from '../design/model'
import { feedQuantity } from './model'
import {
  usePlanCommand,
  type ZRefPickableView,
  type ZRefPolygonView,
  type ZRefRunView,
} from './plan-store'

const m = planMessages.toolChanges

/** Whether the WCS point lies on the patch (inside an outer ring, outside its holes). */
export function onPatch(patch: readonly ZRefPolygonView[], p: readonly [number, number]): boolean {
  const inRing = (ring: readonly (readonly [number, number])[]) => {
    let inside = false
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]!
      const [xj, yj] = ring[j]!
      if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi)
        inside = !inside
    }
    return inside
  }
  return patch.some((piece) => inRing(piece.outer) && !piece.holes.some((h) => inRing(h)))
}

/**
 * The pick dialog for `run` (its `pickable` surfaces); mounted while open, so each opening starts
 * on the run's current (or confirmed) surface and spot.
 */
export function ZRefPickDialog({
  open,
  onOpenChange,
  planId,
  run,
  units,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  planId: string
  run: ZRefRunView
  units: UnitSystem
}): React.JSX.Element | null {
  const surfaces = run.pickable ?? []
  if (!open || surfaces.length === 0) return null
  return (
    <PickDialog
      onOpenChange={onOpenChange}
      planId={planId}
      run={run}
      surfaces={surfaces}
      units={units}
    />
  )
}

function PickDialog({
  onOpenChange,
  planId,
  run,
  surfaces,
  units,
}: {
  onOpenChange: (open: boolean) => void
  planId: string
  run: ZRefRunView
  surfaces: readonly ZRefPickableView[]
  units: UnitSystem
}): React.JSX.Element {
  const call = usePlanCommand()
  // start on the run's current surface, else the up face, else the first
  const first =
    surfaces.find((s) => s.surface === run.zRef?.surface) ??
    surfaces.find((s) => s.top) ??
    surfaces[0]!
  const [surface, setSurface] = useState(first.surface)
  const [at, setAt] = useState<readonly [number, number]>(
    run.zRef?.surface === first.surface ? run.zRef.at : first.at,
  )
  const [refusal, setRefusal] = useState<string | undefined>(undefined)
  const picked = surfaces.find((s) => s.surface === surface) ?? first
  const over = !onPatch(picked.patch, at)
  const unit = defaultUnit('length', units)
  const value = (s: ZRefPickableView) =>
    m.zValue(s.label, lengthSource(s.level, units).replace(/^-/, '−'))
  const overMessage: FieldMessage[] = over
    ? [{ id: 'zRef.pick.over', severity: 'hard', title: m.zPickOver, text: m.zPickOverHint }]
    : []
  const refused: FieldMessage[] =
    refusal === undefined ? [] : [{ id: 'refused', severity: 'error', text: refusal }]
  const confirm = async () => {
    const r = await call('plan.operation.update', {
      planId,
      planOperationId: run.planOperationId,
      zRef: { surface, at: [`${at[0]} mm`, `${at[1]} mm`], manual: true },
    })
    if (r.ok) onOpenChange(false)
    else setRefusal(m.zRefused(sentence(r.error.message)))
  }
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={m.zPickTitle}
      description={m.zPickDescription}
      about={{ label: m.zPickAbout, more: PLAN_ARTICLES.zReference }}
      footer={
        <>
          <DialogClose>
            <Button variant="ghost">{m.zPickCancel}</Button>
          </DialogClose>
          <Button variant="primary" icon={<Icon name="check" />} onClick={() => void confirm()}>
            {m.zPickConfirm}
          </Button>
        </>
      }
    >
      <div data-zref-pick="">
        <Field label={m.zPickSurface} messages={refused}>
          <Select
            options={surfaces.map((s) => ({
              value: s.surface,
              label: value(s),
              description: m.zPickOption(areaText(s.area, units), s.eligible),
            }))}
            value={surface}
            onValueChange={(v) => {
              const s = surfaces.find((x) => x.surface === v)
              if (s === undefined) return
              setSurface(v)
              setAt(s.at)
            }}
          />
        </Field>
        <QuantityInput
          label={m.zSpotX}
          info={planMessages.inspector.tips.zSpotX}
          stepKind="xy"
          kind="length"
          defaultUnit={unit}
          value={feedQuantity('stepdown', at[0], units)}
          messages={overMessage}
          onCommit={(q) => setAt([q.canonical, at[1]])}
        />
        <QuantityInput
          label={m.zSpotY}
          info={planMessages.inspector.tips.zSpotY}
          stepKind="xy"
          kind="length"
          defaultUnit={unit}
          value={feedQuantity('stepdown', at[1], units)}
          onCommit={(q) => setAt([at[0], q.canonical])}
        />
      </div>
    </Dialog>
  )
}
