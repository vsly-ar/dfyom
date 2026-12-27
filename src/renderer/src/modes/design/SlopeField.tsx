// DF280: a pocket's or facing's Floor, Flat | Sloped, in its Depth group: Sloped shows the Plane
// (the part's planes on the operation's face), New plane (DF890: falling toward the stock edge
// nearest the region, else the front hinge; made by `design.plane.set`) and Edit plane (selects
// it: the plane inspector); each choice is one update (`slope`), help under (i). DF572: a new plane's angle fits the operation (`fittingSlopeAngle`),
// and a refused slope keeps the plane chosen on screen so its angle or hinge can be fixed.
// Doc: docs/modes/sloped-floor.md#drawing-simulation-and-design
import { useState } from 'react'
import {
  fittingSlopeAngle,
  nearestEdge,
  NEW_SLOPE_ANGLE,
  runOutDistance,
} from '../../../../core/design/slope-depth'
import { STOCK_FACE } from '../../../../core/geometry/face'
import { oppositeEdge } from '../../../../core/geometry/plane'
import type { SlopeFlip } from '../../../../core/geometry/slope'
import { slopeHinge } from '../../../../core/design/plane'
import { designMessages } from '../../messages/design'
import { lengthSource } from '../../messages/dfm'
import { Button, Field, SegmentedControl, Select, type FieldMessage } from '../../ui'
import { faceSelectionId } from './face-selection'
import styles from './Design.module.css'
import type { OperationFieldsContext } from './OperationFields'
import { surfaceDirection } from './model'
import { planeReadout } from './plane-view'
import { useCommand, useDesignSelection } from './useDesign'

type SlopeTurn = { readonly slopeFlip?: SlopeFlip }

const p = designMessages.planes

export function SlopeField({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const call = useCommand()
  const [, select] = useDesignSelection()
  // DF572: the plane the user chose while the operation is still flat (its slope was refused)
  const [chosen, setChosen] = useState<{ readonly opId: string; readonly planeId: string }>()
  const op = ctx.op
  if (op.kind !== 'pocket' && op.kind !== 'facing') return null
  if (op.kind === 'pocket' && op.through === true) return null
  const stored = (op as { readonly slope?: string }).slope
  const on = op.on ?? STOCK_FACE['+z']
  const face = ctx.part.table === undefined ? '+z' : surfaceDirection(ctx.part.table, on)
  const planes = (ctx.part.dto.planes ?? []).filter((x) => x.face === face)
  const pending =
    stored === undefined && chosen?.opId === op.id && planes.some((x) => x.id === chosen.planeId)
      ? chosen.planeId
      : undefined
  const slope = stored ?? pending
  const slopeOn = (planeId: string) => {
    setChosen({ opId: op.id, planeId })
    ctx.send({ slope: planeId }, 'slope')
  }
  const messages: FieldMessage[] = ctx.errors
    .filter((e) => e.path === 'slope')
    .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text }))
  const create = async () => {
    const loaded = ctx.part.loaded
    const core = loaded?.part.operations.find((o) => o.id === op.id)
    const known =
      loaded !== undefined &&
      ctx.part.table !== undefined &&
      (core?.kind === 'pocket' || core?.kind === 'facing')
    // DF890: falls toward the stock edge nearest the region; as near one as another: the default
    const toward = known ? nearestEdge(core, ctx.part.table!, loaded.stock) : undefined
    const hinge = toward === undefined ? 'vMin' : oppositeEdge(toward)
    // DF572: steep enough to see, shallow enough that the floor stays in the stock
    const angle = known
      ? fittingSlopeAngle(core, ctx.part.table!, loaded.stock, hinge)
      : NEW_SLOPE_ANGLE
    const r = await call('design.plane.set', {
      partId: ctx.part.dto.id,
      face,
      ...(toward === undefined ? { hinge } : { toward }),
      angle: `${angle}°`,
    })
    if (r.ok) slopeOn((r.value as { planeId: string }).planeId)
  }
  const choose = (kind: 'flat' | 'sloped') => {
    if (kind === 'flat') {
      setChosen(undefined)
      if (stored !== undefined) ctx.send({ slope: null }, 'slope')
      return
    }
    const first = pending ?? planes[0]?.id
    if (first !== undefined) slopeOn(first)
    else void create()
  }
  return (
    <>
      <Field
        label={p.floor}
        kind="toggle"
        info={p.tips.floor}
        messages={messages}
        readOnly={ctx.readOnly}
      >
        <SegmentedControl<'flat' | 'sloped'>
          label={p.floor}
          options={[
            { value: 'flat', label: p.flat },
            { value: 'sloped', label: p.sloped },
          ]}
          value={slope === undefined ? 'flat' : 'sloped'}
          disabled={ctx.readOnly}
          onValueChange={choose}
        />
      </Field>
      {slope === undefined ? null : (
        <Field label={p.slopePlane} info={p.tips.slopePlane} readOnly={ctx.readOnly}>
          <div data-slope-plane="" className={styles['slopePlane']}>
            <Select
              options={planes.map((x) => ({
                value: x.id,
                label: `${x.name} · ${planeReadout(
                  // DF1194: a mirrored instance's floor falls from the opposite edge
                  x.id === stored ? { ...x, hinge: slopeHinge(op as SlopeTurn, x) } : x,
                )}`,
              }))}
              value={slope}
              aria-label={p.slopePlane}
              disabled={ctx.readOnly}
              onValueChange={slopeOn}
            />
            <Button size="sm" disabled={ctx.readOnly} onClick={() => void create()}>
              {p.newPlane}
            </Button>
            <Button
              size="sm"
              disabled={ctx.readOnly}
              onClick={() => select(faceSelectionId(slope))}
            >
              {p.editPlane}
            </Button>
          </div>
        </Field>
      )}
    </>
  )
}

/** DF1196: with a negative depth, how far from its shallow end the slope meets the surface. */
export function RunOutReadout({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const op = ctx.part.loaded?.part.operations.find((o) => o.id === ctx.op.id)
  if (op === undefined || ctx.part.table === undefined) return null
  const distance = runOutDistance(op, ctx.part.table)
  if (distance === undefined) return null
  return (
    <p className={styles['muted']} data-run-out>
      {p.runsOut(lengthSource(Math.round(distance * 100) / 100, ctx.units))}
    </p>
  )
}
