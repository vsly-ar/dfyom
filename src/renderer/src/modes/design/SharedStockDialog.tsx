// New part on this stock… (stock and part PF5): a part on the shown part's stock. The dialog
// names the new part ("<project> <n>"), shows the stock read-only (it is the shown part's, shared)
// and sets the new part's frame: its size (the shown part's frame, else the stock less the
// margin) and its front-left corner, started beside the parts already on the stock (`freeSpot`:
// right of a frame, else behind it, else the corner, the margin apart). "Create part" sends
// `design.part.add { onStockOf, frame }` (one undo step) and shows the new part.
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf5, docs/conventions/ui.md#part-menu-split-parts-s0
import { useCallback, useRef, useState } from 'react'
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import { copiesOutside } from '../../../../core/design/copies-outside'
import { outlineMargin } from '../../../../core/design/outline-margin'
import { freeSpot, frameRectOf, neighbourRects } from '../../../../core/design/shared-stock'
import type { UnitSystem } from '../../../../core/project/document'
import { Quantity } from '../../../../core/quantity/quantity'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { issuesAt, unmatchedIssues } from '../../library/form'
import { issueMessages } from '../../library/LibraryForm'
import { designMessages } from '../../messages/design'
import {
  ApplyScope,
  Button,
  Dialog,
  DialogClose,
  type DialogProps,
  ErrorMessage,
  Field,
  FieldIcon,
  FieldInput,
  focusUnread,
  Icon,
  InspectorGroup,
  QuantityInput,
  useFieldLabelWidth,
} from '../../ui'
import styles from './Design.module.css'
import { defaultUnit, type DesignPart } from './model'
import { bareLength, newPartSize } from './part-frame'
import { useRegion2d } from '../../shell/ShellContext'
import { useCommand } from './useDesign'

const m = designMessages.stock
const mp = m.part
const pm = designMessages.parts

/** The frame's issue paths, by field (Part length, Part width, Corner X, Corner Y). */
const FRAME_FIELDS = ['frame.size.0', 'frame.size.1', 'frame.at.0', 'frame.at.1'] as const

/**
 * The new part's frame (mm): the shown part's frame size (the stock less the margin when it has
 * none, or when that does not fit beside the others), placed by `freeSpot` beside every frame and copy (DIR1) on
 * the stock, else at the margin corner (the overlap shows as a finding).
 */
export function newFrameOnStock(
  part: DesignPart,
  port?: Region2dPort,
): {
  size: [number, number]
  at: [number, number]
} {
  const stock = part.loaded!.stock
  const L = stock.length.canonical
  const W = stock.width.canonical
  const margin = outlineMargin(part.units)
  const taken = [
    frameRectOf(part.dto, stock),
    ...copiesOutside(part.doc, part.dto, port),
    ...neighbourRects(part.loaded!.neighbours ?? [], port),
  ]
  const own = part.dto.frame === undefined ? undefined : taken[0]!
  const sizes: [number, number][] = [
    ...(own === undefined ? [] : [[own.length, own.width] as [number, number]]),
    newPartSize(L, W, part.units),
  ]
  for (const size of sizes) {
    const at = freeSpot(L, W, taken, size, margin)
    if (at !== undefined) return { size, at }
  }
  return { size: sizes[0]!, at: [margin, margin] }
}

