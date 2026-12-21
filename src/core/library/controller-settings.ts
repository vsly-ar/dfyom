/**
 * The controller's `$$` snapshot a library machine keeps (hardening DF231): every setting by
 * number, the `$I` firmware info when the handshake had it, when and from where it was captured.
 * Library bookkeeping like a variant's `parentId`: not part of the machine's values, so plan copies
 * and the "library changed" compare never see it. Pure.
 * Doc: docs/architecture/library.md#controller-settings-snapshot-df231
 */
import { z } from 'zod'
import { Some, type Option } from '../../shared/result'
import { PLANNER_BLOCKS_MAX, PLANNER_BLOCKS_MIN, RX_BUFFER_MAX, RX_BUFFER_MIN } from './machine.dto'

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
 * DF1051: the machine values a snapshot's `[OPT:]` build gives: the planner blocks when within
 * `[2, 1000]`, the RX size as the sender fills it (`sender.ts` `rxBufferBytes`: from 80 to 1024);
 * a value not reported is absent (the machine keeps what it has).
 * Doc: docs/architecture/library.md#controller-build-df1051
 */
export function buildValues(build: ControllerSettingsDTO['build']): {
  plannerBlocks?: Option<number>
  rxBufferBytes?: Option<number>
} {
  const blocks = build?.blocks
  const rx = build?.rx
  return {
    ...(blocks !== undefined && blocks >= PLANNER_BLOCKS_MIN && blocks <= PLANNER_BLOCKS_MAX
      ? { plannerBlocks: Some(blocks) }
      : {}),
    ...(rx === undefined
      ? {}
      : { rxBufferBytes: Some(Math.min(RX_BUFFER_MAX, Math.max(RX_BUFFER_MIN, rx))) }),
  }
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
