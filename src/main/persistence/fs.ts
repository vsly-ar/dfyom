/**
 * The file-system operations persistence uses, as an injectable port, plus atomic writes.
 * Doc: docs/architecture/persistence.md#working-folder-writes
 *
 * Tests wrap `nodeFs` with `faultFs` (fs.testing.ts) to fail or "kill the process" at any step.
 */
import { constants } from 'node:fs'
import {
  appendFile,
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tryAsync, type AsyncAppResult } from '../../shared/result'

export interface PersistFs {
  readFile(path: string): Promise<Uint8Array>
  /** Up to `length` bytes from `offset`; shorter (or empty) at the end of the file. Streaming. */
  readRange(path: string, offset: number, length: number): Promise<Uint8Array>
  /** Appends to a file, creating it if needed. Streaming writes. */
  appendFile(path: string, data: Uint8Array): Promise<void>
  /** `exclusive`: fail with EEXIST if the file exists (`wx`). */
  writeFile(path: string, data: Uint8Array | string, opts?: { exclusive?: boolean }): Promise<void>
  fsync(path: string): Promise<void>
  /** No-op on Windows (directories cannot be fsynced there). */
  fsyncDir(path: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  /** Like `rm -rf`: missing paths are fine. */
  rm(path: string): Promise<void>
  mkdir(path: string): Promise<void>
  readdir(path: string): Promise<string[]>
  /** `undefined` if the path does not exist. */
  stat(path: string): Promise<
    | {
        readonly size: number
        readonly isDirectory: boolean
        /** Last change of its content, epoch ms. */
        readonly modifiedAt?: number
      }
    | undefined
  >
  /** Like `stat` without following a symlink; `undefined` if nothing is there. */
  lstat(
    path: string,
  ): Promise<
    | { readonly size: number; readonly isDirectory: boolean; readonly isSymbolicLink: boolean }
    | undefined
  >
  /** Removes one file (never a folder); missing is fine. */
  unlink(path: string): Promise<void>
  /** Copy-on-write clone where the file system supports it, else a plain copy. */
  copyFile(from: string, to: string): Promise<void>
  /** Hard link; fails with EEXIST if `to` exists (an atomic create-if-absent with content). */
  link(from: string, to: string): Promise<void>
  /** Resolves symlinks and `..`; ENOENT if the path does not exist. */
  realpath(path: string): Promise<string>
}

/** Files are opened `r+`: Windows refuses to flush a read-only handle (EPERM). */
async function fsyncPath(path: string, flags: 'r' | 'r+'): Promise<void> {
  const h = await open(path, flags)
  try {
    await h.sync()
  } finally {
    await h.close()
  }
}

async function readRange(path: string, offset: number, length: number): Promise<Uint8Array> {
  const h = await open(path, 'r')
  try {
    const buf = new Uint8Array(length)
    let got = 0
    while (got < length) {
      const { bytesRead } = await h.read(buf, got, length - got, offset + got)
      if (bytesRead === 0) break
      got += bytesRead
    }
    return got === length ? buf : buf.subarray(0, got)
  } finally {
    await h.close()
  }
}

export const nodeFs: PersistFs = {
  readFile: (p) => readFile(p),
  readRange,
  appendFile: (p, data) => appendFile(p, data),
  writeFile: (p, data, opts) => writeFile(p, data, { flag: opts?.exclusive === true ? 'wx' : 'w' }),
  fsync: (p) => fsyncPath(p, 'r+'),
  fsyncDir: async (p) => {
    if (process.platform !== 'win32') await fsyncPath(p, 'r')
  },
  rename: (a, b) => rename(a, b),
  rm: (p) => rm(p, { recursive: true, force: true }),
  mkdir: async (p) => {
    await mkdir(p, { recursive: true })
  },
  readdir: (p) => readdir(p),
  stat: async (p) => {
    try {
      const s = await stat(p)
      return { size: s.size, isDirectory: s.isDirectory(), modifiedAt: s.mtimeMs }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw e
    }
  },
  lstat: async (p) => {
    try {
      const s = await lstat(p)
      return { size: s.size, isDirectory: s.isDirectory(), isSymbolicLink: s.isSymbolicLink() }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw e
    }
  },
  unlink: async (p) => {
    try {
      await unlink(p)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
  },
  copyFile: (a, b) => copyFile(a, b, constants.COPYFILE_FICLONE),
  link: (a, b) => link(a, b),
  realpath: (p) => realpath(p),
}

/** Volumes are treated as case-insensitive on macOS and Windows (their defaults). */
export function foldPath(p: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'darwin' || platform === 'win32' ? p.normalize('NFC').toLowerCase() : p
}

/** Real path of `p`; for a file that does not exist yet, of its folder plus the name. */
export async function canonicalPath(fs: PersistFs, p: string): Promise<string> {
  try {
    return await fs.realpath(p)
  } catch (e) {
    if (errnoCode(e) !== 'ENOENT') throw e
    return join(await fs.realpath(dirname(p)), basename(p))
  }
}

/** Same file system entry, given two canonical paths. */
export function samePath(a: string, b: string): boolean {
  return foldPath(a) === foldPath(b)
}

export function errnoCode(e: unknown): string | undefined {
  return typeof e === 'object' && e !== null && 'code' in e ? String(e.code) : undefined
}

/** Windows: a rename over a file another process has open fails briefly with EPERM/EBUSY. */
export async function renameWithRetry(
  fs: PersistFs,
  from: string,
  to: string,
  attempts = process.platform === 'win32' ? 10 : 1,
): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      await fs.rename(from, to)
      return
    } catch (e) {
      const code = errnoCode(e)
      if (i >= attempts || (code !== 'EPERM' && code !== 'EBUSY')) throw e
      await new Promise((r) => setTimeout(r, 50 * i))
    }
  }
}

/** Write `<path>.tmp`, fsync, rename over `path`, fsync the directory. */
export async function writeFileAtomicRaw(
  fs: PersistFs,
  path: string,
  data: Uint8Array | string,
  tmp = `${path}.tmp`,
): Promise<void> {
  await fs.writeFile(tmp, data)
  await fs.fsync(tmp)
  await renameWithRetry(fs, tmp, path)
  await fs.fsyncDir(dirname(path))
}

/** `writeFileAtomicRaw` as an `AppResult` (`persist.io`). */
export function writeFileAtomic(
  fs: PersistFs,
  path: string,
  data: Uint8Array | string,
  /** Written first, then renamed: one's own where another process may write the same file. */
  tmp?: string,
): AsyncAppResult<void> {
  return tryAsync(
    () => writeFileAtomicRaw(fs, path, data, tmp),
    'persist.io',
    'atomic write failed',
  )
}
