// Feature inspectors (v0.4 task U1): the read-only owned-operation inspector (breadcrumb, "Edited
// through Hole 1" with its lock reason, the usual OperationFields read-only, name and tool still
// editable as A4 allows, findings with "Fix in Hole 1") and a minimal feature inspector for a kind
// without its own (holes: HoleInspector, U2; Clones: ClonesInspector, U3): name, its operations or
// source, and its findings with fixes that a single feature field can take. "Edited through" and
// "Fix in" select the feature and ask it to focus the mapped field (ui store `featureFocus`).
// Doc: docs/conventions/ui.md#owned-operations-and-clone-instances, #feature-rows-and-add;
// docs/modes/design-v0.4.md#implementation-f3
import { useEffect, useId, useRef, useState } from 'react'
import { featureKind } from '../../../../core/design/feature'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import type { OperationDTO } from '../../../../core/design/part.dto'
import { SPLIT_CODE } from '../../../../core/design/split/pieces'
import type { DfmWarning } from '../../../../core/geometry/model'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { designMessages } from '../../messages/design'
import { designTip } from '../../messages/design-help'
import { infoMessages } from '../../messages/info'
import { dfmMessages } from '../../messages/dfm'
import { lineMessages } from '../../messages/line'
import { useCancelGesture } from '../../shell/hooks'
import { useShell, useUi } from '../../shell/ShellContext'
import {
  ErrorMessage,
  Icon,
  InspectorGroup,
  LabelInfo,
  PanelHeader,
  ReadOnlyReason,
  WarningList,
} from '../../ui'
import { ShowInPlan } from '../design-plan-link'
import { warningLabels, warningView } from './design-warnings'
import styles from './Design.module.css'
import {
  featureFieldOf,
  featureOfWarning,
  firstGeometricPath,
  FIXABLE_FIELDS,
  ownedBlock,
  roleLabel,
  warningFeatureField,
} from './feature-view'
import { NameField } from './NameField'
import { OperationFields, warningPath, type OperationFieldsContext } from './OperationFields'
import { partOperationIconProps } from './operation-icon'
import { ToolField } from './ToolField'
import { canAddLineTabs } from './line-tabs'
import type { DesignPart } from './model'
import { useCommand, useDesignSelection, type DesignWarnings } from './useDesign'
import { DesignNote } from '../../notes/Note'
import { CutField } from './CutField'
import { borderProfileArgs, matchedOutline } from './useAddOperation'
import { COMPARE_THRESHOLD_MM } from './reference-compare-state'
import { useOpenShape } from './useOpenShape'

const m = designMessages
const f = m.features

export type FixIn = (w: DfmWarning) => { label: string; onApply: () => void } | undefined

/** Selects a feature and asks its inspector to focus `field` (dotted, `center.0`). */
function useOpenFeature(): (featureId: string, field: string | undefined) => void {
  const { ui } = useShell()
  const [, select] = useDesignSelection()
  return (featureId, field) => {
    ui.getState().setFeatureFocus(field === undefined ? null : { featureId, field })
    select(featureId)
  }
}

/**
 * The fix of a finding with a suggestion on a feature or one of its owned operations: "Fix in
 * Hole 1" selects the feature and focuses the mapped field, where the fix is (ui.md § Owned
 * operations and clone instances); undefined for plain operations and findings without one.
 * UXD-05: `outlineMismatch`'s fix **Match the part** puts the outline on the part's border.
 * PFQ5 (stock and part PF5): `notCutFree`'s fix **Add outline** adds the outside profile on the
 * part's border (tabs by default) and selects it. DF1198: a loose piece inside a closed through
 * Line gets **Add tabs**. An old split of a framed part gets **Remake pieces at the same cuts**. DF1405: an item of a shape that is gone gets **Edit shape**.
 */
