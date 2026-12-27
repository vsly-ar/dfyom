/**
 * `Library`: the app's view of the library folder over a `LibraryStorage` port.
 * Doc: docs/architecture/library.md#storage
 *
 * Holds the loaded items in memory so queries and the snapshot check (`lookup`) are synchronous;
 * writes go through the port at once (with the optimistic `revision` check) and then update the
 * cache. Writes are serialized here, because the library is shared by all open projects.
 */
import { AppError } from '../../shared/errors/app-error'
import { Err, fail, Ok, type AppResult, type AsyncAppResult } from '../../shared/result'
import {
  addSettingsBackup,
  sameControllerSettings,
  type ControllerSettingsBackupDTO,
  type ControllerSettingsDTO,
} from './controller-settings'
import { LIBRARY_ITEM_KINDS, NAME_MAX, toOption, type LibraryItemKind } from './item'
import { LibraryItem, readLibraryItem, type ItemValues } from './library-item'
import type { ItemLookup, ItemLookupResult } from './snapshot'
import type { LibraryStorage, StoredEntry } from './storage'

/** An item file that does not load: listed, never deleted or overwritten automatically. */
export interface ItemLoadError {
  readonly kind: LibraryItemKind
  readonly id: string
  /** The name in the file, when it has one (the file of a newer version does). */
  readonly name?: string
  readonly error: AppError
}

export interface LibraryListing {
  readonly items: readonly LibraryItem[]
  readonly errors: readonly ItemLoadError[]
}

/** Emitted after a successful write; the source of the "used item changed" notice. */
export type LibraryChange =
  | {
      readonly kind: LibraryItemKind
      readonly id: string
      readonly change: 'added' | 'updated'
      readonly revision: number
    }
  | { readonly kind: LibraryItemKind; readonly id: string; readonly change: 'removed' }

type Slot = { readonly ok: true; readonly item: LibraryItem } | ItemLoadError

export class Library {
  private readonly slots = new Map<LibraryItemKind, Map<string, Slot>>(
    LIBRARY_ITEM_KINDS.map((k) => [k, new Map()]),
  )
  private readonly listeners = new Set<(c: LibraryChange) => void>()
  private tail: Promise<unknown> = Promise.resolve()
  private changes = 0

  private constructor(private readonly storage: LibraryStorage) {}

  /** Loads every item of every kind. Fails only if a whole folder cannot be listed. */
  static async open(storage: LibraryStorage): AsyncAppResult<Library> {
    const lib = new Library(storage)
    const loaded = await lib.reloadAll()
    return loaded.isErr() ? loaded : Ok(lib)
  }

  /** Re-reads every folder (e.g. after another app instance changed the library). */
  async reloadAll(): AsyncAppResult<void> {
    for (const kind of LIBRARY_ITEM_KINDS) {
      const entries = await this.storage.list(kind)
      if (entries.isErr()) return entries.mapErr((e) => e.withContext('Library.load', { kind }))
      const slots = new Map<string, Slot>()
      for (const e of entries.unwrap()) slots.set(e.id, toSlot(kind, e))
      this.slots.set(kind, slots)
      this.changes++
    }
    return Ok(undefined)
  }

  /**
   * Rises whenever `list` or `lookup` may answer differently than before, also after a re-read that
   * emits no `LibraryChange` (DF1259).
   */
  get version(): number {
    return this.changes
  }

  list(kind: LibraryItemKind): LibraryListing {
    const items: LibraryItem[] = []
    const errors: ItemLoadError[] = []
    for (const s of this.kindSlots(kind).values()) {
      if ('ok' in s) items.push(s.item)
      else errors.push(s)
    }
    return { items, errors }
  }

  /** Synchronous lookup for queries and the snapshot check. */
  readonly lookup: ItemLookup = (kind, id): ItemLookupResult => {
    const s = this.kindSlots(kind).get(id)
    if (s === undefined) return { state: 'missing' }
    return 'ok' in s ? { state: 'found', item: s.item } : { state: 'unreadable' }
  }