export function SharedStockDialog({
  part,
  projectName,
  partName,
  onCreated,
  dialog,
}: {
  /** The shown part: the new part goes on its stock. */
  part: DesignPart
  projectName: string
  /** The name field's start value ("<project> <n>"). */
  partName: string
  onCreated: (partId: string) => void
  dialog: Pick<DialogProps, 'open' | 'onOpenChange' | 'onCloseAutoFocus'>
}): React.JSX.Element {
  const call = useCommand()
  const units: UnitSystem = part.units
  const stock = part.loaded!.stock
  const q = (mm: number) =>
    Quantity.parse(bareLength(mm, units), {
      kind: 'length',
      defaultUnit: defaultUnit('length', units),
    })
      .ok()
      .unwrap()
  const port = useRegion2d()
  const [start] = useState(() => newFrameOnStock(part, port))
  const [name, setName] = useState(partName)
  const [size, setSize] = useState<[Quantity, Quantity]>(() => [q(start.size[0]), q(start.size[1])])
  const [at, setAt] = useState<[Quantity, Quantity]>(() => [q(start.at[0]), q(start.at[1])])
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const fitLabels = useFieldLabelWidth()
  const section = useRef<HTMLElement>(null)
  const sectionRef = useCallback(
    (el: HTMLElement | null) => {
      section.current = el
      fitLabels(el)
    },
    [fitLabels],
  )

  const create = async () => {
    setBusy(true)
    setError(undefined)
    const r = await call('design.part.add', {
      name: name.trim() || partName || projectName,
      onStockOf: part.dto.id,
      frame: { size: [size[0].source, size[1].source], at: [at[0].source, at[1].source] },
    })
    setBusy(false)
    if (!r.ok) return setError(r.error)
    onCreated((r.value as { partId: string }).partId)
  }

  const issues = error?.issues ?? []
  const rest =
    error === undefined
      ? undefined
      : issues.length === 0
        ? error
        : (() => {
            const left = unmatchedIssues(issues, [...FRAME_FIELDS])
            return left.length > 0 ? { ...error, issues: left } : undefined
          })()
  const clear = (path: string) =>
    setError((e) => {
      if (e === undefined || e.issues.length === 0) return e
      const left = e.issues.filter((x) => issuesAt([x], path).length === 0)
      return left.length === 0 ? undefined : { ...e, issues: left }
    })
  const field = (i: 0 | 1 | 2 | 3) => {
    const sized = i < 2
    const k = (i % 2) as 0 | 1
    const value = sized ? size[k] : at[k]
    return (
      <QuantityInput
        key={FRAME_FIELDS[i]}
        label={[mp.length, mp.width, mp.cornerX, mp.cornerY][i]!}
        kind="length"
        defaultUnit={defaultUnit('length', units)}
        value={value}
        stepKind="xy"
        {...(sized
          ? { illustration: <FieldIcon name={k === 0 ? 'stock-length' : 'stock-width'} /> }
          : {})}
        info={sized ? (k === 0 ? mp.tips.length : mp.tips.width) : mp.tips.corner}
        messages={issueMessages(issues, FRAME_FIELDS[i])}
        onCommit={(v) => {
          const set = sized ? setSize : setAt
          set((p) => (k === 0 ? [v, p[1]] : [p[0], v]))
          clear(FRAME_FIELDS[i])
        }}
      />
    )
  }

  const footer = (
    <>
      <DialogClose>
        <Button>{designMessages.setup.cancel}</Button>
      </DialogClose>
      <Button
        variant="primary"
        icon={<Icon name="stock" />}
        disabled={busy}
        onClick={() => {
          if (!focusUnread(section.current)) void create()
        }}
      >
        {m.create}
      </Button>
    </>
  )
  return (
    <Dialog
      {...dialog}
      title={pm.newOnStockTitle}
      description={pm.newOnStockDescription}
      about={{
        label: pm.newOnStockInfo,
        more: { article: 'stock-setup', anchor: 'several-parts-on-one-stock' },
      }}
      footer={footer}
    >
      <ApplyScope onApply={null}>
        <section ref={sectionRef} className={styles['setup']} aria-label={pm.newOnStockTitle}>
          <Field label={m.partName}>
            <FieldInput face="text" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={pm.stock} readOnly>
            <FieldInput
              readOnly
              value={`${m.summary(stock.length.source, stock.width.source, stock.thickness.source)} · ${stock.material.name}`}
            />
          </Field>
          <InspectorGroup title={mp.group}>
            {field(0)}
            {field(1)}
            {field(2)}
            {field(3)}
          </InspectorGroup>
          {rest !== undefined ? <ErrorMessage error={rest} /> : null}
        </section>
      </ApplyScope>
    </Dialog>
  )
}
