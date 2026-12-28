// Stock setup for the part (task 3.6; one screen since dogfood DF11–DF13): the part name (the
// project name + " 1"), an optional library stock that fills the block's fields (sizes stay
// editable: the part is cut from a piece of it; its material is shown locked), the block's size
// and material, "Save to library" (add, or for a changed library stock: update it or save a
// variant of it) and "Create part" (`design.part.add`: a linked copy of an unchanged library
// stock, else the project's own block; nothing is added to the library by itself). Since D45 the
// Stock dialog without a part: it renders the whole dialog (the caller titles and describes it),
// so "Create part" sits beside Cancel in the footer (dialog actions, DF12 re-report);
// `onCreated` closes the dialog. Since DF95 the same form edits the stock of an existing part
// (`edit`): it starts from the part's copy, and "Update stock" sends `design.part.update` with the
// new stock (one undo step; operations that no longer fit show as warnings). Since DF96 a block's
// automatic name is its material class (not Other) and material, then its size. Since DF110 (S6)
// the sizes and the material are the groups Size and Material (inspector-layout.md). Since DF1532 the group Size starts with Shape while
// Experimental is on. Since stock and
// part PF2 the group Part sets the part frame: its size (a new part: the stock less the default
// margin, outline-margin.ts, following the stock until edited; an unframed part: the whole stock) and its position
// (Centred, or its front-left corner at X and Y), sent as `frame` with Create part / Update stock.
// Since DF1132 the group Size ends with Flatness: a piece's own, never the last stock's.
// Doc: docs/conventions/ui.md#stock-dialog-df11df13, docs/modes/design.md#workflow,
// docs/plans/proposal-stock-and-part.md#implementation-pf2,
// docs/architecture/library.md#stock-variants-df13, docs/conventions/ui.md#radix-wrapping-pattern
import { useCallback, useEffect, useRef, useState } from 'react'
import { MATERIAL_CLASSES, type MaterialClass } from '../../../../core/library/item'
import type { LibraryItemDTO } from '../../../../core/library/library-item'
import type { StockShape, StockValuesDTO } from '../../../../core/library/stock.dto'
import { FLATNESS_UNKNOWN, stockBoxOf } from '../../../../core/library/stock.dto'
import type { UnitSystem } from '../../../../core/project/document'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { Quantity } from '../../../../core/quantity/quantity'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import {
  DEFAULT_STOCK_MATERIAL,
  displayQuantity,
  issuesAt,
  newStockMaterial,
  unmatchedIssues,
} from '../../library/form'
import { issueMessages } from '../../library/LibraryForm'
import { FlatnessField, type FlatnessChoice } from '../../library/FlatnessField'
import { ShapeField } from '../../library/ShapeField'
import { LibraryLink } from '../../library/LibraryLink'
import { designMessages } from '../../messages/design'
import { importMessages } from '../../messages/import'
import { libraryMessages } from '../../messages/library'
import { useLibraryVersion, useSettings, useShell } from '../../shell/ShellContext'
import {
  Icon,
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
  InspectorGroup,
  QuantityInput,
  SegmentedControl,
  Select,
  type SelectOption,
  Tooltip,
  useFieldLabelWidth,
} from '../../ui'
import styles from './Design.module.css'
import { defaultUnit } from './model'
import { bareLength, newPartSize } from './part-frame'
import { refusalWords } from './split-refusal'
import { useCommand } from './useDesign'

const m = designMessages.stock
const mp = m.part

/** The size a new part starts from without a remembered stock (also a reference-first start's placeholder). */
export const DEFAULT_SIZE: Record<UnitSystem, [string, string, string]> = {
  mm: ['100', '60', '20'],
  inch: ['4', '2 1/2', '3/4'],
}

type LibraryStock = StockValuesDTO & { id: string; revision: number; parentId?: string }

