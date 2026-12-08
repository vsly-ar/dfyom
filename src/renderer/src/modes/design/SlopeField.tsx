// DF280: a pocket's or facing's Floor, Flat | Sloped, in its Depth group: Sloped shows the Plane
// (the part's planes on the operation's face) and New plane (the front edge, 15°, made by
// `design.plane.set`); each choice is one update (`slope`), help under (i).
// Doc: docs/modes/sloped-floor.md#drawing-simulation-and-design
import { STOCK_FACE } from '../../../../core/geometry/face'
import { designMessages } from '../../messages/design'
import { Button, Field, SegmentedControl, Select, type FieldMessage } from '../../ui'
import type { OperationFieldsContext } from './OperationFields'
import { surfaceDirection } from './model'
import { planeReadout } from './plane-view'
import { useCommand } from './useDesign'

const p = designMessages.planes

export function SlopeField({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const call = useCommand()
  const op = ctx.op
  if (op.kind !== 'pocket' && op.kind !== 'facing') return null
  if (op.kind === 'pocket' && op.through === true) return null
  const slope = (op as { readonly slope?: string }).slope
  const on = op.on ?? STOCK_FACE['+z']
  const face = ctx.part.table === undefined ? '+z' : surfaceDirection(ctx.part.table, on)
  const planes = (ctx.part.dto.planes ?? []).filter((x) => x.face === face)
  const messages: FieldMessage[] = ctx.errors
    .filter((e) => e.path === 'slope')
    .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text }))
  const create = async () => {
    const r = await call('design.plane.set', { partId: ctx.part.dto.id, face, hinge: 'vMin' })
    if (r.ok) ctx.send({ slope: (r.value as { planeId: string }).planeId }, 'slope')
  }
  const choose = (kind: 'flat' | 'sloped') => {
    if (kind === 'flat') return ctx.send({ slope: null }, 'slope')
    const first = planes[0]
    if (first !== undefined) ctx.send({ slope: first.id }, 'slope')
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
          <div data-slope-plane="" style={{ display: 'flex', gap: 'var(--space-2, 6px)' }}>
            <Select
              options={planes.map((x) => ({
                value: x.id,
                label: `${x.name} · ${planeReadout(x)}`,
              }))}
              value={slope}
              disabled={ctx.readOnly}
              onValueChange={(id) => ctx.send({ slope: id }, 'slope')}
            />
            <Button size="sm" disabled={ctx.readOnly} onClick={() => void create()}>
              {p.newPlane}
            </Button>
          </div>
        </Field>
      )}
    </>
  )
}