export function useFixIn(part: DesignPart | undefined): FixIn {
  const open = useOpenFeature()
  const call = useCommand()
  const openShape = useOpenShape()
  const showInspector = useUi((st) => st.showInspector)
  const setCompare = useUi((st) => st.setReferenceCompare)
  const [, select] = useDesignSelection()
  return (w) => {
    // DF1405: the order of a shape's items is changed in the Shape Editor
    const shapeId = w.params['shapeId']
    if (part !== undefined && w.code === 'dfm.shapeItemGone' && typeof shapeId === 'string')
      return {
        label: m.inspector.picker.editShape,
        onApply: () => openShape(part.dto.id, shapeId),
      }
    const model = w.params['referenceId']
    if (part !== undefined && w.code === 'dfm.modelDiffers' && typeof model === 'string')
      return {
        label: dfmMessages.compareModel,
        onApply: () =>
          setCompare({
            partId: part.dto.id,
            referenceId: model,
            threshold: COMPARE_THRESHOLD_MM,
          }),
      }
    if (part !== undefined && w.code === SPLIT_CODE && w.params['rule'] === 'splitFramed')
      return {
        label: m.split.remake,
        onApply: () =>
          void call('design.split.remake', { partId: part.dto.id }).then((r) => {
            // a piece with plans would go: the Split section asks
            if (r.ok) return
            select(null)
            showInspector()
          }),
      }
    if (part !== undefined && w.code === 'dfm.notCutFree') {
      const border = borderProfileArgs(part)
      if (border === undefined) return undefined
      return {
        label: dfmMessages.addOutline,
        onApply: () =>
          void call('design.profile.add', { partId: part.dto.id, ...border }).then((r) => {
            if (r.ok) select((r.value as { operationId: string }).operationId)
          }),
      }
    }
    if (part !== undefined && w.code === 'dfm.outlineMismatch') {
      const shape = matchedOutline(part, w.operation)
      if (shape === undefined) return undefined
      return {
        label: dfmMessages.matchPart,
        onApply: () =>
          void call('design.profile.update', {
            partId: part.dto.id,
            operationId: w.operation,
            shape,
          }),
      }
    }
    // DF1198: a Line cut through along closed shapes frees its piece: tabs hold it
    if (part !== undefined && w.code === 'dfm.loosePiece' && canAddLineTabs(part, w.operation))
      return {
        label: lineMessages.addTabs,
        onApply: () =>
          void call('design.line.update', {
            partId: part.dto.id,
            operationId: w.operation,
            tabs: {},
          }),
      }
    if (part === undefined || w.suggestion === undefined) return undefined
    const feature = featureOfWarning(part, w)
    if (feature === undefined) return undefined
    const op = part.dto.operations.find((o) => o.id === w.operation)
    const field = op === undefined ? w.parameter : warningFeatureField(feature, op, w)
    return { label: f.fixIn(feature.name), onApply: () => open(feature.id, field) }
  }
}

// ── owned operation ───────────────────────────────────────────────────────────────────────

export function OwnedOperationInspector({
  part,
  op,
  feature,
  warnings,
}: {
  part: DesignPart
  op: OperationDTO
  feature: FeatureDTO
  warnings: DesignWarnings
}): React.JSX.Element {
  const call = useCommand()
  const cancelGesture = useCancelGesture()
  const [, select] = useDesignSelection()
  const open = useOpenFeature()
  const fixIn = useFixIn(part)
  const reasonId = useId()
  const [summary, setSummary] = useState<AppErrorData | undefined>(undefined)
  // Clones instances are wholly read-only (name and tool too, C3); a hole's keep name and tool (A4)
  const wholly = featureKind(feature.kind).mapOr(false, (k) => k.readOnly === true)
  const kindLabel = f.kindLabel(feature.kind)
  const opWarnings = warnings.warnings.filter((w) => w.operation === op.id)
  const role = roleLabel(feature.name, op.name)
  const driving = featureFieldOf(feature, op, firstGeometricPath(op))

  const ctx: OperationFieldsContext = {
    part,
    op,
    units: part.units,
    warnings: opWarnings,
    construction: warnings.construction,
    errors: [],
    readOnly: true,
    pickable: false,
    send: () => {},
    cancelGesture,
    fixElsewhere: (w) => fixIn(w) ?? { label: f.fixIn(feature.name), onApply: () => {} },
  }
  const unplaced = opWarnings.filter((w) => warningPath(w, op) === undefined)

  return (
    <div className={styles['inspector']}>
      <PanelHeader title={op.name} itemId={op.id} actions={<ShowInPlan part={part} id={op.id} />} />
      <div className={styles['fields']}>
        <nav aria-label={f.breadcrumb}>
          <ol className={styles['breadcrumb']}>
            <li>
              <button type="button" className={styles['crumb']} onClick={() => select(feature.id)}>
                {feature.name}
              </button>
            </li>
            <li aria-hidden="true" className={styles['crumbSep']}>
              ›
            </li>
            <li>
              <button
                type="button"
                className={styles['crumb']}
                aria-current="page"
                onClick={() => select(op.id)}
              >
                {role}
              </button>
            </li>
          </ol>
        </nav>
        <div className={styles['ownedNote']}>
          <Icon name="lock" size="sm" />
          <p className={styles['ownedNoteText']}>
            {f.editedThrough}{' '}
            <button
              type="button"
              className={styles['inlineLink']}
              onClick={() => open(feature.id, driving)}
            >
              {feature.name}
            </button>
            <span id={reasonId} className={styles['srOnly']}>
              {' '}
              {f.readOnly(feature.name, kindLabel)}
            </span>
          </p>
        </div>
        {summary ? <ErrorMessage error={summary} title={m.inspector.commandFailed} /> : null}
        {part.dto.notes?.[op.id] === undefined ? null : (
          <DesignNote part={part.dto} id={op.id} name={op.name} />
        )}
        <ReadOnlyReason id={reasonId}>
          {wholly ? null : (
            <NameField
              label={m.inspector.name}
              name={op.name}
              onCommit={(name) =>
                void call(`design.${op.kind}.update`, {
                  partId: part.dto.id,
                  operationId: op.id,
                  name,
                }).then((r) => setSummary(r.ok ? undefined : r.error))
              }
            />
          )}
          <OperationFields
            ctx={ctx}
            {...(wholly ? {} : { tool: <ToolField part={part} op={op} warnings={opWarnings} /> })}
          />
        </ReadOnlyReason>
        {unplaced.length > 0 ? (
          <WarningList
            labels={warningLabels}
            items={unplaced.map((w) => warningView(w, part, undefined, undefined, fixIn))}
          />
        ) : null}
      </div>
    </div>
  )
}

