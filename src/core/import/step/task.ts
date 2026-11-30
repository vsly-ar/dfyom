/**
 * The STEP conversion as a worker task (`step.import`, import lane): reads the file through
 * `ctl.files`, loads occt-import-js with the bytes the host sent (`ctl.wasm`), meshes every solid
 * at 0.01 mm and returns the bodies (typed arrays transferred). The pool terminates the import
 * worker when its queue is empty, so OCCT's heap never stays (ADR 0022).
 * Doc: docs/modes/import.md#conversion, docs/architecture/workers.md#what-runs-on-a-worker
 */
import { z } from 'zod'
import type { AppError } from '../../../shared/errors/app-error'
import { Err, fail, Ok, tryAsync, tryCatch, type AsyncAppResult } from '../../../shared/result'
import type { TaskControl, WorkerTask } from '../../commands/jobs'
import {
  declaredUnit,
  STEP_LIMITS,
  STEP_MESH,
  stepBodies,
  stepError,
  StepImportSchema,
  type RawBody,
  type StepImport,
} from './step'

export interface StepImportInput {
  readonly path: string
}

const WHERE = 'step.import'

type Occt = import('occt-import-js').OcctModule

async function loadOcct(wasm: ArrayBuffer | undefined): AsyncAppResult<Occt> {
  if (wasm === undefined)
    return fail('internal.unexpected', 'the STEP converter (occt-import-js.wasm) was not sent', {
      where: WHERE,
    })
  return tryAsync(
    async () => {
      const mod = (await import('occt-import-js')) as unknown as {
        default?: (o: object) => Promise<Occt>
      }
      const factory = (mod.default ?? mod) as (o: object) => Promise<Occt>
      return factory({ wasmBinary: wasm })
    },
    'internal.unexpected',
    'the STEP converter failed to load',
  ).then((r) => r.mapErr((e) => e.withContext(WHERE)))
}

/** The file's bytes (one buffer: OCCT reads from memory); `tooLarge` before reading. */
async function readAll(path: string, ctl: TaskControl): AsyncAppResult<Uint8Array> {
  const opened = await ctl.files.open(path)
  if (opened.isErr()) return Err(opened.unwrapErr().withContext(WHERE))
  const { size, chunks } = opened.unwrap()
  if (size > STEP_LIMITS.maxBytes)
    return stepError('tooLarge', `larger than ${STEP_LIMITS.maxBytes} bytes`, {
      limit: STEP_LIMITS.maxBytes,
      actual: size,
    })
  const bytes = new Uint8Array(size)
  let at = 0
  let stopped: AppError | undefined
  const read = await tryAsync(
    async () => {
      for await (const chunk of chunks) {
        const step = ctl.steps.step({ done: at, total: size, label: 'reading' })
        if (step.isErr()) {
          stopped = step.unwrapErr()
          return
        }
        bytes.set(chunk.subarray(0, Math.max(0, size - at)), at)
        at += chunk.length
      }
    },
    'persist.io',
    'reading the STEP file failed',
  )
  if (read.isErr()) return Err(read.unwrapErr().withContext(WHERE))
  if (stopped !== undefined) return Err(stopped)
  return Ok(at >= size ? bytes : bytes.subarray(0, at))
}

/** A STEP file starts with `ISO-10303-21;` (after a BOM or blanks). */
function looksLikeStep(bytes: Uint8Array): boolean {
  // the UTF-8 decoder drops a BOM
  const head = new TextDecoder().decode(bytes.subarray(0, 64)).trimStart()
  return head.toUpperCase().startsWith('ISO-10303-21')
}

export const stepImportTask: WorkerTask<StepImportInput, StepImport> = {
  name: 'step.import',
  lane: 'import',
  input: z.object({ path: z.string().min(1) }),
  output: StepImportSchema,
  timeoutMs: STEP_LIMITS.timeoutMs,
  transfer: (out) => out.bodies.flatMap((b) => [b.positions, b.indices, b.faces]),
  async run(input, ctl) {
    const bytes = await readAll(input.path, ctl)
    if (bytes.isErr()) return bytes
    const content = bytes.unwrap()
    if (!looksLikeStep(content))
      return stepError('stepFormat', 'not a STEP file (no ISO-10303-21 header)')
    const occt = await loadOcct(ctl.wasm)
    if (occt.isErr()) return occt
    const step = ctl.steps.step({ done: 0, label: 'meshing' })
    if (step.isErr()) return step
    const res = tryCatch(
      () => occt.unwrap().ReadStepFile(content, { ...STEP_MESH }),
      'input.malformed',
      'the STEP converter could not read the file',
    )
    if (res.isErr()) return Err(res.unwrapErr().withContext(WHERE))
    const r = res.unwrap()
    if (!r.success) return stepError('stepSyntax', 'the STEP converter could not read the file')
    const raw: RawBody[] = r.meshes.map((m) => ({
      name: m.name ?? '',
      positions: m.attributes.position.array,
      indices: m.index.array,
      faces: m.brep_faces ?? [],
    }))
    const bodies = stepBodies(raw)
    if (bodies.isErr()) return bodies
    // the unit line sits near the end of the header or data; a 4 MB tail and head suffice
    const latin1 = new TextDecoder('latin1')
    const unit = declaredUnit(
      content.length > 8_000_000
        ? `${latin1.decode(content.subarray(0, 4_000_000))}\n${latin1.decode(content.subarray(-4_000_000))}`
        : latin1.decode(content),
    )
    return Ok({ bodies: bodies.unwrap(), ...(unit === undefined ? {} : { fileUnit: unit }) })
  },
}
