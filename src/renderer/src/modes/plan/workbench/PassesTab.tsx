// The Plan dock's Passes tab (v0.7 PW5, proposal § The dock in Plan): the pass list of the
// selected operation (its setup's passes that target it, in machining order: enable box, type
// icon, name, tool, `⧉ n` when shared, Off) beside the shown pass's params (today's strategy
// fields of that pass type, StrategyGroup with `passKeys`). The enable box sends
// `plan.operation.update { passes: [{ id, enabled }] }` (an operation's only cutting pass keeps
// its box ticked and disabled: `lastCut`); "Add pass" offers the default pass types the operation
// no longer has and (PW6) an optional floor pass (`passes: [{ type }]`). `[`/`]` step the shown
// pass (PlanWorkbench.tsx).
// Sections (Basics · Entry · Depths · Linking) are not built yet; Separate and Share with… come
// with PW8.
// Doc: docs/plans/proposal-plan-workbench.md#the-dock-in-plan, #implementation-pw5
import type { PlanWarning } from '../../../../../core/plan/checks'
import type { PassArg } from '../../../../../core/plan/passes/edit'
import type { PassType } from '../../../../../core/plan/passes/model'
import type { FlatOperation } from '../../../../../core/plan/passes/persisted'
import type { PlanDTO } from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import { planMessages } from '../../../messages/plan'
import { Checkbox, Icon, IconButton, LabelInfo, Menu, StatusChip, type IconName } from '../../../ui'
import type { PlanOperationView } from '../model'
import { StrategyGroup } from '../StrategyGroup'
import { passKeys, type PassRow } from './workbench-model'
import styles from './Workbench.module.css'

const w = planMessages.workbench

/** A pass type's icon (the operation icons; a facing operation's clearing is the facing icon). */
function passIcon(type: PassType, kind: PlanOperationView['kind'] | undefined): IconName {
  switch (type) {
    case 'rough':
      return kind === 'facing' ? 'facing' : 'pocket'
    case 'walls':
    case 'profile':
      return 'profile'
    case 'floor':
      return kind === 'facing' ? 'facing' : 'pocket'
    case 'drill':
      return 'drilling'
    case 'chamfer':
    case 'mark':
      return 'chamfer'
    case 'engrave':
      return 'engraving'
  }
}

/** A pass type's name in an operation of `kind` (a facing operation's `rough` is "Facing"). */
export function passName(type: PassType, kind: PlanOperationView['kind'] | undefined): string {
  return type === 'rough' && kind === 'facing' ? w.facing : w.passTypes[type]
}

export function PassesTab({
  plan,
  op,
  view,
  rows,
  shown,
  addable,
  units,
  readOnly,
  findings,
  onChoose,
  onPasses,
  onUpdate,
  onCancelGesture,
}: {
  plan: PlanDTO
  op: FlatOperation
  view: PlanOperationView | undefined
  rows: readonly PassRow[]
  /** The pass whose params show. */
  shown: PassRow | undefined
  /** Default pass types the operation no longer has, and its optional ones (PW6: floor). */
  addable: readonly PassType[]
  units: UnitSystem
  readOnly: boolean
  findings: readonly PlanWarning[]
  onChoose: (passId: string) => void
  /** Explicit pass edits (enable, add). */
  onPasses: (passes: readonly PassArg[]) => void
  /** A flat strategy edit (`useOperationUpdate`). */
  onUpdate: (args: object, gesture?: string) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
}): React.JSX.Element {
  const kind = view?.kind
  const tool = view?.tool?.name
  const keys = shown === undefined || kind === undefined ? [] : passKeys(shown.type, kind)
  return (
    <div className={styles['passes']}>
      <div className={styles['passColumn']}>
        <ul className={styles['passList']} aria-label={w.passList}>
          {rows.map((r) => {
            const name = passName(r.type, kind)
            const selected = r.id === shown?.id
            return (
              <li
                key={r.id}
                className={styles['passRow']}
                data-selected={selected ? '' : undefined}
              >
                <Checkbox
                  label={w.passOn(name)}
                  hideLabel
                  checked={r.enabled}
                  disabled={readOnly || !r.toggles}
                  title={r.toggles ? undefined : w.lastCutTip}
                  onCheckedChange={(c) => onPasses([{ id: r.id, enabled: c === true }])}
                />
                <button
                  type="button"
                  className={styles['passButton']}
                  aria-current={selected ? 'true' : undefined}
                  // the chips read as parts of the name ("Walls, Bull 6, ⧉ 2, Off")
                  aria-label={[
                    name,
                    tool,
                    r.targets > 1 ? w.sharedTip(r.targets) : undefined,
                    r.enabled ? undefined : w.off,
                  ]
                    .filter((x) => x !== undefined)
                    .join(', ')}
                  data-pass={r.id}
                  onClick={() => onChoose(r.id)}
                >
                  <Icon name={passIcon(r.type, kind)} className={styles['passIcon']} />
                  <span className={styles['passName']}>{name}</span>
                  {tool === undefined ? null : (
                    <span className={styles['toolChip']} title={tool}>
                      {tool}
                    </span>
                  )}
                  {r.targets > 1 ? (
                    <span className={styles['sharedChip']} title={w.sharedTip(r.targets)}>
                      {w.shared(r.targets)}
                    </span>
                  ) : null}
                  {r.enabled ? null : <span className={styles['offChip']}>{w.off}</span>}
                </button>
              </li>
            )
          })}
        </ul>
        {addable.length > 0 && !readOnly ? (
          <Menu
            label={w.addPass}
            items={addable.map((t) => ({
              label: passName(t, kind),
              icon: <Icon name={passIcon(t, kind)} />,
              onSelect: () => onPasses([{ type: t }]),
            }))}
          >
            <IconButton icon={<Icon name="add" />} label={w.addPass} tooltip={w.addPassTip} />
          </Menu>
        ) : null}
      </div>
      <div key={shown?.id} className={styles['passParams']}>
        {shown === undefined ? (
          <LabelInfo
            className={styles['muted']}
            label={planMessages.about(w.noPass)}
            info={w.noPassHint}
          >
            {w.noPass}
          </LabelInfo>
        ) : view === undefined ? null : keys.length === 0 ? (
          <LabelInfo
            className={styles['muted']}
            label={planMessages.about(w.noParams)}
            info={w.noParamsHint}
          >
            {w.noParams}
          </LabelInfo>
        ) : (
          <>
            {shown.enabled ? null : (
              <LabelInfo
                className={styles['muted']}
                label={planMessages.about(w.off)}
                info={w.offHint}
              >
                <StatusChip>{w.off}</StatusChip>
              </LabelInfo>
            )}
            <StrategyGroup
              plan={plan}
              op={op}
              view={view}
              units={units}
              readOnly={readOnly || !shown.enabled}
              findings={findings}
              passKeys={keys}
              title={passName(shown.type, kind)}
              onUpdate={onUpdate}
              onCancelGesture={onCancelGesture}
            />
          </>
        )}
      </div>
    </div>
  )
}