  subscribe(listener: (c: LibraryChange) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Adds an item; `parentId` files a stock under a root stock (library.md#stock-variants-df13). */
  add(
    values: ItemValues,
    meta: { id: string; updatedAt: string; parentId?: string | undefined },
  ): AsyncAppResult<LibraryItem> {
    return this.serial(async () => {
      const { parentId, ...rest } = meta
      if (parentId !== undefined) {
        const parent = this.checkParent(values.kind, parentId)
        if (parent.isErr()) return parent
      }
      const item = LibraryItem.create({
        ...rest,
        revision: 1,
        values,
        parentId: toOption(parentId),
      })
      if (item.isErr()) return item
      const written = await this.write(item.unwrap(), null)
      if (written.isOk())
        this.emit({ kind: values.kind, id: meta.id, change: 'added', revision: 1 })
      return written
    })
  }

  /**
   * Replaces the values of item `id`; `revision` is the one the caller read. A machine's
   * `controllerSettings` replaces its `$$` snapshot in the same write (the `$$` import, DF231).
   */
  update(
    id: string,
    revision: number,
    values: ItemValues,
    updatedAt: string,
    controllerSettings?: ControllerSettingsDTO,
  ): AsyncAppResult<LibraryItem> {
    return this.serial(async () => {
      const kind = values.kind
      const current = await this.loaded(kind, id, 'Library.update')
      if (current.isErr()) return current
      const base = LibraryItem.create({ ...current.unwrap(), revision })
      if (base.isErr()) return base
      const next = base.unwrap().next(values, updatedAt, controllerSettings)
      if (next.isErr()) return next
      const written = await this.write(next.unwrap(), revision)
      if (written.isOk())
        this.emit({ kind, id, change: 'updated', revision: written.unwrap().revision })
      return written
    })
  }

  /**
   * DF231: stores the controller's `$$` snapshot on machine `id` when it differs from the stored one
   * (settings or firmware; not the time or port): one write at the file's current revision, values
   * unchanged (so plan copies and the machine key too); `written: false` when equal. Its `[OPT:]`
   * build is what plan copies take for the time estimate (DF1051, `controllerBuild`). Called on a
   * serial connect and after a settings write
   * (docs/architecture/library.md#controller-settings-snapshot-df231, #controller-build-df1051).
   */
  captureControllerSettings(
    id: string,
    snapshot: ControllerSettingsDTO,
  ): AsyncAppResult<{ readonly written: boolean; readonly item: LibraryItem }> {
    return this.serial<{ readonly written: boolean; readonly item: LibraryItem }>(async () => {
      const current = await this.loaded('machine', id, 'Library.captureControllerSettings')
      if (current.isErr()) return current
      const item = current.unwrap()
      const stored = item.controllerSettings
      if (stored.isSome() && sameControllerSettings(stored.unwrap(), snapshot))
        return Ok({ written: false, item })
      const next = item.next(item.values, snapshot.capturedAt, snapshot)
      if (next.isErr()) return next
      const written = await this.write(next.unwrap(), item.revision)
      if (written.isErr()) return written
      this.emit({ kind: 'machine', id, change: 'updated', revision: written.unwrap().revision })
      return Ok({ written: true, item: written.unwrap() })
    })
  }

  /**
   * DF233: adds the controller's `$$` before a settings write to machine `id`'s backups (newest
   * first, at most 10; `written: false` when the newest backup holds the same settings): one write
   * at the file's current revision, values unchanged
   * (docs/modes/run-grbl-settings.md#backups-and-restore).
   */
  backupControllerSettings(
    id: string,
    backup: ControllerSettingsBackupDTO,
  ): AsyncAppResult<{ readonly written: boolean; readonly item: LibraryItem }> {
    return this.serial<{ readonly written: boolean; readonly item: LibraryItem }>(async () => {
      const current = await this.loaded('machine', id, 'Library.backupControllerSettings')
      if (current.isErr()) return current
      const item = current.unwrap()
      const backups = addSettingsBackup(item.controllerSettingsBackups.unwrapOr([]), backup)
      if (backups === undefined) return Ok({ written: false, item })
      const next = item.next(item.values, backup.savedAt, undefined, backups)
      if (next.isErr()) return next
      const written = await this.write(next.unwrap(), item.revision)
      if (written.isErr()) return written
      this.emit({ kind: 'machine', id, change: 'updated', revision: written.unwrap().revision })
      return Ok({ written: true, item: written.unwrap() })
    })
  }

  /**
   * Deletes the item file; without `revision` also an unreadable one (user decision). A stock with
   * variants is refused: remove them first; so is an item of a newer version.
   */
  remove(kind: LibraryItemKind, id: string, revision?: number): AsyncAppResult<void> {
    return this.serial(async () => {
      const variants = this.variantsOf(kind, id)
      if (variants.length > 0)
        return fail('input.malformed', `${kind} ${id} has variants; remove them first`, {
          issues: [
            {
              path: ['id'],
              rule: 'hasVariants',
              message: 'remove its variants first',
            },
          ],
          where: 'Library.remove',
          data: { variants },
        })
      // a newer version's item is not this app's to delete (file-versions.md)
      const now = await this.reload(kind, id)
      if (now.isErr()) return now.map(() => undefined)
      const slot = now.unwrap()
      if (slot !== undefined && !('ok' in slot) && slot.error.code === 'persist.newer')
        return Err(slot.error.withContext('Library.remove', { kind, id }))
      const r = await this.storage.remove(kind, id, revision)
      if (r.isErr()) {
        await this.reload(kind, id)
        return r.mapErr((e) => e.withContext('Library.remove', { kind, id }))
      }
      this.put(kind, id, undefined)
      this.emit({ kind, id, change: 'removed' })
      return r
    })
  }

  /** Ids of the loaded items filed under `id`. */
  variantsOf(kind: LibraryItemKind, id: string): string[] {
    return this.list(kind)
      .items.filter((i) => i.parentId.isSome() && i.parentId.unwrap() === id)
      .map((i) => i.id)
  }

  /** A variant's parent: a loaded stock that is no variant itself (one level). */
  private checkParent(kind: LibraryItemKind, parentId: string): AppResult<void> {
    const issue = (rule: string, message: string) =>
      fail('input.malformed', `parent ${parentId}: ${message}`, {
        issues: [{ path: ['parentId'], rule, message }],
        where: 'Library.add',
      })
    if (kind !== 'stock') return issue('notStock', 'only stock has variants')
    const found = this.lookup(kind, parentId)
    if (found.state !== 'found')
      return issue(
        found.state === 'missing' ? 'unknownItem' : 'unreadableItem',
        found.state === 'missing' ? 'no such library stock' : 'the stock file does not load',
      )
    if (found.item.parentId.isSome())
      return issue('nestedVariant', 'is a variant itself; variants have one level')
    return Ok(undefined)
  }

  private async write(item: LibraryItem, expected: number | null): AsyncAppResult<LibraryItem> {
    const r = await this.storage.put(item.kind, item.toDTO(), expected)
    if (r.isErr()) {
      await this.reload(item.kind, item.id) // show the current state after a conflict
      return r.mapErr((e) => e.withContext('Library.write', { kind: item.kind, id: item.id }))
    }
    this.put(item.kind, item.id, { ok: true, item })
    return Ok(item)
  }

  /** The item as on disk now (re-read), refused when missing or unreadable. */
  private async loaded(
    kind: LibraryItemKind,
    id: string,
    where: string,
  ): AsyncAppResult<LibraryItem> {
    const current = await this.reload(kind, id)
    if (current.isErr()) return current
    const slot = current.unwrap()
    if (slot === undefined) return unknownItem(kind, id, where)
    if (!('ok' in slot) && slot.error.code === 'persist.newer')
      return Err(slot.error.withContext(where, { kind, id }))
    if (!('ok' in slot))
      return fail('input.malformed', `${kind} ${id} does not load; fix or remove its file`, {
        issues: [{ path: ['id'], rule: 'unreadableItem', message: 'item file does not load' }],
        where,
        cause: slot.error,
      })
    return Ok(slot.item)
  }

  /** Re-reads one item into the cache; `undefined` = no such file. */
  private async reload(kind: LibraryItemKind, id: string): AsyncAppResult<Slot | undefined> {
    const r = await this.storage.get(kind, id)
    if (r.isErr()) return r
    const entry = r.unwrap()
    if (entry.isNone()) {
      this.put(kind, id, undefined)
      return Ok(undefined)
    }
    const slot = toSlot(kind, entry.unwrap())
    this.put(kind, id, slot)
    return Ok(slot)
  }

  /** The one place an item's slot changes (`undefined`: no such item). */
  private put(kind: LibraryItemKind, id: string, slot: Slot | undefined): void {
    if (slot === undefined) this.kindSlots(kind).delete(id)
    else this.kindSlots(kind).set(id, slot)
    this.changes++
  }

  private kindSlots(kind: LibraryItemKind): Map<string, Slot> {
    const s = this.slots.get(kind)
    if (s === undefined) throw new Error(`unknown library kind ${kind}`) // all kinds are created
    return s
  }

  private emit(c: LibraryChange): void {
    for (const l of this.listeners) {
      try {
        l(c)
      } catch {
        // A listener bug must not undo a completed write; listeners report their own errors.
      }
    }
  }

  private serial<T>(fn: () => AsyncAppResult<T>): AsyncAppResult<T> {
    const run = this.tail.then(fn, fn)
    this.tail = run.catch(() => undefined)
    return run
  }
}

function toSlot(kind: LibraryItemKind, e: StoredEntry): Slot {
  const where = `library/${kind}/${e.id}`
  const parsed = e.content.andThen((raw) => readLibraryItem(raw, where))
  if (parsed.isErr()) {
    const name = e.content.mapOr<unknown>(
      undefined,
      (raw) => (raw as { name?: unknown } | null)?.name,
    )
    const named = typeof name === 'string' && name.trim() !== ''
    return {
      kind,
      id: e.id,
      ...(named ? { name: name.slice(0, NAME_MAX) } : {}),
      error: parsed.unwrapErr(),
    }
  }
  const item = parsed.unwrap()
  if (item.kind !== kind || item.id !== e.id)
    return {
      kind,
      id: e.id,
      error: new AppError('input.malformed', `${where} holds ${item.kind} ${item.id}`, {
        issues: [{ path: ['id'], rule: 'fileMismatch', message: 'id/kind differ from the file' }],
        where,
      }),
    }
  return { ok: true, item }
}

function unknownItem(kind: LibraryItemKind, id: string, where: string): AppResult<never> {
  return fail('input.malformed', `${kind} ${id} does not exist`, {
    issues: [{ path: ['id'], rule: 'unknownItem', message: 'no such library item' }],
    where,
  })
}
