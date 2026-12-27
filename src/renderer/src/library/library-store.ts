// State of the Library window (Zustand, per window): the tab, each kind's listing, the selected
// item and its local draft (L3: Save sends one `library.<kind>.add` / `.update` with the read
// revision, Revert drops it), the leave prompt that guards switching away from a draft, the close
// request from main, a stale revision (`command.conflict`, or a write by someone else to the item
// being edited) with Reload / Overwrite, and the unit system (L5). The window calls the app-scope
// library commands like agents do; main pushes library writes (`onChanged`) and the context.
// Doc: docs/conventions/ui-library-window.md#decisions-assumed, #behaviour-with-projects
import { createStore, type StoreApi } from 'zustand/vanilla'
import type { LibraryTabKind } from '../../../core/library/item'
import { isBuiltinWorkholding } from '../../../core/library/workholding-builtins'
import { WORKHOLDING_TYPES, type WorkholdingType } from '../../../core/library/workholding.dto'
import type { LibraryChange } from '../../../core/library/library'
import type { LibraryItemApiDTO } from '../../../core/library/tool-api'
import type { UnitSystem } from '../../../core/project/document'
import { starterTools } from '../../../core/library/starter-tools'
import type { AppErrorData } from '../../../shared/errors/app-error'
import type {
  CallReply,
  LibraryCloseRequest,
  LibraryContext,
  PreloadApi,
} from '../../../shared/preload-api'
import { libraryMessages } from '../messages/library'
import type { SettingsStore } from '../state/settings'
import {
  commandInput,
  newStockMaterial,
  copyName,
  defaultStockValues,
  defaultValues,
  draftIssues,
  itemValues,
  suggestedName,
  uniqueName,
  type DraftValues,
  type StockDraft,
  type WorkholdingDraft,
} from './form'
import { asWorkholding, isBuiltIn } from './workholding-view'

export const KINDS: readonly LibraryTabKind[] = ['machine', 'tool', 'stock', 'workholding']

export interface Listing {
  readonly items: readonly LibraryItemApiDTO[]
  readonly errors: readonly { id: string; name?: string; code: string; message: string }[]
  readonly loaded: boolean
}

export interface Draft {
  readonly kind: LibraryTabKind
  /** null: a new item, not in the library yet. */
  readonly id: string | null
  readonly revision: number | null
  readonly values: DraftValues
  /** The stored values (unchanged = not dirty); null for a new item. */
  readonly base: DraftValues | null
  /** A new tool's empty name means the suggested one ("Flat 6"). */
  readonly autoName: boolean
  /** A stock variant's parent (DF13): kept by updates, sent with the add of a new variant. */
  readonly parentId?: string | undefined
}

export type Conflict = 'stale' | 'removed'

/** Selected row of a kind: an item id, or `NEW` while a new item is drafted. */
export const NEW = '\u0000new'

export interface LibraryState {
  readonly tab: LibraryTabKind
  readonly lists: Readonly<Record<LibraryTabKind, Listing>>
  readonly selected: Readonly<Record<LibraryTabKind, string | null>>
  readonly draft: Draft | null
  readonly saving: boolean
  /** The last failed save or remove (issues show at their field). */
  readonly error: AppErrorData | undefined
  /** Bumped on each failed save: the editor focuses the first invalid field. */
  readonly failures: number
  readonly conflict: Conflict | null
  readonly search: string
  readonly context: LibraryContext
  /** The mm / in control's choice; null follows the project, else the setting (L5). */
  readonly unitsOverride: UnitSystem | null
  /** Switching away from a draft: Save / Discard / Cancel, then `next`. */
  readonly prompt: { readonly name: string; readonly next: () => void } | null
  readonly closeRequest: LibraryCloseRequest | null
  /** The remove confirmation is open. */
  readonly removing: boolean
  /** The tool form's Details group is open (DF1): kept across items and tabs in this window. */
  readonly toolDetailsOpen: boolean
  /**
   * DF354: the fields holding a typed value that does not read (never committed to the draft):
   * the draft counts as unsaved, Save refuses, Revert clears them.
   */
  readonly invalidFields: ReadonlySet<string>
  /** Bumped when an item is shown again (Revert, select): the form remounts, typed text dropped. */
  readonly formKey: number
}

