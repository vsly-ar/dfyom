// Test-only: a design setup whose session imports the STEP fixtures (and stores derived assets)
// into an in-memory work/, with workers that run the real converter and the reference tasks.
// Doc: docs/modes/import.md#testing
import { fail, Ok } from '../../shared/result'
import { createInProcessWorkers, memoryFiles } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import {
  occtWasm,
  STEP_FIXTURES,
  stepFixture,
  stepPath,
  type StepFixture,
} from '../import/step/step.testing'
import { assetPathOf, type AssetFormat, type AssetRef } from '../project/assets'
import type { Services } from '../commands/context'
import type { ProjectSession } from '../project/storage'
import { designSetup, type DesignSetup } from './design.fixture'
import { evaluationsOf, modelMatchOf, testKernel } from './reference-compare.testing'

export const region2d = nodeRegion2d()

const hex = async (bytes: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')

export type StepSetup = DesignSetup & {
  /** The work folder's files by absolute path. */
  readonly work: Map<string, Uint8Array>
}

/** A design setup (stock as given, default the 100 × 60 × 20 test block) importing STEP fixtures. */
export async function stepSetup(
  opts: {
    stock?: object
    extra?: Record<string, Uint8Array>
    units?: 'mm' | 'inch'
    services?: Partial<Services>
    /** With evaluations and the match with the model, as in the app. */
    match?: true
  } = {},
): Promise<StepSetup> {
  const sources: Record<string, Uint8Array> = { ...opts.extra }
  for (const n of STEP_FIXTURES) sources[stepPath(n)] = stepFixture(n)
  const work = new Map<string, Uint8Array>()
  const store = async (bytes: Uint8Array, format: AssetFormat) => {
    const sha256 = await hex(bytes)
    const path = assetPathOf(sha256, format)
    work.set(`/work/${path}`, bytes)
    return Ok({ path, sha256, size: bytes.length } satisfies AssetRef)
  }
  const session = {
    async importAsset(source: string, o: { maxBytes?: number; format?: AssetFormat } = {}) {
      const bytes = sources[source]
      if (bytes === undefined)
        return fail('input.malformed', 'no such file', {
          issues: [{ path: ['path'], rule: 'unreadableFile', message: 'no such file' }],
        })
      return store(bytes, o.format ?? 'stl')
    },
    storeAsset: store,
    assetFile: (path: string) => Ok(`/work/${path}`),
  } as unknown as ProjectSession
  const workers = createInProcessWorkers({
    files: memoryFiles(work),
    importWasm: occtWasm,
    region2d: () => Ok(region2d),
    solids: async () => Ok(await testKernel()),
  })
  const s: DesignSetup = await designSetup({
    ...(opts.stock === undefined ? {} : { stock: opts.stock }),
    ...(opts.units === undefined ? {} : { units: opts.units }),
    services: {
      project: session,
      workers,
      region2d,
      ...(opts.match === true
        ? {
            evaluations: evaluationsOf(await testKernel(), () => s),
            modelMatch: modelMatchOf(workers),
          }
        : {}),
      ...opts.services,
    },
  })
  return Object.assign(s, { work })
}

export interface StepImported {
  referenceId: string
  referenceIds?: string[]
  sourceUnit: string
  bodies?: { name: string; triangles: number; size: number[]; referenceId?: string }[]
  fileUnit?: string
  partIds?: string[]
  warnings: { code: string; referenceId?: string }[]
}

export const importStep = async (s: DesignSetup, name: StepFixture, args: object = {}) =>
  (await s.run('design.reference.import', {
    partId: s.partId,
    path: stepPath(name),
    ...args,
  })) as StepImported
