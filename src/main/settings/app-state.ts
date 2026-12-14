// App state the main process remembers between runs but never shows as a setting: the last
// window's bounds, the last folder of each kind of file dialog and the recent files (gCode runs,
// projects). Written to
// `<appData>/app-state.json` (atomic, serialized, debounced); main-only, never pushed to windows
// and not reachable by agents. Doc: docs/conventions/ui.md#remembered-window-state-and-dialog-folders
import { join } from 'node:path'
import { z } from 'zod'
import type { Logger } from '../../shared/logging'
import { parseWith } from '../../shared/parse'
import {
  ProjectViewSchema,
  RememberedPortSchema,
  type ProjectView,
  type RememberedPort,
} from '../../shared/remembered-views'
import { tryCatch } from '../../shared/result'
import { errnoCode, nodeFs, writeFileAtomic, type PersistFs } from '../persistence/fs'

export const APP_STATE_FILE = 'app-state.json'

/**
 * The kinds of file dialog with their own remembered folder. A new dialog adds its kind here
 * (`reference-import` is for the reference STL/STEP import, task R3; `svg-import` for the SVG
 * shape import, I1; `import` for File › Import…, IM9).
 */
export const DIALOG_KINDS = [
  'project',
  'gcode-export',
  'reference-import',
  'font-import',
  'svg-import',
  'import',
  'gcode-run',
] as const
export type DialogKind = (typeof DIALOG_KINDS)[number]

/** How many recently run gCode files are remembered (DF93). */
export const RECENT_RUN_FILES = 8

/** How many recently opened or saved projects are remembered (DF114). */
export const RECENT_PROJECTS = 8

/** How many project files keep the mode and plan they were left in (DF362). */
export const PROJECT_VIEWS = 32

/** How many library machines keep the serial port they were last connected on (DF363). */
export const MACHINE_PORTS = 16

/** One entry of a remembered list: bad entries drop alone. */
function entries<T extends z.ZodType>(schema: T, max: number) {
  return z
    .array(z.unknown())
    .catch([])
    .transform((list) =>
      list
        .map((e) => schema.safeParse(e))
        .filter((r) => r.success)
        .map((r) => r.data as z.output<T>)
        .slice(0, max),
    )
}

export const ProjectViewEntrySchema = ProjectViewSchema.extend({ path: z.string().min(1) })
export type ProjectViewEntry = Readonly<z.output<typeof ProjectViewEntrySchema>>

export const MachinePortEntrySchema = RememberedPortSchema.extend({
  machineId: z.string().min(1).max(200),
})
export type MachinePortEntry = Readonly<z.output<typeof MachinePortEntrySchema>>

/** A recently opened or saved project file and when (epoch ms; DF114). */
export const RecentProjectSchema = z.object({
  path: z.string().min(1),
  openedAt: z.number().int().nonnegative(),
})
export type RecentProject = Readonly<z.output<typeof RecentProjectSchema>>

const RectSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
})

/** A window's normal (not maximized, not full-screen) bounds and its state. */
export const WindowStateSchema = z.object({
  bounds: RectSchema,
  maximized: z.boolean().default(false),
  fullScreen: z.boolean().default(false),
})
export type WindowState = Readonly<z.output<typeof WindowStateSchema>>