export interface LibraryActions {
  start(): () => void
  units(): UnitSystem
  setUnits(units: UnitSystem): void
  setSearch(search: string): void
  setTab(tab: LibraryTabKind): void
  select(kind: LibraryTabKind, id: string): void
  /** A new item of the kind (the tab's); a workholding device of `type` (default toe clamp). */
  newItem(kind?: LibraryTabKind, type?: WorkholdingType): void
  duplicate(): void
  /** A new stock variant of the selected stock (or a sibling of the selected variant), DF13. */
  newVariant(): void
  edit(values: DraftValues, opts?: { nameTyped?: boolean }): void
  revert(): void
  save(): Promise<boolean>
  reload(): Promise<void>
  overwrite(): Promise<boolean>
  setRemoving(open: boolean): void
  setToolDetailsOpen(open: boolean): void
  /**
   * The selected built-in workholding device becomes its type's default: the user items of the
   * type drop their `default` flag (the built-in itself is never written, WL3).
   */
  makeBuiltinDefault(): Promise<void>
  remove(): Promise<void>
  promptSave(): Promise<void>
  promptDiscard(): void
  promptCancel(): void
  closeSave(): Promise<void>
  closeDiscard(): void
  closeCancel(): void
  isDirty(): boolean
  /** DF354: a field's typed value stopped or started reading. */
  setFieldInvalid(field: string, invalid: boolean): void
  /**
   * DF358: the empty Tools list's "Add starter tools" (DF310's set in the window's units), then
   * the first is selected; false when an add failed (its error shown).
   */
  addStarterTools(): Promise<boolean>
  draftName(): string
  /** The names of the draft kind's other items (all of them for a new item; DF47). */
  otherNames(): readonly string[]
  /** The item list's rows: the kind's items, filtered by the search. */
  load(kind: LibraryTabKind): Promise<void>
}

export type LibraryStore = StoreApi<LibraryState & LibraryActions>

const EMPTY: Listing = { items: [], errors: [], loaded: false }

/**
 * The list order: by name; workholding grouped by device type (WORKHOLDING_TYPES order), the
 * built-ins after the user's items of their type (in their list order, WL3).
 */
function listOrder(items: readonly LibraryItemApiDTO[]): LibraryItemApiDTO[] {
  const typeAt = (i: LibraryItemApiDTO) => {
    const w = asWorkholding(i)
    return w === undefined ? 0 : WORKHOLDING_TYPES.indexOf((w as WorkholdingDraft).type)
  }
  const byName = [...items].sort((a, b) => a.name.localeCompare(b.name))
  const builtins = items.filter(isBuiltIn)
  return byName.sort(
    (a, b) =>
      typeAt(a) - typeAt(b) ||
      Number(isBuiltIn(a)) - Number(isBuiltIn(b)) ||
      (isBuiltIn(a) ? builtins.indexOf(a) - builtins.indexOf(b) : 0),
  )
}

/** Order-independent equality of plain values (undefined fields count as absent). */
export function sameValues(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm)
    if (v !== null && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v)
          .filter(([, x]) => x !== undefined)
          .sort(([x], [y]) => (x < y ? -1 : 1))
          .map(([k, x]) => [k, norm(x)]),
      )
    return v
  }
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b))
}

function draftOf(item: LibraryItemApiDTO): Draft {
  const values = itemValues(item) as DraftValues
  return {
    kind: item.kind as LibraryTabKind, // the window lists its tab kinds only
    id: item.id,
    revision: item.revision,
    values,
    base: values,
    autoName: false,
    parentId: item.parentId,
  }
}

const reply = <T>(r: CallReply): T | undefined => (r.ok ? (r.value as T) : undefined)