/** The stock values the size fields edit (issue paths of `library.stock.*` and `stock.*`). */
const SIZE_FIELDS = ['length', 'width', 'thickness'] as const
const SIZE_ICONS = ['stock-length', 'stock-width', 'stock-thickness'] as const
/** PF2: the part frame's issue paths, by field (Part length, Part width, Corner X, Corner Y). */
const FRAME_FIELDS = ['frame.size.0', 'frame.size.1', 'frame.at.0', 'frame.at.1'] as const
/** The From library list's "Not selected" (Radix Select values must not be empty). */
const NONE = '\u0000none'

function parseLength(source: string, units: UnitSystem): Quantity {
  return Quantity.parse(source, { kind: 'length', defaultUnit: defaultUnit('length', units) })
    .ok()
    .unwrap()
}

const flatnessOf = (s: StockValuesDTO): FlatnessChoice =>
  (s.shape === 'block' ? s.flatness : undefined) ?? FLATNESS_UNKNOWN

/** Same value and tolerance (the source may differ: "100" and "100 mm" are the same size). */
function sameSize(q: Quantity, dto: QuantityDTO): boolean {
  const { exact, tolerance } = q.toDTO()
  return (
    JSON.stringify({ exact, tolerance }) ===
    JSON.stringify({ exact: dto.exact, tolerance: dto.tolerance })
  )
}

/** Roots by name, each followed by its variants; a variant without its parent counts as a root. */
export function stockOrder(items: readonly LibraryStock[]): LibraryStock[] {
  const ids = new Set(items.map((i) => i.id))
  const byName = (a: LibraryStock, b: LibraryStock) => a.name.localeCompare(b.name)
  const isRoot = (i: LibraryStock) => i.parentId === undefined || !ids.has(i.parentId)
  return [...items]
    .filter(isRoot)
    .sort(byName)
    .flatMap((r) => [r, ...items.filter((i) => !isRoot(i) && i.parentId === r.id).sort(byName)])
}

/** The stock of an existing part the form edits (DF95). */
export interface StockEdit {
  partId: string
  partName: string
  length: Quantity
  width: Quantity
  thickness: Quantity
  shape: StockShape
  material: { name: string; class: MaterialClass }
  flatness: FlatnessChoice
  /** The library stock the part's copy was taken from, if any. */
  libraryItemId?: string
  /** PF2: the part's frame; absent = the whole stock. */
  frame?: { size: readonly [Quantity, Quantity]; at?: readonly [Quantity, Quantity] | undefined }
  /** PF2: the part has already-cut operations: its frame cannot change (`frameCut`). */
  frameLocked?: boolean
  /** PF5: the other parts on the part's shared stock (a stock change is theirs too). */
  sharedWith?: readonly string[]
}

/** The dialog's own props (title, description, open state, focus return). */
type StockDialogProps = Pick<
  DialogProps,
  'title' | 'description' | 'about' | 'open' | 'onOpenChange' | 'onCloseAutoFocus'
>

