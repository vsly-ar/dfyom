// @module-tag heavy
// Code mode end to end: an SDK client spawns `dfyom mcp` (the bundled CLI, temp data dir) and runs
// the v0.4-llm-first exit flow (X1, exit-criteria.llm-first.fixture.ts) as two `execute` scripts
// around the classic `run_connection_open`: script 1 builds the library, the part from its STL
// reference (every dimension computed in the script from the reference tools' results), the plan,
// toolpaths and workholding; script 2 exports both setups. The programs equal the X1 goldens
// byte for byte; machine commands from a script are refused.
// Spec: docs/architecture/llm-api.md#amendment-code-mode-df186, docs/plans/proposal-code-execution-mcp.md
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterAll, describe, expect, inject, it } from 'vitest'
import { EXIT_STOCK } from '../../core/design/enclosure-exit.testing'
import { withoutAppVersion } from '../../core/post/plan-export'
import { GOLDEN_LLM_FIRST, MACHINE, TOOLS } from './exit-criteria.llm-first.fixture'
import { ENCLOSURE_STL } from './exit-criteria.v02.fixture'

const dir = mkdtempSync(join(tmpdir(), 'dfyom-code-mode-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

interface ToolResult {
  isError?: boolean
  structuredContent?: Record<string, unknown> & {
    value?: unknown
    error?: { code: string; issues: { rule: string }[] }
  }
  content: { text: string }[]
}

/** Script 1: library → part from the reference → design → plan → toolpaths → workholding. */
const BUILD = `
const C = __CONSTANTS__
const r3 = (v: number) => Math.round(v * 1000) / 1000
const mid = (a: number, b: number) => r3((a + b) / 2)

const stock = (await dfyom.library.stock.add({ values: C.stock })).id
for (const t of C.tools) await dfyom.library.tool.add({ values: t })
const machine = (await dfyom.library.machine.add({ values: C.machine })).id
const created = await dfyom.project.create({ name: 'Enclosure base', unitSystem: 'mm' })
const { partId } = await dfyom.design.part.add({
  name: 'Base', stockLibraryItemId: stock, expectedRevision: created.revision,
})
await dfyom.design.reference.import({ partId, path: C.stl, sourceUnit: 'mm' })
const find = (args: object) => dfyom.design.reference.find({ partId, ...args } as any) as Promise<any>

// levels from both faces, the bottom holes, the steps' sections
const { levels } = await find({ kind: 'levels' })
const fromTop = levels.filter((l: any) => l.facing === 'face')
const fromBottom = levels
  .filter((l: any) => l.facing === 'opposite')
  .sort((a: any, b: any) => a.depthFromOpposite - b.depthFromOpposite)
const cavityFloor = Math.max(...fromTop.map((l: any) => l.depth))
const facingDepth = fromBottom[0].depthFromOpposite
const thickness = fromBottom[0].depth + facingDepth
const holes = await find({ kind: 'holes', face: 'stock.bottom' })
const group = holes.groups[0]
const steps = fromBottom.slice(1).map((l: any) => l.depthFromOpposite).filter((d: number) => d !== group.size.depth)
const section = (face: string, depth: number) => find({ kind: 'section', face, depth: String(depth) })
const outer = (s: any) => s.loops.find((l: any) => l.role === 'outer')
const bottomDepths = [facingDepth, ...steps]
const stepLoops = []
for (let k = 0; k < steps.length; k++) {
  const lo = bottomDepths[k]
  const next = fromBottom.find((l: any) => l.depthFromOpposite > lo).depthFromOpposite
  stepLoops.push(outer(await section('stock.bottom', mid(lo, next))))
}
const outlineDepth = mid(steps.at(-1), thickness)
const outlineLoop = outer(await section('stock.bottom', outlineDepth))

// shapes from sections, then the operations
const shapeFrom = (from: object) => dfyom.design.shape.import({ partId, from } as any) as Promise<any>
const topBand = mid(0, cavityFloor)
const outline = await shapeFrom({ depth: String(topBand), loops: 'outer' })
const cavity = await shapeFrom({ depth: String(topBand), loops: 'holes' })
const outlineBelow = await shapeFrom({ face: 'stock.bottom', depth: String(outlineDepth), loops: 'outer' })
const placed = (r: any, shapeId = r.shapeIds[0], inset = 0) => {
  const at = r.section.shapes[0].placeAt
  return {
    shape: { kind: 'named', shapeId, center: at.center.map((c: number) => String(r3(c + inset))) },
    anchor: at.anchor,
  }
}
await dfyom.design.pocket.add({ partId, ...placed(cavity), depth: String(cavityFloor) } as any)
await dfyom.design.profile.add({ partId, side: 'outside', ...placed(outline), tabs: C.tabs } as any)
const facing = await dfyom.design.facing.add({ partId, on: 'stock.bottom', depth: String(facingDepth) })
for (const [k, loop] of stepLoops.entries()) {
  const gaps = [
    loop.bounds[0][0] - outlineLoop.bounds[0][0],
    loop.bounds[0][1] - outlineLoop.bounds[0][1],
    outlineLoop.bounds[1][0] - loop.bounds[1][0],
    outlineLoop.bounds[1][1] - loop.bounds[1][1],
  ]
  const inset = r3(gaps.reduce((a, b) => a + b, 0) / 4)
  const offset = await dfyom.design.shape.add({
    partId,
    name: 'Step ' + (k + 1),
    items: [{ kind: 'offset', op: 'add', shapeId: outlineBelow.shapeIds[0], distance: String(inset), direction: 'inward' }],
  } as any)
  await dfyom.design.profile.add({
    partId, side: 'outside', on: 'stock.bottom', ...placed(outlineBelow, offset.shapeId, inset), depth: String(steps[k]),
  } as any)
}
// the holes as the finder suggests (its command by name), on the facing's floor, with their Clones
const suggest = group.suggest
const command = suggest.command.split('.').reduce((o: any, k: string) => o[k], dfyom)
const hole = await command({ partId, ...suggest.args, on: facing.operationId + '.floor' })
await dfyom.design.clones.add({ partId, source: { featureId: hole.featureId }, rows: suggest.clones.rows } as any)

// plan, toolpaths, workholding on both setups, toolpaths again
const { planId } = await dfyom.plan.create({ partId, machineLibraryItemId: machine })
const { plan } = (await dfyom.plan.get({ planId })) as any
const generate = async () => {
  const { jobId } = await dfyom.plan.toolpath.generate({ planId })
  for (;;) {
    const job: any = await dfyom.job.wait({ jobId, timeoutSeconds: 120 })
    if (job.state !== 'finished') continue
    if (!job.outcome.ok) throw new Error('toolpaths failed: ' + JSON.stringify(job.outcome))
    return
  }
}
await generate()
const [first, second] = plan.setups
await dfyom.plan.workholding.set({ planId, setupId: first.id, auto: 'toeClamps' } as any)
await dfyom.plan.workholding.set({ planId, setupId: second.id, copyFrom: first.id } as any)
await generate()
const { warnings } = (await dfyom.plan.warning.list({ planId, detail: 'full' })) as any
console.log('setups', plan.setups.length)
return {
  planId,
  setups: plan.setups.map((s: any) => s.id),
  errors: warnings.filter((w: any) => w.severity === 'error').length,
}
`

/** Script 2: export both setups. */
const EXPORT = `
const { planId, setups, dir } = __CONSTANTS__
const out = []
for (const [i, setupId] of setups.entries()) {
  const target = dir + '/code-mode-' + (i + 1) + '.nc'
  const r = await dfyom.plan.export({ planId, setupId, target })
  out.push({ target, softLimitChecked: r.softLimitChecked })
}
return out
`

const withConstants = (code: string, c: unknown) => code.replace('__CONSTANTS__', JSON.stringify(c))

describe('code mode: the X1 flow as scripts through dfyom mcp', () => {
  it('builds, plans and exports byte-equal to the X1 goldens; machine commands stay classic', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [inject('cliEntry'), 'mcp', '--data-dir', dir],
      env: {
        ...(process.env as Record<string, string>),
        DFYOM_TEST_WORKER_ENTRY: inject('productionWorkerEntry'),
        DFYOM_TEST_MACHINE_ENTRY: inject('machineEntry'),
        DFYOM_TEST_SCRIPT_ENTRY: inject('scriptEntry'),
      },
      stderr: 'pipe',
    })
    const stderr: string[] = []
    transport.stderr?.on('data', (d: Buffer) => stderr.push(d.toString()))
    const client = new Client({ name: 'code-mode-test', version: '1.0.0' })
    await client.connect(transport)
    try {
      const tool = async (name: string, args: Record<string, unknown>) =>
        (await client.callTool({ name, arguments: args }, undefined, {
          timeout: 400_000,
        })) as ToolResult
      // the agent reads the API first
      const found = await tool('api_search', { names: ['plan.workholding.set'] })
      expect(JSON.stringify(found.structuredContent)).toContain('PlanWorkholdingSetArgs')

      const built = await tool('execute', {
        code: withConstants(BUILD, {
          stock: EXIT_STOCK,
          tools: TOOLS,
          machine: MACHINE,
          stl: ENCLOSURE_STL,
          tabs: { count: '4', width: '8', thickness: '8' },
        }),
        timeoutSeconds: 300,
      })
      expect(built.isError, `${built.content[0]?.text}\n${stderr.join('')}`).toBe(false)
      const plan = built.structuredContent!.value as {
        planId: string
        setups: string[]
        errors: number
      }
      expect(plan.setups).toHaveLength(2)
      expect(plan.errors).toBe(0)
      expect(built.structuredContent!['logs']).toEqual(['setups 2'])
      expect(built.structuredContent!['calls']).toBeGreaterThan(30)

      // machine commands from a script are refused; the classic tool opens the connection
      const refused = await tool('execute', {
        code: `await dfyom.run.connection.open({ target: 'virtual', planId: ${JSON.stringify(plan.planId)} })`,
      })
      expect(refused.structuredContent?.error?.code).toBe('permission.denied')
      expect(refused.structuredContent?.error?.issues[0]?.rule).toBe('fromScript')
      const opened = await tool('run_connection_open', {
        target: 'virtual',
        planId: plan.planId,
        timeScale: 'max',
        prepare: true,
      })
      expect(opened.isError, opened.content[0]?.text).toBe(false)

      const exported = await tool('execute', {
        code: withConstants(EXPORT, { ...plan, dir }),
      })
      expect(exported.isError, exported.content[0]?.text).toBe(false)
      const files = exported.structuredContent!.value as {
        target: string
        softLimitChecked: boolean
      }[]
      for (const [i, f] of files.entries()) {
        expect(f.softLimitChecked).toBe(true)
        const golden = readFileSync(resolve(import.meta.dirname, GOLDEN_LLM_FIRST[i]!), 'utf8')
        expect(withoutAppVersion(readFileSync(f.target, 'utf8'))).toBe(golden)
      }
      await tool('run_connection_close', {})
      const saved = await tool('project_save', { target: join(dir, 'code-mode.dfyom') })
      expect(saved.isError, saved.content[0]?.text).toBe(false)
    } finally {
      await client.close()
    }
  }, 600_000)
})