export function createLibraryStore(deps: {
  bridge: PreloadApi
  settings: SettingsStore
}): LibraryStore {
  const { bridge, settings } = deps
  const call = (name: string, args: object) => bridge.call(name, args)

  return createStore<LibraryState & LibraryActions>()((set, get) => {
    const report = () => {
      const s = get()
      bridge.library.report({ draft: s.isDirty() ? s.draftName() : null, tab: s.tab })
    }
    const patch = (p: Partial<LibraryState>) => {
      set(p)
      report()
    }
    /** Runs `next` now, or after the user saved or discarded the draft. */
    const guard = (next: () => void) => {
      if (!get().isDirty()) return next()
      set({ prompt: { name: get().draftName(), next } })
    }
    const itemOf = (kind: LibraryTabKind, id: string | null) =>
      id === null ? undefined : get().lists[kind].items.find((i) => i.id === id)

    const showItem = (kind: LibraryTabKind, id: string | null) => {
      const item = itemOf(kind, id)
      patch({
        tab: kind,
        selected: { ...get().selected, [kind]: id },
        draft: item === undefined ? null : draftOf(item),
        error: undefined,
        conflict: null,
        invalidFields: new Set(),
        formKey: get().formKey + 1,
      })
    }

    /** Applies a context's target (an "Edit in library" link): tab and item. */
    const follow = (context: LibraryContext, previous: LibraryContext | null) => {
      const t = context.target
      if (t === null || t.seq === previous?.target?.seq) return
      // opened again from a window: its project's unit system applies (L5)
      set({ unitsOverride: null })
      const kind = t.kind ?? get().tab
      guard(() => {
        if (t.itemId !== undefined) {
          void get()
            .load(kind)
            .then(() => showItem(kind, t.itemId!))
        } else if (kind !== get().tab) showItem(kind, get().selected[kind])
      })
    }

    /** `get` / `list` args: workholding built-ins come in the window's unit system (WL1). */
    const unitsArg = (kind: LibraryTabKind) =>
      kind === 'workholding' ? { units: get().units() } : {}

    /** The window's unit system changed: built-ins are listed (and a clean one shown) in it. */
    const unitsChanged = async () => {
      await get().load('workholding')
      const d = get().draft
      if (
        d?.kind === 'workholding' &&
        d.id !== null &&
        isBuiltinWorkholding(d.id) &&
        !get().isDirty()
      )
        showItem('workholding', d.id)
    }

    /**
     * One default per type (Q135): after a user item was marked default, the other user items of
     * its type drop the flag, so the switch shows what Add and Arrange use (WL3). `keep` stays.
     */
    const clearDefaults = async (type: WorkholdingType, keep: string | null) => {
      const others = get().lists.workholding.items.filter((i) => {
        const w = asWorkholding(i) as (WorkholdingDraft & { id: string }) | undefined
        return w !== undefined && !isBuiltIn(i) && i.id !== keep && w.type === type && w.default
      })
      for (const o of others) {
        const base = itemValues(o) as WorkholdingDraft
        const { default: _default, ...values } = base
        const input = commandInput(values, { units: get().units(), base })
        await call('library.workholding.update', { ...input, id: o.id, revision: o.revision })
      }
      if (others.length > 0) await get().load('workholding')
    }

    const onChange = (change: LibraryChange) => {
      // PW12: cutting presets have no tab here (Plan's Presets tab lists them)
      if (change.kind === 'cuttingPreset') return
      const kind = change.kind
      void get().load(kind)
      const s = get()
      if (s.saving || s.draft === null || s.draft.id !== change.id) return
      if (change.change === 'updated' && change.revision === s.draft.revision) return
      if (!s.isDirty()) {
        if (change.change === 'removed') showItem(kind, null)
        else void refreshDraft(kind, change.id)
        return
      }
      set({ conflict: change.change === 'removed' ? 'removed' : 'stale' })
    }

    const refreshDraft = async (kind: LibraryTabKind, id: string) => {
      const item = reply<LibraryItemApiDTO>(
        await call(`library.${kind}.get`, { id, ...unitsArg(kind) }),
      )
      if (item !== undefined && get().draft?.id === id && !get().isDirty())
        set({ draft: draftOf(item) })
    }

    /** Sends the draft (add, or update on `revision`); the result becomes the clean draft. */
    const send = async (revision: number | null): Promise<boolean> => {
      const d = get().draft
      if (d === null) return true
      const issues = draftIssues(d.values, d.autoName)
      // DF354: a field still holding text that does not read: its error is in place already
      if (get().invalidFields.size > 0) {
        set((s) => ({ failures: s.failures + 1 }))
        return false
      }
      if (issues.length > 0) {
        set((s) => ({
          error: {
            code: 'input.malformed',
            message: libraryMessages.saveFailed,
            issues,
            frames: [],
          },
          failures: s.failures + 1,
        }))
        return false
      }
      const input = commandInput(d.values, {
        units: get().units(),
        base: d.base ?? undefined,
        autoName: d.autoName,
        taken: get().otherNames(),
      })
      set({ saving: true, error: undefined })
      const r =
        d.id === null
          ? await call(`library.${d.kind}.add`, {
              ...input,
              ...(d.parentId === undefined ? {} : { parentId: d.parentId }),
            })
          : await call(`library.${d.kind}.update`, { ...input, id: d.id, revision })
      set({ saving: false })
      if (!r.ok) {
        if (r.error.code === 'command.conflict') set({ conflict: 'stale' })
        else set((s) => ({ error: r.error, failures: s.failures + 1 }))
        return false
      }
      const item = r.value as LibraryItemApiDTO
      // DF254: the saved item joins the list, takes the selection and becomes the clean draft in
      // one update, before any list refresh: a refresh (this save's, or main's change push) that
      // lands first would otherwise list the saved row beside the still-selected Unsaved row
      const listing = get().lists[d.kind]
      patch({
        lists: {
          ...get().lists,
          [d.kind]: {
            ...listing,
            items: listOrder([...listing.items.filter((i) => i.id !== item.id), item]),
          },
        },
        draft: draftOf(item),
        selected: { ...get().selected, [d.kind]: item.id },
        conflict: null,
        error: undefined,
      })
      await get().load(d.kind)
      const saved = asWorkholding(item) as WorkholdingDraft | undefined
      if (saved?.default === true) await clearDefaults(saved.type, item.id)
      return true
    }

    return {
      tab: 'tool',
      lists: { machine: EMPTY, tool: EMPTY, stock: EMPTY, workholding: EMPTY },
      selected: { machine: null, tool: null, stock: null, workholding: null },
      draft: null,
      saving: false,
      error: undefined,
      failures: 0,
      conflict: null,
      search: '',
      context: { project: null, target: null, tab: 'tool' },
      unitsOverride: null,
      prompt: null,
      closeRequest: null,
      removing: false,
      toolDetailsOpen: false,
      invalidFields: new Set(),
      formKey: 0,
      setToolDetailsOpen: (toolDetailsOpen) => set({ toolDetailsOpen }),

      async makeBuiltinDefault() {
        const d = get().draft
        if (d === null || d.values.kind !== 'workholding' || d.id === null) return
        if (!isBuiltinWorkholding(d.id)) return
        await clearDefaults(d.values.type, null)
      },

      start() {
        let live = true
        const stops = [
          bridge.library.onChanged(onChange),
          bridge.library.onContext((context) => {
            const previous = get().context
            const units = get().units()
            set({ context })
            if (get().units() !== units) void unitsChanged()
            follow(context, previous)
          }),
          bridge.library.onCloseRequest((closeRequest) => set({ closeRequest })),
        ]
        void Promise.all(KINDS.map((k) => get().load(k))).then(async () => {
          const context = await bridge.library.context()
          if (!live) return
          const units = get().units()
          set({ context, tab: context.target?.kind ?? context.tab })
          // the built-ins' value set follows the project's unit system (WL1)
          if (get().units() !== units) await get().load('workholding')
          follow(context, null)
          const tab = get().tab
          if (get().selected[tab] === null) {
            const first = get().lists[tab].items[0]
            if (first !== undefined) showItem(tab, first.id)
          }
          report()
        })
        return () => {
          live = false
          for (const stop of stops) stop()
        }
      },

      async load(kind) {
        const r = reply<{ items: LibraryItemApiDTO[]; errors: Listing['errors'] }>(
          await call(`library.${kind}.list`, unitsArg(kind)),
        )
        if (r === undefined) return
        // by name, as the list sorts by default: the first item is the first row
        const items = listOrder(r.items)
        set({ lists: { ...get().lists, [kind]: { items, errors: r.errors, loaded: true } } })
      },

      units() {
        const s = get()
        return (
          s.unitsOverride ??
          s.context.project?.unitSystem ??
          settings.getState().settings.libraryUnits
        )
      },
      setUnits(units) {
        const before = get().units()
        set({ unitsOverride: units })
        settings.getState().update({ libraryUnits: units })
        if (units !== before) void unitsChanged()
      },
      setSearch: (search) => set({ search }),

      setTab(tab) {
        if (tab === get().tab) return
        guard(() => {
          const s = get()
          const id = s.selected[tab] ?? s.lists[tab].items[0]?.id ?? null
          showItem(tab, id === NEW ? null : id)
        })
      },

      select(kind, id) {
        const s = get()
        if (s.tab === kind && s.selected[kind] === id && s.draft !== null) return
        guard(() => showItem(kind, id))
      },

      newItem(kind, type) {
        const k = kind ?? get().tab
        guard(() => {
          // DF358: a new stock follows the library's most used material, else birch plywood
          const values =
            k === 'stock'
              ? defaultStockValues(
                  get().units(),
                  newStockMaterial(
                    get().lists.stock.items as readonly { material?: StockDraft['material'] }[],
                  ),
                )
              : defaultValues(k, get().units(), type)
          // a default name never repeats another item's (a tool's and a stock's follows its fields; DF47, DF1530)
          const taken = get().lists[k].items.map((i) => i.name)
          const isAuto = suggestedName(values) !== undefined
          patch({
            tab: k,
            selected: { ...get().selected, [k]: NEW },
            draft: {
              kind: k,
              id: null,
              revision: null,
              values: isAuto ? values : { ...values, name: uniqueName(values.name, taken) },
              base: null,
              autoName: isAuto,
            },
            error: undefined,
            conflict: null,
          })
        })
      },

      duplicate() {
        const d = get().draft
        if (d === null) return
        guard(() => {
          const taken = get().lists[d.kind].items.map((i) => i.name)
          const values = { ...d.values, name: copyName(get().draftName(), taken) } as DraftValues
          // a copy is never the default: the original keeps it (WL3)
          if (values.kind === 'workholding') delete (values as { default?: boolean }).default
          patch({
            selected: { ...get().selected, [d.kind]: NEW },
            // a duplicated variant stays under the same parent
            draft: {
              kind: d.kind,
              id: null,
              revision: null,
              values,
              base: null,
              autoName: false,
              parentId: d.parentId,
            },
            error: undefined,
            conflict: null,
          })
        })
      },

      newVariant() {
        const d = get().draft
        if (d === null || d.kind !== 'stock' || d.id === null) return
        const root = d.parentId ?? d.id
        const rootName = get().lists.stock.items.find((i) => i.id === root)?.name ?? d.values.name
        guard(() => {
          const taken = get().lists.stock.items.map((i) => i.name)
          const name = uniqueName(libraryMessages.window.variantName(rootName), taken)
          const values = { ...d.values, name }
          patch({
            selected: { ...get().selected, stock: NEW },
            draft: {
              kind: 'stock',
              id: null,
              revision: null,
              values: values as DraftValues,
              base: null,
              autoName: false,
              parentId: root,
            },
            error: undefined,
            conflict: null,
          })
        })
      },

      edit(values, opts) {
        const d = get().draft
        if (d === null) return
        const wasDirty = get().isDirty()
        set({
          draft: { ...d, values, autoName: d.autoName && opts?.nameTyped !== true },
          error: undefined,
        })
        if (wasDirty !== get().isDirty()) report()
      },

      revert() {
        const d = get().draft
        if (d === null) return
        if (d.id === null) {
          const first = get().lists[d.kind].items[0]
          showItem(d.kind, first?.id ?? null)
        } else showItem(d.kind, d.id)
      },

      save: () => send(get().draft?.revision ?? null),

      async reload() {
        const d = get().draft
        if (d === null || d.id === null) return
        await get().load(d.kind)
        showItem(d.kind, itemOf(d.kind, d.id) === undefined ? null : d.id)
      },

      async overwrite() {
        const d = get().draft
        if (d === null) return false
        if (get().conflict === 'removed' || d.id === null) {
          // the item is gone: save the draft as a new item (its parent may be gone too)
          const parentId =
            d.parentId !== undefined && get().lists.stock.items.some((i) => i.id === d.parentId)
              ? d.parentId
              : undefined
          set({ draft: { ...d, id: null, revision: null, base: null, parentId }, conflict: null })
          return send(null)
        }
        const current = reply<LibraryItemApiDTO>(await call(`library.${d.kind}.get`, { id: d.id }))
        if (current === undefined) {
          set({ conflict: 'removed' })
          return false
        }
        set({ draft: { ...d, revision: current.revision }, conflict: null })
        return send(current.revision)
      },

      setRemoving: (removing) => set({ removing }),

      async remove() {
        const d = get().draft
        if (d === null || d.id === null) return
        const r = await call(`library.${d.kind}.remove`, {
          id: d.id,
          revision: d.revision,
          confirm: true,
        })
        set({ removing: false })
        if (!r.ok) {
          set((s) => ({ error: r.error, failures: s.failures + 1 }))
          return
        }
        await get().load(d.kind)
        const first = get().lists[d.kind].items[0]
        showItem(d.kind, first?.id ?? null)
      },

      async promptSave() {
        const p = get().prompt
        if (p === null) return
        set({ prompt: null })
        if (await get().save()) p.next()
      },
      promptDiscard() {
        const p = get().prompt
        if (p === null) return
        set({ prompt: null, draft: null })
        report()
        p.next()
      },
      promptCancel: () => set({ prompt: null }),

      async closeSave() {
        const r = get().closeRequest
        if (r === null) return
        set({ closeRequest: null })
        if (await get().save()) void bridge.library.close(r.quit)
      },
      closeDiscard() {
        const r = get().closeRequest
        if (r === null) return
        set({ closeRequest: null, draft: null })
        report()
        void bridge.library.close(r.quit)
      },
      closeCancel: () => set({ closeRequest: null }),

      isDirty() {
        const d = get().draft
        return (
          d !== null &&
          (d.id === null || get().invalidFields.size > 0 || !sameValues(d.values, d.base))
        )
      },

      async addStarterTools() {
        const units = get().units()
        for (const t of starterTools(units)) {
          const r = await call('library.tool.add', { values: t.values, units })
          if (!r.ok) {
            set((s) => ({ error: r.error, failures: s.failures + 1 }))
            await get().load('tool')
            return false
          }
        }
        await get().load('tool')
        const first = get().lists.tool.items[0]
        if (first !== undefined && get().draft === null) showItem('tool', first.id)
        return true
      },

      setFieldInvalid(field, invalid) {
        const now = get().invalidFields
        if (now.has(field) === invalid) return
        const next = new Set(now)
        if (invalid) next.add(field)
        else next.delete(field)
        patch({ invalidFields: next })
      },

      draftName() {
        const d = get().draft
        if (d === null) return ''
        const name = d.values.name.trim()
        if (name !== '') return name
        const auto = d.autoName ? suggestedName(d.values, get().otherNames()) : undefined
        return auto ?? libraryMessages.window.newRow(d.kind)
      },

      otherNames() {
        const d = get().draft
        if (d === null) return []
        return get()
          .lists[d.kind].items.filter((i) => i.id !== d.id)
          .map((i) => i.name)
      },
    }
  })
}
