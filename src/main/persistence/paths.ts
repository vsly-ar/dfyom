/**
 * `<appData>` resolution and the per-project folder layout.
 * Doc: docs/architecture/persistence.md#files-and-folders
 *
 * Electron's `userData` is passed in by the caller, so nothing here imports Electron.
 */
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { APP_COPIES, APP_NAME } from '../../shared/identity'

export const DATA_DIR_FLAG = '--data-dir'

/** `--data-dir=x` / `--data-dir x` wins over Electron's `userData`. */
export function resolveAppData(
  argv: readonly string[],
  electronUserData?: string,
): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? ''
    if (a.startsWith(`${DATA_DIR_FLAG}=`)) return a.slice(DATA_DIR_FLAG.length + 1)
    if (a === DATA_DIR_FLAG && argv[i + 1] !== undefined) return argv[i + 1]
  }
  return electronUserData
}

/**
 * Electron's default `userData` without Electron, so the CLI and the app share projects, the
 * library and discovery files (the folder is named as the app, identity.ts): macOS `~/Library/Application Support/DFYOM`, Windows
 * `%APPDATA%\DFYOM`, Linux `$XDG_CONFIG_HOME/DFYOM` (default `~/.config/DFYOM`).
 */
export function defaultAppData(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', APP_NAME)
  if (platform === 'win32')
    return join(env['APPDATA'] ?? join(home, 'AppData', 'Roaming'), APP_NAME)
  return join(env['XDG_CONFIG_HOME'] ?? join(home, '.config'), APP_NAME)
}

/** Another copy of the app and its data folder, which need not exist. */
export interface AppCopy {
  readonly name: string
  readonly folder: string
}

/**
 * The other copies of the app, beside `appData` (docs/modes/run.md#two-copies-of-the-app-df1536).
 * Undefined when they cannot be told: a data folder of its own (`--data-dir`) stays apart from the
 * real ones, and a copy that `APP_COPIES` does not name is unknown to the others.
 */
export function otherCopies(
  appData: string,
  standard: string = defaultAppData(),
): readonly AppCopy[] | undefined {
  if (resolve(appData) !== resolve(standard) || !APP_COPIES.includes(APP_NAME)) return undefined
  return APP_COPIES.filter((name) => name !== APP_NAME).map((name) => ({
    name,
    folder: join(dirname(resolve(standard)), name),
  }))
}

export interface ProjectPaths {
  readonly key: string
  readonly folder: string
  readonly work: string
  readonly state: string
  readonly lock: string
  readonly saves: string
}

export function projectsRoot(appData: string): string {
  return join(appData, 'projects')
}

export function projectPaths(appData: string, key: string): ProjectPaths {
  const folder = join(projectsRoot(appData), key)
  return {
    key,
    folder,
    work: join(folder, 'work'),
    state: join(folder, 'state.json'),
    lock: join(folder, 'lock.json'),
    saves: join(folder, 'saves'),
  }
}

/** `<id>`, `<id>~2`, `<id>~3`, … */
export function candidateKey(projectId: string, n: number): string {
  return n <= 1 ? projectId : `${projectId}~${n}`
}
