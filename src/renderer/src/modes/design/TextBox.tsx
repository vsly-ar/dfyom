// The text box of a text (docs/modes/text.md#ui): every change is sent while typing, so the 3D view
// follows; all of them from focus to blur are one gesture, one undo step (commands.md#gestures).
// One command runs at a time and only the latest text waits behind it, so fast typing in a long
// text never queues up. Escape puts back the text the box was entered with; an empty box is not
// sent, and leaving it empty brings the stored text back. A change from elsewhere while the box has
// the focus (undo, an agent) shows at once: the next key must not write the old text over it.
import { useEffect, useRef, useState } from 'react'
import { cleanText, TEXT_MAX } from '../../../../core/text/font'
import { useCancelGesture } from '../../shell/hooks'
import { textMessages } from '../../messages/text'
import { Field, newGestureId, type FieldMessage } from '../../ui'
import styles from './Design.module.css'

export function TextBox({
  text,
  messages,
  onSend,
}: {
  /** The stored text. */
  text: string
  messages: FieldMessage[]
  /** Sends one `design.text.set`; resolves when it is done. */
  onSend: (text: string, gesture: string) => Promise<void>
}): React.JSX.Element {
  const cancelGesture = useCancelGesture()
  /** The text as typed while the box has focus; else the stored text shows. */
  const [draft, setDraft] = useState<string | undefined>(undefined)
  const typing = useRef<{ gesture: string; sent: boolean }>(undefined)
  const queue = useRef<{ busy: Promise<void> | undefined; next: string | undefined }>({
    busy: undefined,
    next: undefined,
  })

  /** The last text sent, as it is stored. */
  const sent = useRef<string>(undefined)
  // a stored text that changed, is not ours and has nothing of ours behind it: somebody else's
  useEffect(() => {
    if (queue.current.busy !== undefined || text === sent.current) return
    typing.current = undefined
    setDraft(undefined)
  }, [text])

  const send = (value: string, gesture: string) => {
    const q = queue.current
    q.next = value
    q.busy ??= (async () => {
      while (q.next !== undefined) {
        const now = q.next
        q.next = undefined
        sent.current = cleanText(now)
        await onSend(now, gesture)
      }
      q.busy = undefined
    })()
  }
  const session = () => (typing.current ??= { gesture: newGestureId(), sent: false })
  const change = (value: string) => {
    setDraft(value)
    const s = session()
    if (value.trim() === '') {
      queue.current.next = undefined
      return
    }
    s.sent = true
    send(value, s.gesture)
  }
  const end = () => {
    typing.current = undefined
    // the stored text shows once the last change is in
    const last = queue.current.busy ?? Promise.resolve()
    void last.then(() => {
      if (typing.current === undefined) setDraft(undefined)
    })
  }
  const revert = () => {
    const s = typing.current
    typing.current = undefined
    queue.current.next = undefined
    const last = queue.current.busy ?? Promise.resolve()
    void last
      .then(() => (s?.sent === true ? cancelGesture(s.gesture) : undefined))
      .then(() => setDraft(undefined))
  }

  return (
    <Field label={textMessages.text} messages={messages} info={textMessages.tips.text}>
      <textarea
        className={styles['textBox']}
        rows={Math.min(6, Math.max(2, (draft ?? text).split('\n').length))}
        maxLength={TEXT_MAX}
        spellCheck={false}
        value={draft ?? text}
        onChange={(e) => change(e.target.value)}
        onBlur={end}
        onKeyDown={(e) => {
          // only an edit to revert takes the key (as NameField)
          if (e.key !== 'Escape' || typing.current === undefined) return
          e.preventDefault()
          revert()
        }}
      />
    </Field>
  )
}
