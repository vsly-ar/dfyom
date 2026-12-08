// Hardening DF264: the library machine of an open serial connection compared with the
// controller's `$$` (the `$$` import's preview); when mapped fields differ, a notice under the
// connection with the fields and "Update library machine", which imports them
// (`library.machine.settings.import`). A prompt, never automatic (run.md § 7): DFYOM does not
// change a machine to match the controller silently. Shared with the settings write's own prompt;
// the connection's notice is ConnectionLibraryDiffers.tsx.
// Doc: docs/modes/run-machine.md#library-machine-differs-df264
import {
  settingFieldLabel,
  settingFromText,
  settingValueText,
} from '../../library/GrblImportDialog'
import { runMessages, runTip } from '../../messages/run'
import { Button, Icon, LabelInfo } from '../../ui'
import styles from './Run.module.css'

const w = runMessages.machineSettings.write

/** One change of `library.machine.settings.preview`. */
export interface PreviewChange {
  readonly setting: string
  readonly field: string
  readonly from: string | null
  readonly to: string
  readonly together?: readonly string[]
}

export interface LibraryDiff {
  /** The settings to accept (a new all-axes group whole). */
  readonly accept: string[]
  /** "Travel X ($130): 300 mm → 304.3 mm" per change. */
  readonly lines: string[]
  /** The `$$` text the import reads. */
  readonly text: string
}

/**
 * The changes that make the library machine differ from the controller: a value the machine sets
 * to another one, or a flag it leaves unset whose default (soft limits on, back right) differs.
 * Unset optional fields (acceleration, steps/mm) are not differences (the settings check's
 * `notInMachine`); undefined when nothing differs.
 */
export function libraryDiffOf(
  changes: readonly PreviewChange[],
  text: string,
  only?: ReadonlySet<string>,
): LibraryDiff | undefined {
  const differ = changes.filter(
    (c) =>
      (only === undefined || only.has(c.setting)) &&
      (c.from !== null || c.field === 'softLimits' || c.field === 'homingCorner'),
  )
  if (differ.length === 0) return undefined
  return {
    accept: [...new Set(differ.flatMap((c) => [c.setting, ...(c.together ?? [])]))],
    lines: differ.map(
      (c) =>
        `${settingFieldLabel(c.field)} (${c.setting}): ${settingFromText(c.field, c.from)} → ${settingValueText(c.field, c.to)}`,
    ),
    text,
  }
}

/** The notice with the differing fields and its Update button. */
export function LibraryDiffersNotice({
  diff,
  onUpdate,
  busy,
}: {
  diff: LibraryDiff
  onUpdate: () => void
  busy?: boolean
}): React.JSX.Element {
  return (
    <div className={styles['notice']} data-tone="warning" data-library-differs="">
      <Icon name="warning" />
      <div>
        <LabelInfo
          label={runMessages.about(w.libraryDiffers)}
          info={runTip('writeSettings', w.libraryDiffersHint)}
        >
          {w.libraryDiffers}
        </LabelInfo>
        <ul className={styles['libraryDiffs']}>
          {diff.lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
        <div className={styles['buttons']}>
          <Button size="sm" icon={<Icon name="download" />} disabled={busy} onClick={onUpdate}>
            {w.updateLibrary}
          </Button>
        </div>
      </div>
    </div>
  )
}
