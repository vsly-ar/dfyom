// A Markdown note under the name of a design operation, feature, setup, plan operation or pass
// (DF1533): the text drawn from its tree, never as HTML, with a pencil that opens a dialog with
// the plain text. One command and one undo step per save. Doc: docs/modes/notes.md#window
import { useMemo, useState } from 'react'
import type { PartDTO } from '../../../core/design/part.dto'
import { markdownBlocks } from '../../../core/markdown'
import { NOTES_MAX } from '../../../core/library/item'
import type { PlanDTO } from '../../../core/plan/plan.dto'
import type { AppErrorData } from '../../../shared/errors/app-error'
import { Blocks } from '../help/Blocks'
import { noteMessages as m } from '../messages/notes'
import { useCall } from '../shell/hooks'
import { Button, Dialog, DialogClose, ErrorMessage, Icon, IconButton, LabelInfo } from '../ui'
import styles from './Note.module.css'

/** Longer notes are cut until Show all. */
const LONG_LINES = 8
const LONG_CHARS = 400
const isLong = (note: string) => note.length > LONG_CHARS || note.split('\n').length > LONG_LINES

type Save = (note: string | null) => Promise<AppErrorData | undefined>

/** The note itself; `onEdit` absent = read-only. */
export function Note({
  label,
  name = label,
  note,
  onEdit,
}: {
  label: string
  /** Told apart from the other notes of the panel (read, not shown). */
  name?: string
  note: string | undefined
  onEdit?: (() => void) | undefined
}): React.JSX.Element {
  const [all, setAll] = useState(false)
  const blocks = useMemo(() => (note === undefined ? [] : markdownBlocks(note)), [note])
  const long = note !== undefined && isLong(note)
  const action = note === undefined ? m.add : m.edit
  return (
    <div role="group" className={styles['note']} aria-label={name} data-note="">
      <div className={styles['head']}>
        <LabelInfo label={m.about} info={m.tip} className={styles['label']}>
          {label}
        </LabelInfo>
        {onEdit === undefined ? null : (
          <IconButton icon={<Icon name="edit" />} label={action} onClick={onEdit} />
        )}
      </div>
      {note === undefined ? null : (
        <div className={styles['text']} data-cut={long && !all ? '' : undefined}>
          <Blocks blocks={blocks} />
        </div>
      )}
      {long ? (
        <Button size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? m.showLess : m.showAll}
        </Button>
      ) : null}
    </div>
  )
}

function NoteDialog({
  name,
  note,
  onSave,
  onClose,
}: {
  name: string
  note: string | undefined
  onSave: Save
  onClose: () => void
}): React.JSX.Element {
  const [text, setText] = useState(note ?? '')
  const [failed, setFailed] = useState<AppErrorData | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    if (text.trim() === (note ?? '')) {
      onClose()
      return
    }
    setBusy(true)
    const error = await onSave(text.trim() === '' ? null : text)
    setBusy(false)
    if (error === undefined) onClose()
    else setFailed(error)
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={m.title(name)}
      description={m.description}
      hideDescription
      size="lg"
      footer={
        <>
          <DialogClose>
            <Button>{m.cancel}</Button>
          </DialogClose>
          <Button
            variant="primary"
            icon={<Icon name="save" />}
            disabled={busy}
            onClick={() => void save()}
          >
            {m.save}
          </Button>
        </>
      }
    >
      {failed === undefined ? null : <ErrorMessage error={failed} title={m.failed} />}
      <LabelInfo label={m.aboutField} info={m.fieldTip} className={styles['label']}>
        {m.field}
      </LabelInfo>
      <textarea
        aria-label={m.field}
        className={styles['source']}
        rows={12}
        maxLength={NOTES_MAX}
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
    </Dialog>
  )
}

/** A note with its pencil and dialog. */
function EditableNote({
  name,
  label = m.note,
  note,
  onSave,
}: {
  name: string
  label?: string | undefined
  note: string | undefined
  onSave: Save
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Note label={label} name={m.title(name)} note={note} onEdit={() => setOpen(true)} />
      {open ? (
        <NoteDialog name={name} note={note} onSave={onSave} onClose={() => setOpen(false)} />
      ) : null}
    </>
  )
}

export const noteOf = (notes: Readonly<Record<string, string>> | undefined, id: string) =>
  notes !== undefined && Object.hasOwn(notes, id) ? notes[id] : undefined

/** The note of a design operation or feature; none on a split piece (it follows its source). */
export function DesignNote({
  part,
  id,
  name,
}: {
  part: PartDTO
  id: string
  name: string
}): React.JSX.Element | null {
  const call = useCall()
  if (part.derivedFrom !== undefined) return null
  return (
    <EditableNote
      key={`${part.id} ${id}`}
      name={name}
      note={noteOf(part.notes, id)}
      onSave={async (note) => {
        const r = await call('design.part.update', { partId: part.id, notes: { [id]: note } })
        return r.ok ? undefined : r.error
      }}
    />
  )
}

/** The note of a plan's setup, operation or pass, in every status. */
export function PlanNote({
  plan,
  id,
  name,
  named = false,
}: {
  plan: PlanDTO
  id: string
  name: string
  /** Its name in the label: a pass's, under the list of all passes. */
  named?: boolean
}): React.JSX.Element {
  const call = useCall()
  return (
    <EditableNote
      key={`${plan.id} ${id}`}
      name={name}
      label={named ? m.title(name) : undefined}
      note={noteOf(plan.notes, id)}
      onSave={async (note) => {
        const r = await call('plan.update', { planId: plan.id, notes: { [id]: note } })
        return r.ok ? undefined : r.error
      }}
    />
  )
}
