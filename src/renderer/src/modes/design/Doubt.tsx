// DF1615: what looks wrong about a model (its unit, the way it lies), and the button that sets it
// right. In the model dialog beside the field, in Recreate operations… above the list.
// Doc: docs/modes/import.md#wrong-unit-or-way-up-df1615
import { designTip } from '../../messages/design-help'
import { Button, Icon, LabelInfo } from '../../ui'
import styles from './ImportReportDialog.module.css'

export interface DoubtText {
  readonly name: string
  readonly help: string
  readonly fix: string
}

export function Doubt({
  doubt,
  disabled,
  onFix,
}: {
  doubt: DoubtText
  disabled?: boolean
  onFix: () => void
}): React.JSX.Element {
  return (
    <p className={styles['doubt']} role="status">
      <LabelInfo
        as="span"
        className={styles['cutsInto']}
        label={doubt.name}
        info={designTip('import', doubt.help)}
      >
        <Icon name="warning" /> {doubt.name}
      </LabelInfo>
      <Button size="sm" disabled={disabled === true} onClick={onFix}>
        {doubt.fix}
      </Button>
    </p>
  )
}
