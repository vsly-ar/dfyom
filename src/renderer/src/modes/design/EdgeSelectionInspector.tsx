// EB4 "N edges selected" (proposal-edge-finishes.md § Entry points, "Select edges first"): the
// inspector while Design's Edges selection filter is on. The selected edges by name (a Clones
// source's with its copies, "× 4"), then Chamfer (one `design.edgeBreak.add` of them all; only
// while they share a face, EBQ2: otherwise a "Several faces" chip whose (i) says why), Fillet
// (EB7: the same as a fillet; held back by a "Chamfer only" chip while an edge is a drilling's
// mouth or a groove's wall) and Add to ▸ (the edge breaks on their face, one
// `design.edgeBreak.update`). Either selects the edge break, which ends the filter.
// Doc: docs/conventions/ui.md#select-edges-eb4
import { useState } from 'react'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import { chamferMessages } from '../../messages/chamfer'
import { infoMessages } from '../../messages/info'
import { Button, Icon, Info, LabelInfo, Menu, PanelHeader, StatusChip } from '../../ui'
import styles from './Design.module.css'
import own from './EdgeBreakInspector.module.css'
import { addToArgs, addToBreaks, chamferArgs, formOf, roundable, sharedFace } from './edge-pick'
import type { DesignPart } from './model'
import { refusalText } from './OperationFields'
import { useCommand, useDesignSelection } from './useDesign'
import type { EdgeSelectionView } from './useEdgeSelect'

const e = chamferMessages.edgeBreak
const tips = chamferMessages.tips

export function EdgeSelectionInspector({
  part,
  view,
}: {
  part: DesignPart
  view: EdgeSelectionView
}): React.JSX.Element {
  const call = useCommand()
  const [, select] = useDesignSelection()
  const [refusal, setRefusal] = useState<string | undefined>(undefined)
  const edges = view.edges.map((s) => s.edge)
  const face = sharedFace(edges)
  const several = edges.length > 0 && face === undefined
  const breaks = addToBreaks(part, edges)
  const done = (r: Awaited<ReturnType<typeof call>>, id?: string) => {
    if (r.ok) select(id ?? (r.value as { featureId: string }).featureId)
    else setRefusal(refusalText(r.error, part.dto) ?? r.error.message)
  }
  // EB7: a fillet rounds pockets, profiles and the stock outline only
  const notRound = edges.length > 0 && !edges.every((c) => roundable(part, c))
  const add = async (form: 'chamfer' | 'fillet') => {
    setRefusal(undefined)
    done(await call('design.edgeBreak.add', { partId: part.dto.id, ...chamferArgs(edges, form) }))
  }
  const addTo = async (f: FeatureDTO) => {
    setRefusal(undefined)
    const args = { partId: part.dto.id, featureId: f.id, ...addToArgs(f, edges) }
    done(await call('design.edgeBreak.update', args), f.id)
  }
  const none = edges.length === 0
  return (
    <div className={styles['inspector']} data-testid="edge-selection">
      <PanelHeader title={none ? e.noneSelected : e.selected(view.loops)} />
      <div className={styles['fields']}>
        {none ? null : (
          <ul className={styles['multiNames']} aria-label={e.groups.edges}>
            {view.edges.map((s) => (
              <li key={s.edge.key}>
                <span className={styles['opName']}>
                  {s.loops > 1 ? e.withCopies(s.label, s.loops) : s.label}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className={own['pickRow']}>
          <Button
            size="sm"
            icon={<Icon name="chamfer" />}
            className={own['pick']}
            disabled={none || several}
            onClick={() => void add('chamfer')}
          >
            {e.chamfer}
          </Button>
          <Info label={infoMessages.about(e.chamfer)} align="end">
            {several ? tips.edgeChamferFaces : tips.edgeChamfer}
          </Info>
        </div>
        <div className={own['pickRow']}>
          <Button
            size="sm"
            icon={<Icon name="edge-fillet" />}
            className={own['pick']}
            disabled={none || several || notRound}
            onClick={() => void add('fillet')}
          >
            {e.fillet}
          </Button>
          <Info label={infoMessages.about(e.fillet)} align="end">
            {several ? tips.edgeChamferFaces : notRound ? tips.edgeFilletOnly : tips.edgeFillet}
          </Info>
        </div>
        <div className={own['pickRow']}>
          {breaks.length === 0 ? (
            <Button size="sm" icon={<Icon name="chevron-down" />} className={own['pick']} disabled>
              {e.addTo}
            </Button>
          ) : (
            <Menu
              label={e.addTo}
              items={breaks.map((f) => ({
                id: f.id,
                label: e.addToItem(f.name),
                icon: <Icon name={formOf(f) === 'fillet' ? 'edge-fillet' : 'chamfer'} />,
                onSelect: () => void addTo(f),
              }))}
            >
              <Button size="sm" icon={<Icon name="chevron-down" />} className={own['pick']}>
                {e.addTo}
              </Button>
            </Menu>
          )}
          <Info label={infoMessages.about(e.addTo)} align="end">
            {tips.edgeAddTo}
          </Info>
        </div>
        {several ? (
          <p className={styles['reasonLine']}>
            <StatusChip tone="warning">{e.severalFaces}</StatusChip>
            <Info label={infoMessages.about(e.severalFaces)} align="start">
              {tips.edgeChamferFaces}
            </Info>
          </p>
        ) : null}
        {notRound ? (
          <p className={styles['reasonLine']}>
            <StatusChip tone="warning">{e.chamferOnly}</StatusChip>
            <Info label={infoMessages.about(e.chamferOnly)} align="start">
              {tips.edgeFilletOnly}
            </Info>
          </p>
        ) : null}
        {refusal !== undefined ? (
          <p className={styles['note']} role="alert">
            {refusal}
          </p>
        ) : null}
        <LabelInfo
          className={styles['muted']}
          label={infoMessages.about(e.edgeFilter)}
          info={tips.selectedEdges}
        >
          {none ? e.selectExtend : e.selectClear}
        </LabelInfo>
      </div>
    </div>
  )
}
