// @module-tag heavy
// Hardening DF1083: the generator requests of real projects (the e2e fixtures: the user's 40_clamp
// and the pre-PW8 roughing plans), built by the request builders the app runs, survive the worker's
// parse whole: no key is dropped (a dropped key is a feature inert in the app while its generator
// tests pass, DF1080) and none is refused. The schemas are strict and checked against their types
// at compile time (`exactSchema`); this checks the data the builders really put in.
// Doc: docs/architecture/workers.md#zod-at-the-boundary
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { planOperationInputs } from '../plan/inputs'
import { loadProjectFilesReset } from '../project/layout'
import { toGeneratorInputs } from './inputs'
import { GeneratorRequestSchema, type GeneratorRequest } from './request'

// (pre-pw8-design-roughing.dfyom has no plan)
const FIXTURES = ['clamp-40', 'pre-pw8-design-roughing-plan']

/** A fixture's records (core stays environment-neutral: node's fs via the test's process). */
function files(name: string): Map<string, string> {
  const proc = (
    globalThis as unknown as {
      process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL): Uint8Array } }
    }
  ).process
  const url = new URL(`../../../e2e/fixtures/${name}.dfyom`, import.meta.url)
  const z = unzipSync(proc.getBuiltinModule('node:fs').readFileSync(url))
  return new Map(
    Object.entries(z)
      .filter(([n]) => n !== 'manifest.json')
      .map(([n, b]) => [n, strFromU8(b)]),
  )
}

const region2d = nodeRegion2d()

/** The kinds of a request (a group's parts' too). */
const kinds = (r: GeneratorRequest): string[] =>
  r.kind === 'group' ? r.parts.flatMap(kinds) : [r.kind]

describe('generator requests of real projects survive the worker parse (DF1083)', () => {
  const seen = new Set<string>()
  for (const name of FIXTURES)
    it(name, () => {
      const { doc } = expectOk(loadProjectFilesReset(files(name)))
      let checked = 0
      for (const planId of Object.keys(doc.plans)) {
        for (const input of expectOk(planOperationInputs(doc, planId, undefined, region2d))) {
          const built = toGeneratorInputs(input, region2d)
          // an operation the plan refuses has no request: nothing crosses
          if (built.isErr()) continue
          const req = built.unwrap()
          // as the worker gets it: cloned, then parsed by the task's input schema
          const sent = structuredClone(req)
          const parsed = expectOk(parseWith(GeneratorRequestSchema, sent, input.planOperationId))
          expect(parsed, input.planOperationId).toStrictEqual(sent)
          for (const k of kinds(req)) seen.add(k)
          checked++
        }
      }
      expect(checked).toBeGreaterThan(0)
    })

  // the other kinds go through the in-process workers' clone and parse in the plan tests
  it('the fixtures cover most generator kinds', () => {
    expect([...seen]).toEqual(
      expect.arrayContaining([
        'facing',
        'pocket',
        'regionPocket',
        'regionProfile',
        'drilling',
        'edgeChamfer',
        'decor',
      ]),
    )
  })
})
