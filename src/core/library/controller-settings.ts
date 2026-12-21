/**
 * The controller's `$$` snapshot a library machine keeps (hardening DF231): every setting by
 * number, the `$I` firmware info when the handshake had it, when and from where it was captured.
 * Library bookkeeping like a variant's `parentId`: not part of the machine's values, so plan copies
 * and the "library changed" compare never see it. Pure.
 * Doc: docs/architecture/library.md#controller-settings-snapshot-df231
 */
import { z } from 'zod'
import { None, Some, type Option } from '../../shared/result'

/** `$I`'s `[OPT:]` as the run host reports it (protocol.ts `BuildOptionsSchema`). */
const BuildSchema = z.object({
  letters: z.string().max(64),
  blocks: z.number().int().positive().exactOptional(),
  rx: z.number().int().positive().exactOptional(),
})

/** `write`: read back after DFYOM wrote settings (hardening DF233). */
export const CONTROLLER_SETTINGS_SOURCES = ['connect', 'import', 'write'] as const

export const ControllerSettingsDtoSchema = z.object({
  /** `$$` by setting number (`{ "110": 5000 }`), as GRBL printed them (mm, mm/min, mm/s², rpm). */
  settings: z
    .record(z.string().regex(/^\d{1,6}$/), z.number())
    .describe("The controller's $$ by setting number"),
  /** `$I` version (`1.1h.20190830`); absent for a pasted `$$`. */
  version: z.string().min(1).max(200).optional(),
  /** `$I`'s user string. */
  label: z.string().max(200).optional(),
  build: BuildSchema.optional(),
  capturedAt: z.iso.datetime({ offset: true }),
  /**
   * `connect`: read at a serial connect; `import`: the `$$` pasted into the machine; `write`: read
   * back after a settings write (DF233).
   */
  source: z.enum(CONTROLLER_SETTINGS_SOURCES),
  /** The serial port it was read on (`connect` only). */
  port: z.string().min(1).max(500).optional(),
})
export type ControllerSettingsDTO = z.output<typeof ControllerSettingsDtoSchema>

/** What the snapshot is of, without when and where it was read. */
type Content = Pick<ControllerSettingsDTO, 'settings' | 'version' | 'label' | 'build'>

const sameSettings = (a: Content['settings'], b: Content['settings']): boolean => {
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) => Object.hasOwn(b, k) && b[k] === a[k])
}

const sameBuild = (a: Content['build'], b: Content['build']): boolean =>
  a === undefined || b === undefined
    ? a === b
    : a.letters === b.letters && a.blocks === b.blocks && a.rx === b.rx

/**
 * The settings and the firmware info are the same (capture time, source and port ignored): a
 * connect stores a new snapshot only when this is false.
 */
export function sameControllerSettings(a: Content, b: Content): boolean {
  return (
    sameSettings(a.settings, b.settings) &&
    a.version === b.version &&
    a.label === b.label &&
    sameBuild(a.build, b.build)
  )
}

/**
 * DF1051: the range of `$I`'s `[OPT:]` build values the time model takes: blocks as the run
 * journal takes them, the RX size as the sender fills it (`sender.ts` `rxBufferBytes`: a full
 * 80-byte line up to 1024).
 * Doc: docs/architecture/library.md#controller-build-df1051
 */
export const PLANNER_BLOCKS_MIN = 2
export const PLANNER_BLOCKS_MAX = 1000
export const RX_BUFFER_MIN = 80
export const RX_BUFFER_MAX = 1024

/**
 * DF1051: what the time model takes of a controller's `[OPT:]`: its planner blocks and RX buffer
 * bytes, each absent when not reported (GRBL's 15 and 128 then). Not a machine value: read from
 * the snapshot, carried by a plan's machine copy as bookkeeping (`Machine.controllerBuild`).
 */
export const ControllerBuildSchema = z.object({
  blocks: z.number().int().min(PLANNER_BLOCKS_MIN).max(PLANNER_BLOCKS_MAX).exactOptional(),
  rxBytes: z.number().int().min(RX_BUFFER_MIN).max(RX_BUFFER_MAX).exactOptional(),
})
export type ControllerBuild = z.output<typeof ControllerBuildSchema>