/** Each field falls back on its own, so a bad window entry does not drop the dialog folders. */
export const AppStateSchema = z.object({
  window: WindowStateSchema.optional().catch(undefined),
  /** The Library window's own bounds (docs/conventions/ui-library-window.md, L1). */
  libraryWindow: WindowStateSchema.optional().catch(undefined),
  /** The Shape Editor window's bounds, one record for every project's (ui.md § DF94). */
  shapeEditorWindow: WindowStateSchema.optional().catch(undefined),
  /** The Help window's bounds (ui.md § DF229). */
  helpWindow: WindowStateSchema.optional().catch(undefined),
  dialogFolders: z.record(z.string(), z.string().min(1)).default({}).catch({}),
  /** External gCode files run lately, newest first (DF93, docs/modes/run.md#run-an-external-g-code-file-df93). */
  recentRunFiles: z.array(z.string().min(1)).max(RECENT_RUN_FILES).default([]).catch([]),
  /**
   * Project files opened or saved lately, newest first (DF114, the start panel's "Recent projects"
   * and File → Open Recent: docs/conventions/ui.md#project-files).
   */
  recentProjects: z.array(RecentProjectSchema).max(RECENT_PROJECTS).default([]).catch([]),
  /** DF362: the mode and plan each project file was left in, newest first. */
  projectViews: entries(ProjectViewEntrySchema, PROJECT_VIEWS).default([]),
  /** DF363: the serial port each library machine was last connected on, newest first. */
  machinePorts: entries(MachinePortEntrySchema, MACHINE_PORTS).default([]),
})
export type AppState = Readonly<z.output<typeof AppStateSchema>>

export const EMPTY_APP_STATE: AppState = AppStateSchema.parse({})

export interface AppStateStore {
  get(): AppState
  /** The last window's state (the most recently moved, resized or closed window). */
  setWindow(state: WindowState): void
  /** The Library window's state (moved, resized or closed). */
  setLibraryWindow(state: WindowState): void
  /** The Shape Editor window's state (moved, resized or closed). */
  setShapeEditorWindow(state: WindowState): void
  /** The Help window's state (moved, resized or closed). */
  setHelpWindow(state: WindowState): void
  dialogFolder(kind: DialogKind): string | undefined
  rememberDialogFolder(kind: DialogKind, folder: string): void
  /** DF93: puts `path` first in the recent gCode files (at most `RECENT_RUN_FILES`). */
  rememberRunFile(path: string): void
  /** DF93: drops `path` from the recent gCode files (it is gone). */
  forgetRunFile(path: string): void
  /** DF114: puts `path` first in the recent projects, opened at `at` (at most `RECENT_PROJECTS`). */
  rememberProject(path: string, at: number): void
  /** DF114: drops `path` from the recent projects (gone, or removed by the user). */
  forgetProject(path: string): void
  /** DF114: File → Open Recent → Clear Menu. */
  clearProjects(): void
  /** DF362: the mode and plan `path` was left in, if remembered. */
  projectView(path: string): ProjectView | undefined
  /** DF362: remembers where `path` was left (newest first, at most `PROJECT_VIEWS`). */
  rememberProjectView(path: string, view: ProjectView): void
  /** DF363: the serial port library machine `machineId` was last connected on, if remembered. */
  machinePort(machineId: string): RememberedPort | undefined
  /** DF363: remembers the port of a serial connection (newest first, at most `MACHINE_PORTS`). */
  rememberMachinePort(machineId: string, port: RememberedPort): void
  /** Writes a pending change now and resolves when every write has finished (tests, quit). */
  flush(): Promise<void>
}

function withoutKey<T extends object, K extends keyof T>(o: T, key: K): Omit<T, K> {
  const { [key]: _, ...rest } = o
  return rest
}

function sameJson(a: object, b: object): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Reads the state file. Missing → empty; unreadable or invalid → empty with a warning (replaced
 * on the next change). Remembered state is not user data: no confirmation, no migration
 * (docs/conventions/error-handling/migrations.md).
 */
export async function loadAppState(
  appData: string,
  log: Logger,
  fs: PersistFs = nodeFs,
): Promise<AppState> {
  const file = join(appData, APP_STATE_FILE)
  let text: string
  try {
    text = new TextDecoder().decode(await fs.readFile(file))
  } catch (e) {
    if (errnoCode(e) !== 'ENOENT') log.warn({ file, err: String(e) }, 'app state unreadable')
    return EMPTY_APP_STATE
  }
  const parsed = tryCatch(() => JSON.parse(text) as unknown, 'input.malformed', 'not JSON').andThen(
    (raw) => parseWith(AppStateSchema, raw, 'loadAppState'),
  )
  if (parsed.isErr()) {
    log.warn({ file, err: parsed.unwrapErr().toJSON() }, 'app state invalid; starting empty')
    return EMPTY_APP_STATE
  }
  return parsed.unwrap()
}