export function StockSetup({
  units,
  projectName,
  partName: initialName,
  onCreated,
  edit,
  onUpdated,
  onImport,
  dialog,
}: {
  units: UnitSystem
  /** The project's name: the part is named after it (DF12). */
  projectName: string
  /** The name field's start value (another part, split parts S0); default "<project> 1". */
  partName?: string
  /** The part was created. */
  onCreated?: (partId: string) => void
  /** Edit this part's stock instead of creating a part (DF95). */
  edit?: StockEdit
  /** The stock was updated (or nothing changed): close the dialog. */
  onUpdated?: () => void
  /** DF1616: a project without a part can start from a file too (it makes the part). */
  onImport?: () => void
  dialog: StockDialogProps
}): React.JSX.Element {
  const call = useCommand()
  const { settings } = useShell()
  // QoL DF366: a new part starts from the last stock created here (its library stock when it is
  // still in the library, else its size in these units and its material); edits start from the part
  const lastStock = useSettings((st) => st.settings.lastStock)
  const last = edit === undefined && lastStock !== null ? lastStock : undefined
  const lastSize = last !== undefined && last.units === units ? last.size : undefined
  const fallbackName = edit?.partName ?? initialName ?? m.firstPartName(projectName)
  const [partName, setPartName] = useState(fallbackName)
  const [library, setLibrary] = useState<readonly LibraryStock[]>([])
  const [itemId, setItemId] = useState<string | null>(edit?.libraryItemId ?? null)
  const [size, setSize] = useState(() =>
    edit !== undefined
      ? [edit.length, edit.width, edit.thickness]
      : (lastSize ?? DEFAULT_SIZE[units]).map((s) => parseLength(s, units)),
  )
  // bumped when a library stock fills the fields, so the inputs show the new values
  const [fill, setFill] = useState(0)
  // without an edit or a remembered stock: the library's most used material, else birch plywood
  // (DF358, `newStockMaterial`, as the Library's New stock), set when the library first loads
  const [material, setMaterial] = useState(
    edit?.material.name ?? last?.material.name ?? DEFAULT_STOCK_MATERIAL.name,
  )
  const [materialClass, setMaterialClass] = useState<MaterialClass>(
    edit?.material.class ?? last?.material.class ?? DEFAULT_STOCK_MATERIAL.class,
  )
  // DF1532: a round bar's width and thickness are both its diameter
  const [shape, setShape] = useState<StockShape>(edit?.shape ?? 'block')
  const experimental = useSettings((st) => st.settings.experimental)
  const bars = experimental || edit?.shape === 'roundBar'
  const [flatness, setFlatness] = useState<FlatnessChoice>(edit?.flatness ?? FLATNESS_UNKNOWN)
  // every stock item of the library (variants and other shapes too), for the common material
  const allStock = useRef<readonly LibraryItemDTO[]>([])
  // the last library stock is chosen once, when the list first loads
  const preselected = useRef(false)
  // PF2: the part frame. `partSize` null: it follows the stock (a new part: less the margin,
  // outline-margin.ts; an unframed part: the whole stock); `partAt` null while centred
  const [partSize, setPartSize] = useState<readonly [Quantity, Quantity] | null>(
    edit?.frame?.size ?? null,
  )
  const [centred, setCentred] = useState(edit?.frame?.at === undefined)
  const [partAt, setPartAt] = useState<readonly [Quantity, Quantity] | null>(
    edit?.frame?.at ?? null,
  )
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [failures, setFailures] = useState(0)
  const [asking, setAsking] = useState(false)
  const section = useRef<HTMLElement>(null)
  // DF235: the label column fits "Thickness (Z)" beside its drawing and (i) instead of clipping it
  // in the default 9.5 rem (useFieldLabelWidth, as the Plan dock)
  const fitLabels = useFieldLabelWidth()
  const sectionRef = useCallback(
    (el: HTMLElement | null) => {
      section.current = el
      fitLabels(el)
    },
    [fitLabels],
  )
  // re-read when the library changes (the Library window, an agent, our own Save)
  const libraryVersion = useLibraryVersion()

  const reload = async (): Promise<readonly LibraryStock[]> => {
    const r = await call('library.stock.list', {})
    if (!r.ok) return library
    allStock.current = (r.value as { items: LibraryItemDTO[] }).items ?? []
    const items = allStock.current.filter(
      (i): i is LibraryItemDTO & { kind: 'stock' } =>
        i.kind === 'stock' && (bars || i.shape === 'block'),
    ) as LibraryStock[]
    return stockOrder(items)
  }

  const item = itemId === null ? undefined : library.find((i) => i.id === itemId)
  const parentOf = (i: LibraryStock) =>
    i.parentId === undefined ? undefined : library.find((p) => p.id === i.parentId)
  const sizeChanged =
    item !== undefined &&
    (item.shape !== shape || stockBoxOf(item).some((q, i) => !sameSize(size[i] as Quantity, q)))
  const changed = sizeChanged || (item !== undefined && flatness !== flatnessOf(item))

  /** Fills the fields from a library stock (or keeps them for "Not selected"). */
  const choose = (id: string, items: readonly LibraryStock[] = library) => {
    const chosen = id === NONE ? undefined : items.find((i) => i.id === id)
    setItemId(chosen?.id ?? null)
    setError(undefined)
    if (chosen === undefined) return
    setSize((s) =>
      stockBoxOf(chosen).map((q, i) => displayQuantity(q, units) ?? (s[i] as Quantity)),
    )
    setShape(chosen.shape)
    setMaterial(chosen.material.name)
    setMaterialClass(chosen.material.class)
    setFlatness(flatnessOf(chosen))
    setFill((n) => n + 1)
  }

  useEffect(() => {
    let live = true
    void reload().then((items) => {
      if (!live) return
      setLibrary(items)
      if (preselected.current) return
      preselected.current = true
      const id = last?.libraryItemId
      if (id !== undefined && items.some((i) => i.id === id)) choose(id, items)
      else if (edit === undefined && last === undefined) {
        const common = newStockMaterial(
          allStock.current.map((i) => ('material' in i ? { material: i.material } : {})),
        )
        setMaterial(common.name)
        setMaterialClass(common.class)
        setFill((n) => n + 1)
      }
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read on library changes only
  }, [call, libraryVersion])

  const [l, w, t] = size as [Quantity, Quantity, Quantity]
  const round = shape === 'roundBar'
  const summary = round
    ? libraryMessages.stock.barSize(t.source, l.source)
    : m.summary(l.source, w.source, t.source)
  // DF96: "Aluminium 6061-T6 100 × 60 × 20", not "Block 100 × 60 × 20"
  const autoName = () => m.defaultName(m.classes[materialClass], materialClass, material, summary)
  /** DF1132: a library stock with only another flatness keeps its name. */
  const pieceName = () => (item === undefined || sizeChanged ? autoName() : item.name)
  /** The block's values as `library.stock.add` and `design.part.add { stock }` take them. */
  const blockValues = (name: string, notes?: string) => ({
    name,
    ...(notes === undefined ? {} : { notes }),
    shape,
    length: l.source,
    ...(round ? { diameter: t.source } : { width: w.source, thickness: t.source, flatness }),
    material: { name: material.trim() || m.classes[materialClass], class: materialClass },
  })

  // PF2: the part's size and position (mm) as the fields show them
  const L = l.canonical
  const W = w.canonical
  const autoSize: [number, number] = edit === undefined ? newPartSize(L, W, units) : [L, W]
  const sizeMm: [number, number] =
    partSize === null ? autoSize : [partSize[0].canonical, partSize[1].canonical]
  const atMm: [number, number] =
    centred || partAt === null
      ? [(L - sizeMm[0]) / 2, (W - sizeMm[1]) / 2]
      : [partAt[0].canonical, partAt[1].canonical]
  const lengthQ = (mm: number) => parseLength(bareLength(mm, units), units)
  const src = (q: Quantity | undefined, mm: number) => q?.source ?? bareLength(mm, units)
  /** The `frame` of the fields: null when the part is the whole stock. */
  const frameValue = (): { size: [string, string]; at: [string, string] | null } | null => {
    const close = (a: number, b: number) => Math.abs(a - b) < 1e-9
    const whole =
      close(sizeMm[0], L) && close(sizeMm[1], W) && close(atMm[0], 0) && close(atMm[1], 0)
    if (whole) return null
    return {
      size: [src(partSize?.[0], sizeMm[0]), src(partSize?.[1], sizeMm[1])],
      at: centred ? null : [src(partAt?.[0], atMm[0]), src(partAt?.[1], atMm[1])],
    }
  }
  /** Has the frame changed from the edited part's? */
  const frameChanged = (e: StockEdit): boolean => {
    const next = frameValue()
    const prev = e.frame
    if (prev === undefined) return next !== null
    if (next === null) return true
    const mm = (v: string) => parseLength(v, units).canonical
    const same = (a: readonly [Quantity, Quantity], b: readonly [string, string]) =>
      Math.abs(a[0].canonical - mm(b[0])) < 1e-9 && Math.abs(a[1].canonical - mm(b[1])) < 1e-9
    if (!same(prev.size, next.size)) return true
    if (prev.at === undefined || next.at === null)
      return (prev.at === undefined) !== (next.at === null)
    return !same(prev.at, next.at)
  }

  const failed = (e: AppErrorData) => {
    setError(e)
    setFailures((n) => n + 1)
  }

  const create = async () => {
    setBusy(true)
    setError(undefined)
    const name = partName.trim() || fallbackName
    const frame = frameValue()
    const r = await call('design.part.add', {
      ...(item !== undefined && !changed
        ? { name, stockLibraryItemId: item.id }
        : { name, stock: blockValues(pieceName()) }),
      // PF2: the part frame (a new part starts inside a margin); none = the whole stock
      ...(frame === null
        ? {}
        : { frame: { size: frame.size, ...(frame.at === null ? {} : { at: frame.at }) } }),
    })
    setBusy(false)
    if (!r.ok) return failed(r.error)
    // (a round bar is not the next part's start value while it is experimental)
    if (!round)
      settings.getState().update({
        lastStock: {
          ...(item !== undefined && !sizeChanged ? { libraryItemId: item.id } : {}),
          units,
          size: [l.source, w.source, t.source],
          material: { name: material.trim() || m.classes[materialClass], class: materialClass },
        },
      })
    onCreated?.((r.value as { partId: string }).partId)
  }

  /** DF95: the part's stock (and name) in one `design.part.update`, so one undo step. */
  const update = async (e: StockEdit) => {
    const name = partName.trim() || e.partName
    const same =
      itemId === (e.libraryItemId ?? null) &&
      shape === e.shape &&
      [e.length, e.width, e.thickness].every((q, i) => sameSize(size[i] as Quantity, q.toDTO())) &&
      material === e.material.name &&
      materialClass === e.material.class
    const args = {
      ...(name === e.partName ? {} : { name }),
      ...(same
        ? // DF1132: the flatness alone: the same plate, with its name and library link
          flatness === e.flatness
          ? {}
          : { stock: { flatness } }
        : item !== undefined && !changed
          ? { stockLibraryItemId: item.id }
          : { stock: blockValues(pieceName()) }),
      // PF2: the frame only when it changed (a locked one is never sent)
      ...(e.frameLocked !== true && frameChanged(e) ? { frame: frameValue() } : {}),
    }
    if (Object.keys(args).length === 0) return onUpdated?.()
    setBusy(true)
    setError(undefined)
    const r = await call('design.part.update', { partId: e.partId, ...args })
    setBusy(false)
    if (!r.ok) return failed(r.error)
    onUpdated?.()
  }

  /** Saves to the library: add (no stock chosen, or a variant) or update the chosen one. */
  const save = async (how: 'add' | 'update' | 'variant') => {
    setAsking(false)
    setBusy(true)
    setError(undefined)
    const root = item === undefined ? undefined : (parentOf(item) ?? item)
    const r =
      how === 'update' && item !== undefined
        ? await call('library.stock.update', {
            id: item.id,
            revision: item.revision,
            // DF1531: the form is the item's; the dialog does not show it
            values: {
              ...blockValues(item.name, item.notes),
              ...(item.form === undefined || item.shape !== shape ? {} : { form: item.form }),
            },
            units,
          })
        : await call('library.stock.add', {
            values: blockValues(
              how === 'variant' && root !== undefined
                ? m.variantName(root.name, summary)
                : autoName(),
            ),
            units, // bare numbers as the fields read them (library.md#command-input)
            ...(how === 'variant' && root !== undefined ? { parentId: root.id } : {}),
          })
    if (!r.ok) {
      setBusy(false)
      return failed(r.error)
    }
    const saved = r.value as LibraryStock
    const items = await reload()
    setLibrary(items)
    setBusy(false)
    choose(saved.id, items)
  }

  // after a failed Create or Save, focus the first field it marked (ui.md#errors)
  useEffect(() => {
    if (failures > 0) section.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [failures])

  // a failed command shows its issues at the size fields (ui.md#errors), the rest above Create
  const issues = (error?.issues ?? []).map((i) =>
    i.path[0] === 'stock' ? { ...i, path: i.path.slice(1) } : i,
  )
  const rest =
    error === undefined
      ? undefined
      : issues.length === 0
        ? error
        : (() => {
            const left = unmatchedIssues(issues, [...SIZE_FIELDS, 'diameter', ...FRAME_FIELDS])
            return left.length > 0 ? { ...error, issues: left } : undefined
          })()
  const sizeField = (
    i: 0 | 1 | 2,
    label: string,
    field: (typeof SIZE_FIELDS)[number] | 'diameter' = SIZE_FIELDS[i],
  ) => (
    <QuantityInput
      key={`${field}-${fill}`}
      label={label}
      kind="length"
      defaultUnit={defaultUnit('length', units)}
      value={size[i]}
      stepKind={i === 2 ? 'depth' : 'xy'}
      illustration={<FieldIcon name={SIZE_ICONS[i]} />}
      info={m.tips[field]}
      messages={issueMessages(issues, field)}
      onCommit={(q) => {
        setSize((s) => s.map((v, j) => (j === i || (field === 'diameter' && j > 0) ? q : v)))
        // the edited field's issue is stale now; the others stay until the next Create
        setError((e) => {
          if (e === undefined || e.issues.length === 0) return e
          const left = e.issues.filter(
            (x) =>
              issuesAt([{ ...x, path: x.path.slice(x.path[0] === 'stock' ? 1 : 0) }], field)
                .length === 0,
          )
          return left.length === 0 ? undefined : { ...e, issues: left }
        })
      }}
    />
  )

  // PF2: the Part group's fields; a part with cut operations keeps its frame (`frameCut`)
  const frameLocked = edit?.frameLocked === true
  const lockNote = frameLocked
    ? [{ id: 'frameLocked', severity: 'note' as const, text: mp.locked }]
    : []
  /** Drops the stale issues of a field just edited. */
  const clearIssues = (path: string) =>
    setError((e) => {
      if (e === undefined || e.issues.length === 0) return e
      const left = e.issues.filter((x) => issuesAt([x], path).length === 0)
      return left.length === 0 ? undefined : { ...e, issues: left }
    })
  const frameField = (i: 0 | 1) => (
    <QuantityInput
      // a size that follows the stock shows its new value when the stock changes
      key={`part-${i}-${partSize === null ? `${L}x${W}` : 'set'}`}
      label={i === 0 ? mp.length : mp.width}
      kind="length"
      defaultUnit={defaultUnit('length', units)}
      value={partSize?.[i] ?? lengthQ(sizeMm[i]!)}
      stepKind="xy"
      illustration={<FieldIcon name={i === 0 ? 'stock-length' : 'stock-width'} />}
      info={i === 0 ? mp.tips.length : mp.tips.width}
      readOnly={frameLocked}
      messages={[...issueMessages(issues, FRAME_FIELDS[i]), ...(i === 0 ? lockNote : [])]}
      onCommit={(q) => {
        const both = partSize ?? [lengthQ(sizeMm[0]), lengthQ(sizeMm[1])]
        setPartSize(i === 0 ? [q, both[1]] : [both[0], q])
        clearIssues(FRAME_FIELDS[i])
      }}
    />
  )
  const cornerField = (i: 0 | 1) => (
    <QuantityInput
      key={`corner-${i}`}
      label={i === 0 ? mp.cornerX : mp.cornerY}
      kind="length"
      defaultUnit={defaultUnit('length', units)}
      value={partAt?.[i] ?? lengthQ(atMm[i]!)}
      stepKind="xy"
      info={mp.tips.corner}
      readOnly={frameLocked}
      messages={issueMessages(issues, FRAME_FIELDS[2 + i]!)}
      onCommit={(q) => {
        const both = partAt ?? [lengthQ(atMm[0]), lengthQ(atMm[1])]
        setPartAt(i === 0 ? [q, both[1]] : [both[0], q])
        clearIssues(FRAME_FIELDS[2 + i]!)
      }}
    />
  )

  const options: SelectOption<string>[] = [
    { value: NONE, label: m.notSelected },
    ...library.map((i) => {
      const parent = parentOf(i)
      return {
        value: i.id,
        label: i.name,
        ...(parent === undefined ? {} : { description: m.variantOf(parent.name) }),
      }
    }),
  ]
  const locked = item !== undefined
  // DF229 HL6: unchanged keeps the button focusable (aria-disabled), so its tooltip says why
  const unchanged = item !== undefined && !changed

  // the dialog's outcome in its footer: Cancel, then the primary Create part at the end edge
  const footer = (
    <>
      {onImport === undefined ? null : (
        <Button className={styles['footerStart']} icon={<Icon name="import" />} onClick={onImport}>
          {importMessages.importShort}
        </Button>
      )}
      <DialogClose>
        <Button>{designMessages.setup.cancel}</Button>
      </DialogClose>
      <Button
        variant="primary"
        onClick={() => {
          // UXD-06: never the last valid value in place of what was typed
          if (focusUnread(section.current)) return
          void (edit !== undefined ? update(edit) : create())
        }}
        icon={<Icon name="stock" />}
        disabled={busy}
      >
        {edit !== undefined ? m.update : m.create}
      </Button>
    </>
  )

  return (
    <Dialog {...dialog} footer={footer}>
      {/* not a <form>: Enter in a field commits that field (QuantityInput), it does not submit; local
        form state, so Enter never applies (apply.md#keyboard) */}
      <ApplyScope onApply={null}>
        <section
          ref={sectionRef}
          className={styles['setup']}
          aria-label={edit !== undefined ? m.editTitle : m.setupTitle}
        >
          <Field label={m.partName}>
            <FieldInput
              face="text"
              value={partName}
              onChange={(e) => setPartName(e.target.value)}
            />
          </Field>
          {/* an empty library has nothing to choose: disabled with the way to fill it (DF48) */}
          <Field
            label={m.fromLibrary}
            info={m.tips.fromLibrary}
            readOnly={library.length === 0}
            messages={
              library.length === 0
                ? [{ id: 'libraryEmpty', severity: 'note', text: m.libraryEmpty }]
                : []
            }
          >
            <Select
              options={options}
              value={item?.id ?? NONE}
              disabled={library.length === 0}
              onValueChange={(id) => choose(id)}
            />
          </Field>
          <InspectorGroup title={libraryMessages.window.groups.size}>
            {bars ? (
              <ShapeField
                value={shape}
                messages={issueMessages(issues, 'shape')}
                onChange={(next) => {
                  setShape(next)
                  // the bar takes the block's thickness as its diameter
                  if (next === 'roundBar') setSize(([a, , c]) => [a!, c!, c!])
                  setFlatness(FLATNESS_UNKNOWN)
                  setFill((n) => n + 1)
                }}
              />
            ) : null}
            {sizeField(0, m.length)}
            {round ? (
              sizeField(2, libraryMessages.stock.diameter, 'diameter')
            ) : (
              <>
                {sizeField(1, m.width)}
                {sizeField(2, m.thickness)}
                <FlatnessField value={flatness} units={units} onChange={setFlatness} />
              </>
            )}
          </InspectorGroup>
          <InspectorGroup title={libraryMessages.window.groups.material}>
            <Field
              label={m.materialName}
              info={m.tips.materialName}
              readOnly={locked}
              messages={
                locked ? [{ id: 'materialLocked', severity: 'note', text: m.materialLocked }] : []
              }
            >
              <FieldInput
                value={material}
                readOnly={locked}
                onChange={(e) => setMaterial(e.target.value)}
              />
            </Field>
            <Field label={m.materialClass} info={m.tips.materialClass} readOnly={locked}>
              <Select<MaterialClass>
                options={MATERIAL_CLASSES.map((c) => ({ value: c, label: m.classes[c] }))}
                value={materialClass}
                disabled={locked}
                onValueChange={setMaterialClass}
              />
            </Field>
          </InspectorGroup>
          {/* PF2: the part frame on the stock */}
          <InspectorGroup title={mp.group}>
            {frameField(0)}
            {frameField(1)}
            <Field label={mp.position} kind="toggle" info={mp.tips.position} readOnly={frameLocked}>
              <SegmentedControl<'centred' | 'corner'>
                label={mp.position}
                options={(['centred', 'corner'] as const).map((v) => ({
                  value: v,
                  label: mp.positions[v],
                }))}
                value={centred ? 'centred' : 'corner'}
                disabled={frameLocked}
                onValueChange={(v) => {
                  if ((v === 'centred') === centred) return
                  // At corner starts where the centred part is
                  if (v === 'corner' && partAt === null)
                    setPartAt([lengthQ(atMm[0]), lengthQ(atMm[1])])
                  setCentred(v === 'centred')
                }}
              />
            </Field>
            {centred ? null : (
              <>
                {cornerField(0)}
                {cornerField(1)}
              </>
            )}
          </InspectorGroup>
          {/* the two library actions in one row, each with its own icon (DF48) */}
          <div className={styles['setupButtons']}>
            <LibraryLink
              target={{ kind: 'stock', ...(itemId === null ? {} : { itemId }) }}
              label={libraryMessages.links.open}
              variant="default"
            />
            <Tooltip
              content={m.saveToLibrary}
              line={unchanged ? m.controlTips.saveUnchanged : undefined}
            >
              <Button
                size="sm"
                icon={<Icon name="save" />}
                disabled={busy}
                aria-disabled={unchanged || undefined}
                onClick={() => {
                  if (unchanged || focusUnread(section.current)) return
                  if (item !== undefined) setAsking(true)
                  else void save('add')
                }}
              >
                {m.saveToLibrary}
              </Button>
            </Tooltip>
          </div>
          {/* DF95: what a changed stock does to the operations */}
          {edit !== undefined ? <p className={styles['setupEmpty']}>{m.editNote}</p> : null}
          {edit?.sharedWith !== undefined ? (
            <p className={styles['setupEmpty']} data-shared-stock="">
              {designMessages.parts.sharedNote(edit.sharedWith.join(', '))}
            </p>
          ) : null}
          {rest !== undefined ? <ErrorMessage error={rest} {...refusalWords(rest)} /> : null}
        </section>
        {item !== undefined ? (
          <Dialog
            title={m.saveTitle}
            description={m.saveDescription(item.name)}
            open={asking}
            onOpenChange={setAsking}
            footer={
              <>
                <DialogClose>
                  <Button>{libraryMessages.cancel}</Button>
                </DialogClose>
                <Button onClick={() => void save('update')}>{m.updateStock}</Button>
                <Button
                  variant="primary"
                  icon={<Icon name="add" />}
                  onClick={() => void save('variant')}
                >
                  {m.saveVariant}
                </Button>
              </>
            }
          />
        ) : null}
      </ApplyScope>
    </Dialog>
  )
}