// ── feature (minimal: a kind without its own inspector) ──────────────────────────────────

/** The feature's values as read-only rows `[field, label, value]` (field: the focus target). */
function featureFacts(_part: DesignPart, _feature: FeatureDTO): [string, string, string][] {
  return []
}

export function FeatureInspector({
  part,
  feature,
  warnings,
}: {
  part: DesignPart
  feature: FeatureDTO
  warnings: DesignWarnings
}): React.JSX.Element {
  const call = useCommand()
  const { ui } = useShell()
  const [, select] = useDesignSelection()
  const focus = useUi((s) => s.featureFocus)
  const factsRef = useRef<HTMLDListElement>(null)
  const [summary, setSummary] = useState<AppErrorData | undefined>(undefined)
  const { owned, nested, ownedIds } = ownedBlock(part, feature.id)
  const findings = warnings.warnings.filter((w) => ownedIds.has(w.operation))
  const facts = featureFacts(part, feature)

  const update = async (args: Record<string, unknown>) => {
    const r = await call(`design.${feature.kind}.update`, {
      partId: part.dto.id,
      featureId: feature.id,
      ...args,
    })
    setSummary(r.ok ? undefined : r.error)
  }

  // "Edited through" / "Fix in": focus the asked field (its row; `center.0` → `center`), once
  useEffect(() => {
    if (focus === null || focus.featureId !== feature.id) return
    const rows = factsRef.current?.querySelectorAll<HTMLElement>('[data-feature-field]') ?? []
    const target =
      [...rows].find((r) => r.dataset['featureField'] === focus.field) ??
      [...rows].find((r) => focus.field.startsWith(`${r.dataset['featureField']}.`))
    target?.focus()
    ui.getState().setFeatureFocus(null)
  }, [focus, feature.id, ui])

  const fix = (w: DfmWarning) => {
    const op = part.dto.operations.find((o) => o.id === w.operation)
    const field = op === undefined ? w.parameter : warningFeatureField(feature, op, w)
    const value = dfmMessages.suggestionSource(w, part.units)
    if (field === undefined || value === undefined || !FIXABLE_FIELDS.has(field)) return undefined
    return {
      label: dfmMessages.useValue(w.suggestion!.relation, value),
      onApply: () => void update({ [field]: value }),
    }
  }

  return (
    <div className={styles['inspector']}>
      <PanelHeader
        title={feature.name}
        itemId={feature.id}
        actions={<ShowInPlan part={part} id={feature.id} />}
      />
      <div className={styles['fields']}>
        {summary ? <ErrorMessage error={summary} title={m.inspector.commandFailed} /> : null}
        <NameField
          label={m.inspector.name}
          name={feature.name}
          onCommit={(name) => void update({ name })}
        />
        <DesignNote part={part.dto} id={feature.id} name={feature.name} />
        {/* DF135 C3: the same mark as the row menu's (cut-state.md#implementation-c3) */}
        <CutField part={part} id={feature.id} />
        <InspectorGroup title={f.kindLabel(feature.kind)}>
          <LabelInfo
            className={styles['muted']}
            label={infoMessages.about(f.placeholder)}
            info={designTip('design', f.placeholderHint)}
          >
            {f.placeholder}
          </LabelInfo>
          <dl ref={factsRef} className={styles['featureFacts']}>
            {facts.map(([field, label, value]) => (
              <div
                key={field}
                className={styles['featureFact']}
                data-feature-field={field}
                tabIndex={-1}
              >
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </InspectorGroup>
        {nested.length > 0 ? (
          <InspectorGroup title={f.source}>
            <ul className={styles['featureLinks']}>
              {nested.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    className={styles['inlineLink']}
                    onClick={() => select(n.id)}
                  >
                    {n.kind === 'operation' ? n.op.name : n.feature.name}
                  </button>
                </li>
              ))}
            </ul>
          </InspectorGroup>
        ) : null}
        {feature.kind !== 'clones' && owned.length > 0 ? (
          <InspectorGroup title={f.ownedGroup}>
            <ul className={styles['featureLinks']}>
              {owned.map((o) => (
                <li key={o.id}>
                  <button
                    type="button"
                    className={styles['inlineLink']}
                    onClick={() => select(o.id)}
                  >
                    <Icon {...partOperationIconProps(part.dto, o)} size="sm" />
                    {roleLabel(feature.name, o.name)}
                  </button>
                </li>
              ))}
            </ul>
          </InspectorGroup>
        ) : null}
        <InspectorGroup title={f.findings}>
          <WarningList
            labels={warningLabels}
            items={findings.map((w) => {
              const view = warningView(w, part, undefined, select)
              const own = fix(w)
              return own === undefined ? view : { ...view, fix: own }
            })}
            empty={dfmMessages.none}
          />
        </InspectorGroup>
      </div>
    </div>
  )
}
