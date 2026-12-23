// The inspector of a selected face (dogfood DF22): "Face: Stock top", where it faces, its face-frame
// axes in part-frame terms, and one button per Add item (operations and features, add-items.ts,
// DF98) that adds it on this face, as Add does while the face is selected; EB3 Chamfer all edges
// (one edge break with every edge on the face now, EBQ5 a; on a stock face its outline too, EB3b).
// Doc: docs/conventions/ui.md#selection-and-picking, docs/conventions/ui.md#add-lists-df98
import { STOCK_FACE } from '../../../../core/geometry/face'
import { designMessages } from '../../messages/design'
import { designTip } from '../../messages/design-help'
import { Button, Icon, Info, LabelInfo, PanelHeader } from '../../ui'
import { chamferMessages } from '../../messages/chamfer'
import { infoMessages } from '../../messages/info'
import { faceTargets } from './edge-pick'
import own from './EdgeBreakInspector.module.css'
import { useCommand, useDesignEvaluation, useDesignSelection } from './useDesign'
import { useInspectorEdges } from './useDesignStep'
import { addItemLabel, addItemsFor, planeRefusal, runAddItem } from './add-items'
import styles from './Design.module.css'
import { faceAxesText, isPlaneFace, type SelectedFace } from './face-selection'
import { PlaneInspector } from './PlaneInspector'
import { surfaceLabel, type DesignPart } from './model'
import { useAddOperation } from './useAddOperation'

const f = designMessages.face
const e = chamferMessages.edgeBreak

export function FaceInspector({
  part,
  face,
}: {
  part: DesignPart
  face: SelectedFace
}): React.JSX.Element {
  const adder = useAddOperation(part)
  const call = useCommand()
  const read = useInspectorEdges(part, useDesignEvaluation(part))
  const [, select] = useDesignSelection()
  // SM-10e: a selected plane has its own inspector
  const plane = isPlaneFace(face) ? part.dto.planes?.find((p) => p.id === face.id) : undefined
  if (plane !== undefined) return <PlaneInspector part={part} plane={plane} adder={adder} />
  const axes = faceAxesText(face.direction)
  // DF1272: the edges the part has at the end of the design; the buttons wait until they are read
  const edges = read?.edges
  const waiting = read === undefined || read.outdated
  const all = faceTargets(part, face.id, edges)
  // EB7: Fillet all edges: the edges a fillet rounds (no drilling mouths)
  const rounds = faceTargets(part, face.id, edges, 'fillet')
  const breakAll = async (form: 'chamfer' | 'fillet') => {
    const r = await call('design.edgeBreak.add', {
      partId: part.dto.id,
      on: face.id,
      ...(form === 'fillet' ? { form } : {}),
      targets: form === 'fillet' ? rounds : all,
    })
    if (r.ok) select((r.value as { featureId: string }).featureId)
  }
  return (
    <div className={styles['inspector']}>
      <PanelHeader title={f.title(face.label)} />
      <div className={styles['fields']}>
        {/* RL10: where operations start is the direction line's (i) */}
        <LabelInfo className={styles['muted']} label={f.aboutFace} info={designTip('face', f.hint)}>
          {f.direction(face.direction)} · {f.axes(axes.u, axes.v)}
        </LabelInfo>
        <div className={styles['addRow']}>
          {/* SM-10e: on a floor on a plane, what a plane takes */}
          {addItemsFor('face')
            .filter((item) => planeRefusal(item.id, face) === undefined)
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
        {/* EB3 (EBQ5 a): one edge break with every edge on this face now; EB7 a fillet's */}
        {all.length > 0 ? (
          <div className={own['pickRow']}>
            <Button
              size="sm"
              icon={<Icon name="chamfer" />}
              className={own['pick']}
              disabled={waiting}
              onClick={() => void breakAll('chamfer')}
            >
              {e.chamferAll}
            </Button>
            <Info label={infoMessages.about(e.chamferAll)} align="end">
              {chamferMessages.tips.chamferAll}
            </Info>
          </div>
        ) : null}
        {rounds.length > 0 ? (
          <div className={own['pickRow']}>
            <Button
              size="sm"
              icon={<Icon name="edge-fillet" />}
              className={own['pick']}
              disabled={waiting}
              onClick={() => void breakAll('fillet')}
            >
              {e.filletAll}
            </Button>
            <Info label={infoMessages.about(e.filletAll)} align="end">
              {chamferMessages.tips.filletAll}
            </Info>
          </div>
        ) : null}
        {face.stockFace ? null : (
          <p className={styles['muted']}>
            {f.stockFaceNote(surfaceLabel(part.dto, STOCK_FACE[face.direction]))}
          </p>
        )}
      </div>
    </div>
  )
}