/** Window moves and resizes arrive many times a second; one write after they settle. */
export const APP_STATE_WRITE_DELAY_MS = 500

export function createAppStateStore(o: {
  readonly appData: string
  readonly initial: AppState
  readonly log: Logger
  readonly fs?: PersistFs
  readonly delayMs?: number
}): AppStateStore {
  const fs = o.fs ?? nodeFs
  const file = join(o.appData, APP_STATE_FILE)
  const delay = o.delayMs ?? APP_STATE_WRITE_DELAY_MS
  let current = o.initial
  let timer: ReturnType<typeof setTimeout> | undefined
  // Writes run one after another, each writing the state current when it starts.
  let tail: Promise<void> = Promise.resolve()
  const write = () => {
    timer = undefined
    tail = tail.then(async () => {
      const r = await writeFileAtomic(fs, file, `${JSON.stringify(current, null, 2)}\n`)
      if (r.isErr()) o.log.warn({ file, err: r.unwrapErr().toJSON() }, 'app state not saved')
    })
  }
  const change = (next: AppState) => {
    current = next
    if (timer === undefined) timer = setTimeout(write, delay)
  }
  return {
    get: () => current,
    setWindow(state) {
      change({ ...current, window: state })
    },
    setLibraryWindow(state) {
      change({ ...current, libraryWindow: state })
    },
    setShapeEditorWindow(state) {
      change({ ...current, shapeEditorWindow: state })
    },
    setHelpWindow(state) {
      change({ ...current, helpWindow: state })
    },
    dialogFolder: (kind) => current.dialogFolders[kind],
    rememberDialogFolder(kind, folder) {
      if (current.dialogFolders[kind] === folder) return
      change({ ...current, dialogFolders: { ...current.dialogFolders, [kind]: folder } })
    },
    rememberRunFile(path) {
      if (current.recentRunFiles[0] === path) return
      const next = [path, ...current.recentRunFiles.filter((p) => p !== path)]
      change({ ...current, recentRunFiles: next.slice(0, RECENT_RUN_FILES) })
    },
    forgetRunFile(path) {
      if (!current.recentRunFiles.includes(path)) return
      change({ ...current, recentRunFiles: current.recentRunFiles.filter((p) => p !== path) })
    },
    rememberProject(path, at) {
      const next = [
        { path, openedAt: at },
        ...current.recentProjects.filter((p) => p.path !== path),
      ]
      change({ ...current, recentProjects: next.slice(0, RECENT_PROJECTS) })
    },
    forgetProject(path) {
      if (!current.recentProjects.some((p) => p.path === path)) return
      change({ ...current, recentProjects: current.recentProjects.filter((p) => p.path !== path) })
    },
    clearProjects() {
      if (current.recentProjects.length === 0) return
      change({ ...current, recentProjects: [] })
    },
    projectView(path) {
      const e = current.projectViews.find((v) => v.path === path)
      return e === undefined ? undefined : withoutKey(e, 'path')
    },
    rememberProjectView(path, view) {
      const entry: ProjectViewEntry = { path, ...view }
      const first = current.projectViews[0]
      if (first !== undefined && sameJson(first, entry)) return
      const next = [entry, ...current.projectViews.filter((v) => v.path !== path)]
      change({ ...current, projectViews: next.slice(0, PROJECT_VIEWS) })
    },
    machinePort(machineId) {
      const e = current.machinePorts.find((p) => p.machineId === machineId)
      return e === undefined ? undefined : withoutKey(e, 'machineId')
    },
    rememberMachinePort(machineId, port) {
      const entry: MachinePortEntry = { machineId, ...port }
      const first = current.machinePorts[0]
      if (first !== undefined && sameJson(first, entry)) return
      const next = [entry, ...current.machinePorts.filter((p) => p.machineId !== machineId)]
      change({ ...current, machinePorts: next.slice(0, MACHINE_PORTS) })
    },
    flush() {
      if (timer !== undefined) {
        clearTimeout(timer)
        write()
      }
      return tail
    },
  }
}