/**
 * DF1051: the build a snapshot's `[OPT:]` gives: the planner blocks when within `[2, 1000]`, the
 * RX size as the sender fills it (clamped to `[80, 1024]`); None when it reports neither.
 * Doc: docs/architecture/library.md#controller-build-df1051
 */
export function controllerBuild(
  snapshot: Pick<ControllerSettingsDTO, 'build'>,
): Option<ControllerBuild> {
  const blocks = snapshot.build?.blocks
  const rx = snapshot.build?.rx
  const out: { blocks?: number; rxBytes?: number } = {
    ...(blocks !== undefined && blocks >= PLANNER_BLOCKS_MIN && blocks <= PLANNER_BLOCKS_MAX
      ? { blocks }
      : {}),
    ...(rx === undefined ? {} : { rxBytes: Math.min(RX_BUFFER_MAX, Math.max(RX_BUFFER_MIN, rx)) }),
  }
  return Object.keys(out).length === 0 ? None : Some(out)
}

/** A parsed `$$` (`Map<n, value>`, `parseSettingsText`) as the snapshot's record. */
export function settingsRecord(settings: ReadonlyMap<number, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [n, v] of [...settings.entries()].sort(([a], [b]) => a - b)) out[String(n)] = v
  return out
}

/** The handshake's info (`ControllerInfo`) as a snapshot read at a serial connect. */
export function connectSnapshot(
  info: {
    readonly version: string
    readonly label?: string | undefined
    readonly build?: { letters: string; blocks?: number | undefined; rx?: number | undefined }
    readonly settings: Readonly<Record<string, number>>
  },
  capturedAt: string,
  port: string,
): ControllerSettingsDTO {
  const settings = settingsRecord(new Map(Object.entries(info.settings).map(([k, v]) => [+k, v])))
  const b = info.build
  return {
    settings,
    ...(info.version === '' ? {} : { version: info.version }),
    ...(info.label === undefined ? {} : { label: info.label }),
    ...(b === undefined
      ? {}
      : {
          build: {
            letters: b.letters,
            ...(b.blocks === undefined ? {} : { blocks: b.blocks }),
            ...(b.rx === undefined ? {} : { rx: b.rx }),
          },
        }),
    capturedAt,
    source: 'connect',
    port,
  }
}

// ── Settings backups (hardening DF233) ─────────────────────────────────────────────────────

/** At most this many backups per machine, newest first. */
export const MAX_SETTINGS_BACKUPS = 10

/** What the write after the backup was: an edit, a restore of a backup, a settings file. */
export const SETTINGS_WRITE_REASONS = ['edit', 'restore', 'file'] as const
export type SettingsWriteReason = (typeof SETTINGS_WRITE_REASONS)[number]

/**
 * The controller's `$$` saved before DFYOM wrote settings to it (docs/modes/run-grbl-settings.md#backups-and-restore).
 */
export const ControllerSettingsBackupSchema = z.object({
  settings: z.record(z.string().regex(/^\d{1,6}$/), z.number()),
  savedAt: z.iso.datetime({ offset: true }),
  reason: z.enum(SETTINGS_WRITE_REASONS),
  /** The serial port the settings were on. */
  port: z.string().min(1).max(500).optional(),
  /** `$I` version of the controller. */
  version: z.string().min(1).max(200).optional(),
})
export type ControllerSettingsBackupDTO = z.output<typeof ControllerSettingsBackupSchema>

export const ControllerSettingsBackupsSchema = z
  .array(ControllerSettingsBackupSchema)
  .max(MAX_SETTINGS_BACKUPS)

/**
 * `backup` added before `backups` (newest first, at most `MAX_SETTINGS_BACKUPS`); undefined when
 * the newest one already holds the same settings (nothing to write).
 */
export function addSettingsBackup(
  backups: readonly ControllerSettingsBackupDTO[],
  backup: ControllerSettingsBackupDTO,
): ControllerSettingsBackupDTO[] | undefined {
  const newest = backups[0]
  if (newest !== undefined && sameSettings(newest.settings, backup.settings)) return undefined
  return [backup, ...backups].slice(0, MAX_SETTINGS_BACKUPS)
}
