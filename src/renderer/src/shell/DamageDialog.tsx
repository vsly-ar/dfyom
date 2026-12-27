// Files of the app data that could not be read (alpha EX5, EX12): what is back to its default or
// no longer offered, and where the file is kept. Shown once per damage; answered in one window it
// closes in all.
// Doc: docs/conventions/ui.md#saved-data-that-cannot-be-read-ex5-ex12
import { useEffect, useState } from 'react'
import type { DamageNotice } from '../../../shared/preload-api'
import { shellMessages } from '../messages/shell'
import { Button, Dialog, DialogClose } from '../ui'
import styles from './DamageDialog.module.css'
import { useShell } from './ShellContext'

const m = shellMessages.damage

export function DamageDialog(): React.JSX.Element | null {
  const { bridge } = useShell()
  const [notices, setNotices] = useState<readonly DamageNotice[]>([])
  useEffect(() => {
    let pushed = false
    const off = bridge.damage.onChange((n) => {
      pushed = true
      setNotices(n)
    })
    void bridge.damage.list().then((n) => {
      if (!pushed) setNotices(n)
    })
    return off
  }, [bridge])
  if (notices.length === 0) return null
  const dismiss = () => {
    setNotices([])
    void bridge.damage.dismiss()
  }
  const kept = notices.flatMap((n) => (n.file === undefined ? [] : [n.file]))
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) dismiss()
      }}
      title={m.title}
      initialFocus="dialog"
      footer={
        <>
          {kept[0] !== undefined && (
            <Button onClick={() => void bridge.damage.show(kept[0]!)}>{m.show}</Button>
          )}
          <DialogClose>
            <Button>{m.close}</Button>
          </DialogClose>
        </>
      }
    >
      <ul className={styles['list']}>
        {notices.map((n, i) => (
          <li key={i}>
            <strong>{m.what[n.kind]}</strong>
            <span>{m.effect(n)}</span>
            <span className={styles['file']}>
              {n.file === undefined ? m.notKept : m.kept(n.file.split(/[\\/]/).pop() ?? n.file)}
            </span>
          </li>
        ))}
      </ul>
    </Dialog>
  )
}
