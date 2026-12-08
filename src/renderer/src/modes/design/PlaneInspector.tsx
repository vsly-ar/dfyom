// The plane inspector (stock model SM-10e): a selected user plane's name, its base face, the hinge
// edge it turns about (named by the side of the part it lies on) and its angle, each one
// `design.plane.set` (one undo step); the buttons that put a facing, a pocket or a drilling on it;
// Remove (disabled with the reason while operations stand on it). Help under (i).
// Doc: docs/architecture/stock-model.md#sm-10e-implemented, docs/conventions/ui.md#panels-and-inspectors
import { useState } from 'react'
import type { UserPlaneDTO } from '../../../../core/design/part.dto'
import { DIRECTIONS } from '../../../../core/geometry/face'
import { PLANE_HINGES } from '../../../../core/geometry/plane'
import type { Quantity } from '../../../../core/quantity/quantity'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { designMessages } from '../../messages/design'
import { infoMessages } from '../../messages/info'
import { useCancelGesture } from '../../shell/hooks'
import { useUi } from '../../shell/ShellContext'
import {
  Button,
  ErrorMessage,
  Field,
  Icon,
  LabelInfo,
  PanelHeader,
  QuantityInput,
  Select,
  Tooltip,
  type FieldMessage,
} from '../../ui'
import { addItemLabel, addItemsFor, planeRefusal, runAddItem } from './add-items'
import styles from './Design.module.css'
import { faceOf } from './face-selection'
import { defaultUnit, quantityOf, type DesignPart } from './model'
import { NameField } from './NameField'
import { placeErrors, refusalText, type FieldError } from './OperationFields'
import { planeReadout, hingeLabel } from './plane-view'
import { planeUsers } from './PlanesGroup'
import type { AddOperation } from './useAddOperation'
import { useCommand, useDesignSelection } from './useDesign'

const m = designMessages
const p = m.planes

export function PlaneInspector({
  part,
  plane,
  adder,
}: {
  part: DesignPart
  plane: UserPlaneDTO
  adder: AddOperation
}): React.JSX.Element {
  const call = useCommand()
  const [, select] = useDesignSelection()
  const cancelGesture = useCancelGesture()
  const setRemovedToast = useUi((st) => st.setRemovedToast)
  const [summary, setSummary] = useState<AppErrorData | undefined>(undefined)
  const [errors, setErrors] = useState<FieldError[]>([])
  const users = planeUsers(part, plane.id)
  const face = faceOf(part, plane.id)

  const update = async (args: Record<string, unknown>, path: string, gesture?: string) => {
    const r = await call(
      'design.plane.set',
      { partId: part.dto.id, planeId: plane.id, ...args },
      gesture === undefined ? undefined : { gesture },
    )
    if (r.ok) {
      setErrors([])
      setSummary(undefined)
      return
    }
    const placed = placeErrors(r.error, path)
    setErrors(placed.errors)
    setSummary(placed.summary)
  }
  const remove = async () => {
    const r = await call('design.plane.set', {
      partId: part.dto.id,
      planeId: plane.id,
      remove: true,
    })
    if (!r.ok) return
    select(null)
    setRemovedToast(p.removed(plane.name))
  }
  const messagesAt = (path: string): FieldMessage[] =>
    errors
      .filter((x) => x.path === path || x.path.startsWith(`${path}.`))
      .map((x, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: x.text }))

  return (
    <div className={styles['inspector']} data-plane-inspector={plane.id}>
      <PanelHeader title={plane.name} />
      <div className={styles['fields']}>
        {summary ? (
          <ErrorMessage
            error={summary}
            title={m.inspector.commandFailed}
            message={refusalText(summary, part.dto)}
          />
        ) : null}
        <LabelInfo
          className={styles['muted']}
          label={infoMessages.about(p.add)}
          info={p.tips.plane}
        >
          <span data-plane-readout>{planeReadout(plane)}</span>
        </LabelInfo>
        <NameField
          label={m.inspector.name}
          name={plane.name}
          onCommit={(name) => void update({ name }, 'name')}
        />
        <div data-plane-field="face">
          <Field label={p.face} messages={messagesAt('face')} info={p.tips.face}>
            <Select
              options={DIRECTIONS.map((d) => ({ value: d, label: m.inspector.directions[d] }))}
              value={plane.face}
              onValueChange={(v) => {
                if (v !== plane.face) void update({ face: v }, 'face')
              }}
            />
          </Field>
        </div>
        <div data-plane-field="hinge">
          <Field label={p.hinge} messages={messagesAt('hinge')} info={p.tips.hinge}>
            <Select
              options={PLANE_HINGES.map((h) => ({ value: h, label: hingeLabel(plane.face, h) }))}
              value={plane.hinge}
              onValueChange={(v) => {
                if (v !== plane.hinge) void update({ hinge: v }, 'hinge')
              }}
            />
          </Field>
        </div>
        <div data-plane-field="angle">
          <QuantityInput
            label={p.angle}
            kind="angle"
            defaultUnit={defaultUnit('angle', part.units)}
            value={quantityOf(plane.angle)}
            stepKind="rotation"
            stepKey="plane.angle"
            info={p.tips.angle}
            onCommit={(v: Quantity, gesture?: string) =>
              void update({ angle: v.source }, 'angle', gesture)
            }
            onCancelGesture={cancelGesture}
            messages={messagesAt('angle')}
          />
        </div>
        {/* what a plane takes: a facing on the whole plane, a pocket, a drilling */}
        <div className={styles['addRow']}>
          {face === undefined
            ? null
            : addItemsFor('face')
                .filter((i) => i.id !== 'plane' && planeRefusal(i.id, face) === undefined)
                .map((item) => (
                  <Button
                    key={item.id}
                    size="sm"
                    icon={<Icon name={item.icon} />}
                    onClick={() => void runAddItem(adder, item.id)}
                  >
                    {addItemLabel(item.id, 'face')}
                  </Button>
                ))}
        </div>
        <div className={styles['addRow']}>
          {users === 0 ? (
            <Button size="sm" icon={<Icon name="delete" />} onClick={() => void remove()}>
              {p.remove}
            </Button>
          ) : (
            <Tooltip content={p.used(users)}>
              <span>
                <Button size="sm" icon={<Icon name="delete" />} disabled>
                  {p.remove}
                </Button>
              </span>
            </Tooltip>
          )}
        </div>
      </div>
    </div>
  )
}
