// The relief fields of a pocket's or profile's Corners group: None, Dogbone or T-bone, the T-bone's
// wall, all corners or picked ones (a list here, markers in the 3D view) and the clearance.
// Doc: docs/modes/corner-reliefs.md#ui
import { cornerReliefMessages as t } from '../../messages/corner-reliefs'
import { infoMessages } from '../../messages/info'
import { useRegion2d, useUi } from '../../shell/ShellContext'
import {
  Button,
  Checkbox,
  Field,
  FieldIcon,
  Icon,
  Info,
  SegmentedControl,
  Select,
  type FieldMessage,
} from '../../ui'
import { cornerRows, movedWalls, toggledCorners, type CornerRow } from './corner-view'
import styles from './CornerReliefFields.module.css'
import list from './EdgeBreakInspector.module.css'
import { ParamField, type OperationFieldsContext } from './OperationFields'
import { NO_SURFACES } from './useCornerPick'

const KINDS = ['none', 'dogbone', 'tbone'] as const
type Kind = (typeof KINDS)[number]

/** None, Dogbone or T-bone (also a pattern's, PatternInspector). */
export function ReliefKindField({
  value,
  tip,
  messages,
  readOnly,
  onChange,
}: {
  value: Kind
  tip: 'relief' | 'pattern'
  messages: readonly FieldMessage[]
  readOnly: boolean
  onChange(kind: Kind): void
}): React.JSX.Element {
  return (
    <Field
      label={t.relief}
      // DF1195: the chosen relief, a dogbone while there is none
      illustration={<FieldIcon name={value === 'tbone' ? 'reliefTbone' : 'reliefDogbone'} />}
      info={t.tips[tip]}
      messages={messages}
      readOnly={readOnly}
    >
      <Select<Kind>
        options={KINDS.map((k) => ({ value: k, label: t.kinds[k] }))}
        value={value}
        disabled={readOnly}
        onValueChange={onChange}
      />
    </Field>
  )
}

/** The wall of every T-bone without its own. `a` and `b` only where an agent set them. */
export function ReliefWallField({
  value,
  readOnly,
  onChange,
}: {
  value: 'longer' | 'shorter' | 'a' | 'b'
  readOnly: boolean
  onChange(wall: 'longer' | 'shorter' | 'a' | 'b'): void
}): React.JSX.Element {
  const options = (['longer', 'shorter', 'a', 'b'] as const).filter(
    (w) => w === 'longer' || w === 'shorter' || w === value,
  )
  return (
    <Field label={t.wall} kind="toggle" info={t.tips.wall} readOnly={readOnly}>
      <SegmentedControl
        label={t.wall}
        options={options.map((w) => ({ value: w, label: t.walls[w] }))}
        value={value}
        disabled={readOnly}
        onValueChange={onChange}
      />
    </Field>
  )
}

export function CornerReliefFields({
  ctx,
  messagesAt,
}: {
  ctx: OperationFieldsContext
  messagesAt(path: string): readonly FieldMessage[]
}): React.JSX.Element | null {
  const port = useRegion2d()
  const pick = useUi((s) => s.pick)
  const setPick = useUi((s) => s.setPick)
  const { op, part, readOnly } = ctx
  if (op.kind !== 'pocket' && op.kind !== 'profile') return null
  const reliefs = op.reliefs
  const send = (args: Record<string, unknown> | null) => ctx.send({ reliefs: args }, 'reliefs')
  const rows = cornerRows(part, op, port)
  const picking = pick?.cornersOf === op.id
  const startPick = () =>
    setPick({
      owner: `${op.id}:reliefs`,
      field: t.corners,
      eligible: NO_SURFACES,
      cornersOf: op.id,
      onPick: () => {},
    })
  const tbone = reliefs?.kind === 'tbone'
  return (
    <>
      <ReliefKindField
        value={reliefs?.kind ?? 'none'}
        tip="relief"
        messages={messagesAt('reliefs')}
        readOnly={readOnly}
        onChange={(kind) => send(kind === 'none' ? null : { kind })}
      />
      {reliefs === undefined ? null : (
        <>
          {tbone ? (
            <ReliefWallField
              value={reliefs.tboneWall ?? 'longer'}
              readOnly={readOnly}
              // the choice is every corner's: single corners' own walls go
              onChange={(wall) => send({ tboneWall: wall, cornerWalls: [] })}
            />
          ) : null}
          <Field
            label={t.corners}
            kind="toggle"
            info={t.tips.corners}
            messages={messagesAt('reliefs.corners')}
            readOnly={readOnly}
          >
            <SegmentedControl<'all' | 'pick'>
              label={t.corners}
              options={(['all', 'pick'] as const).map((v) => ({ value: v, label: t.which[v] }))}
              value={reliefs.corners === undefined ? 'all' : 'pick'}
              disabled={readOnly}
              onValueChange={(v) => {
                if (v === 'all') return send({ corners: 'all' })
                // from what is relieved now: nothing changes until a corner is clicked
                send({ corners: rows.map((r) => r.index) })
                if (ctx.pickable) startPick()
              }}
            />
          </Field>
          {rows.length > 0 && (tbone || reliefs.corners !== undefined) ? (
            <>
              <ul className={styles['corners']} aria-label={t.list}>
                {rows.map((r) => (
                  <CornerItem
                    key={r.index}
                    row={r}
                    readOnly={readOnly}
                    onToggle={() => send({ corners: toggledCorners(rows, r.index) })}
                    onWall={(wall) => send({ cornerWalls: movedWalls(reliefs, r.index, wall) })}
                  />
                ))}
              </ul>
              {ctx.pickable && !readOnly ? (
                <div className={list['pickRow']}>
                  <Button
                    size="sm"
                    icon={<Icon name="pick" />}
                    aria-pressed={picking}
                    className={list['pick']}
                    onClick={() => (picking ? setPick(null) : startPick())}
                  >
                    {picking ? t.pickDone : t.pick}
                  </Button>
                  <Info label={infoMessages.about(t.pick)} align="end">
                    {t.tips.pick}
                  </Info>
                </div>
              ) : null}
            </>
          ) : null}
          <ParamField
            ctx={ctx}
            path="reliefs.clearance"
            stepKind="small"
            label={t.clearance}
            kind="length"
            icon="reliefClearance"
            info={t.tips.clearance}
          />
        </>
      )}
    </>
  )
}

/** One corner: a check box by its name and, for a relieved T-bone, the wall of its notch. */
function CornerItem({
  row,
  readOnly,
  onToggle,
  onWall,
}: {
  row: CornerRow
  readOnly: boolean
  onToggle(): void
  onWall(wall: 'a' | 'b'): void
}): React.JSX.Element {
  // X before Y in every row, whichever wall comes first at the corner
  const walls = (['a', 'b'] as const).toSorted((x, y) => row.walls[x].localeCompare(row.walls[y]))
  return (
    <li className={styles['corner']}>
      <Checkbox
        label={row.name}
        checked={row.relieved}
        disabled={readOnly}
        onCheckedChange={onToggle}
      />
      {row.wall === undefined || !row.relieved ? null : (
        <SegmentedControl<'a' | 'b'>
          label={t.wallOf(row.name)}
          size="sm"
          options={walls.map((w) => ({
            value: w,
            label: row.walls[w],
            fullLabel: t.along(row.walls[w]),
          }))}
          value={row.wall}
          disabled={readOnly}
          onValueChange={onWall}
        />
      )}
    </li>
  )
}
