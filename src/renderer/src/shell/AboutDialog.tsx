// Help → About DFYOM (DF960): version and licence, both selectable to copy, and the way to the
// Open-source licences window.
// Doc: docs/conventions/ui.md#about-dfyom-df960
import { shellMessages } from '../messages/shell'
import { Button, Dialog, DialogClose } from '../ui'
import styles from './AboutDialog.module.css'
import { useShell, useUi } from './ShellContext'

const m = shellMessages.about

export function AboutDialog(): React.JSX.Element {
  const { bridge } = useShell()
  const open = useUi((s) => s.aboutOpen)
  const setOpen = useUi((s) => s.setAboutOpen)
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={m.title}
      size="sm"
      initialFocus="dialog"
      footer={
        <>
          <Button className={styles['licences']} onClick={() => void bridge.help.openLicences()}>
            {m.openLicences}
          </Button>
          <DialogClose>
            <Button>{m.close}</Button>
          </DialogClose>
        </>
      }
    >
      <dl className={styles['facts']}>
        <dt>{m.version}</dt>
        <dd data-about-version>{bridge.versions.app}</dd>
        <dt>{m.licence}</dt>
        <dd>{m.licenceId}</dd>
      </dl>
    </Dialog>
  )
}
