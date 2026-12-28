// @module-tag heavy
// The bundled CLI, spawned with a temp --data-dir: one-shot save / --no-save, batch across lines,
// exit codes, tools, and stdout holding only results (no log lines).
// Spec: docs/architecture/llm-api.md#testing (CLI), #cli
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'
import { afterAll, describe, expect, inject, it } from 'vitest'
import { testStock } from '../../core/design/design.fixture'
import { ENCLOSURE_SECTIONS_SVG } from '../../core/design/enclosure-sections.testing'
import { ENCLOSURE_STL } from '../../core/design/stl.testing'
import { CODE_PRIMER } from '../../core/agent/primer'
import { fixtureFontBytes } from '../../core/text/font.fixture'
import { APP_ID, APP_NAME } from '../../shared/identity'
import { tempDir } from '../host/host.fixture'
import { INITIALIZE, INITIALIZED, spawnCli, toolCall } from './cli.fixture'

const t = tempDir('dfyom-cli-')
afterAll(() => t.cleanup())

interface Run {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
}

function cli(
  args: readonly string[],
  stdin = '',
  /** Runs once the first output arrived; stdin ends after it. */
  meanwhile?: () => void,
): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [inject('cliEntry'), ...args, '--data-dir', t.dir], {
      env: {
        ...process.env,
        DFYOM_TEST_WORKER_ENTRY: inject('productionWorkerEntry'),
        DFYOM_TEST_MACHINE_ENTRY: inject('machineEntry'),
        DFYOM_TEST_SCRIPT_ENTRY: inject('scriptEntry'),
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()))
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    if (meanwhile === undefined) child.stdin.end(stdin)
    else {
      child.stdin.write(stdin)
      child.stdout.once('data', () => {
        meanwhile()
        child.stdin.end()
      })
    }
  })
}

/** One-shot that must succeed; stdout is exactly one JSON value. */
async function ok(args: readonly string[]): Promise<unknown> {
  const r = await cli(args)
  expect(r.code, r.stderr).toBe(0)
  return JSON.parse(r.stdout) as unknown
}

const file = join(t.dir, 'cli.dfyom')
const ENCLOSURE = fileURLToPath(ENCLOSURE_STL)
const ENCLOSURE_SVG = fileURLToPath(ENCLOSURE_SECTIONS_SVG)

describe('dfyom CLI', () => {
  let stock = ''
  let partId = ''

  it('tools lists names and summaries; tools <name> prints the full descriptor', async () => {
    const list = await cli(['tools'])
    expect(list.code).toBe(0)
    expect(list.stdout).toMatch(/^design\.pocket\.add +Add a pocket/m)
    const one = (await ok(['tools', 'design.pocket.add'])) as Record<string, unknown>
    expect(one).toMatchObject({
      name: 'design.pocket.add',
      mcpName: 'design_pocket_add',
      outputSchema: { type: 'object' },
    })
  })

  it('api lists the functions, api <name> gives one, api all the index.d.ts (DF1591; llm-api.md#the-generated-api)', async () => {
    const list = await cli(['api'])
    expect(list.code, list.stderr).toBe(0)
    expect(list.stdout).toMatch(/^One function with its types: dfyom api <name>\. All of them/)
    expect(list.stdout).toMatch(/^design\.pocket\.add +\S/m)
    expect(list.stdout.length).toBeLessThan(60_000)
    const index = await cli(['api', 'all'])
    expect(index.code, index.stderr).toBe(0)
    expect(index.stdout).toContain('declare const dfyom: {')
    const one = await cli(['api', 'design.pocket.add'])
    expect(one.stdout).toMatch(/^\/\/ dfyom\.design\.pocket\.add\ntype DesignPocketAddArgs = \{/)
    const unknown = await cli(['api', 'nope.x'])
    expect(unknown.code).toBe(2)
    expect(unknown.stderr).toBe('command.unknown: nope.x is no function; see dfyom tools\n')
  })

  it('--new takes the units of the project (DF1591)', async () => {
    // a bare number is in the project's units: 2 in does not go into a 1 in board, 2 mm does
    const script = `const { partId } = await dfyom.design.part.add({ name: 'Lid', stock: {
  name: 'Ply', shape: 'block', length: '8 in', width: '5 in', thickness: '1 in',
  material: { name: 'Birch', class: 'sheetGood' } } })
const shape = { kind: 'rectangle', center: ['4 in', '2.5 in'], length: '2 in', width: '2 in' }
return dfyom.design.pocket.add({ partId, shape, depth: '2' }).then(() => 'fits', (e) => e.code)`
    const run = async (...units: string[]) => {
      const r = await cli(['exec', '-', '--new', 'Lid', ...units], script)
      expect(r.code, r.stderr).toBe(0)
      return (JSON.parse(r.stdout) as { value: unknown }).value
    }
    expect(await run()).toBe('fits')
    expect(await run('--units', 'inch')).not.toBe('fits')
    const other = await cli(['exec', '-', '--new', 'Lid', '--units', 'cm'], script)
    expect(other.code).toBe(2)
    expect(other.stderr).toContain('--units is mm or inch, not cm')
    const alone = await cli(['exec', '-', '--units', 'inch'], script)
    expect(alone.stderr).toContain('--units goes with --new')
  })

  it('--version prints the version alone (DU11)', async () => {
    const r = await cli(['--version'])
    expect(r).toMatchObject({ code: 0, stderr: '' })
    expect(r.stdout).toMatch(/^\d+\.\d+\.\d+\n$/)
  })

  it('help lists the help articles; help <id or alias> prints one as Markdown (DF229)', async () => {
    const index = await cli(['help'])
    expect(index.code, index.stderr).toBe(0)
    expect(index.stdout).toMatch(/^pull-off +Pull-off {2}\(Terms\)$/m)
    const one = await cli(['help', '$27'])
    expect(one.code, one.stderr).toBe(0)
    expect(one.stdout).toMatch(/^---\ntitle: \$27 /)
    const unknown = await cli(['help', 'nope'])
    expect(unknown.code).toBe(2)
    expect(unknown.stderr).toBe('command.unknown: no help article nope\n')
  })

  it('app-scope one-shot without a project (library is app data)', async () => {
    stock = (
      (await ok(['library.stock.add', JSON.stringify({ values: testStock() })])) as { id: string }
    ).id
    const listed = (await ok(['library.stock.list'])) as { items: { id: string }[] }
    expect(listed.items.map((i) => i.id)).toEqual([stock])
  })

  it('batch: one session across lines (revisions, undo/redo), saved as a new file', async () => {
    const lines = [
      {
        name: 'design.part.add',
        args: { name: 'Part', stockLibraryItemId: stock },
        expectedRevision: 0,
      },
      { name: 'design.part.list', args: {} },
      { name: 'nope.x.y', args: {} },
      'not json',
      { name: 'history.undo', args: {} },
      { name: 'history.redo', args: {} },
      { name: 'history.list', args: {} },
    ].map((l) => (typeof l === 'string' ? l : JSON.stringify(l)))
    const r = await cli(['batch', '--new', 'Batch', '--save-as', file], lines.join('\n'))
    const out = r.stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>)
    expect(out.map((o) => o['ok'])).toEqual([true, true, false, false, true, true, true])
    expect(out[0]).toMatchObject({ revision: 1 })
    partId = (out[0]?.['value'] as { partId: string }).partId
    expect(out[2]).toMatchObject({ error: { code: 'command.unknown' }, retryable: false })
    expect(out[3]).toMatchObject({ error: { code: 'input.malformed' } })
    expect(out[5]).toMatchObject({ revision: 3 })
    expect((out[6]?.['value'] as { undo: unknown[] }).undo).toHaveLength(1)
    expect(r.code).toBe(2) // the first failing line's exit code
    expect(existsSync(file)).toBe(true)
  })

  /** The part's name as a one-shot reads it from the saved project. */
  const partName = async () =>
    (
      (await ok(['design.part.get', JSON.stringify({ partId }), '--project', file])) as {
        part: { name: string }
      }
    ).part.name

  // Hardening DF626: each one-shot is a spawned CLI (≈ 1 s at load 60, 20× that at load 200),
  // so the flow is two tests of 5 and 3 spawns, each within the heavy budget
  it('one-shot on a project: saves on change, --no-save discards', async () => {
    const get = partName
    expect(await get()).toBe('Part')
    // opening is a read: the edit needs no query first; the change is saved, said on stderr
    // with the way out (DF196), stdout keeps only the result
    const kept = await cli([
      'design.part.update',
      JSON.stringify({ partId, name: 'Kept' }),
      '--project',
      file,
    ])
    expect(kept.code, kept.stderr).toBe(0)
    // the file as the project resolved it (a real path: /private/var on macOS)
    expect(kept.stderr).toMatch(/^saved \/\S*cli\.dfyom \(use --no-save to discard\)\n$/)
    expect(() => JSON.parse(kept.stdout) as unknown).not.toThrow()
    expect(await get()).toBe('Kept')
    const dropped = await cli([
      'design.part.update',
      JSON.stringify({ partId, name: 'Dropped' }),
      '--project',
      file,
      '--no-save',
    ])
    expect(dropped.code, dropped.stderr).toBe(0)
    expect(dropped.stderr).toBe('')
    expect(await get()).toBe('Kept')
  })

  it('a one-shot read answers as in batch, over MCP and in scripts: a summary, full on request (G7)', async () => {
    const copy = join(t.dir, 'reads.dfyom')
    writeFileSync(copy, readFileSync(file))
    const made = await cli(
      ['batch', '--project', copy],
      [
        { name: 'design.drilling.add', args: { partId, center: ['10', '10'], diameter: '5' } },
        {
          name: 'design.clones.add',
          args: {
            partId,
            source: { operationIds: ['drill1'] },
            rows: [{ kind: 'offset', count: 3, du: '10', dv: '0' }],
          },
        },
      ]
        .map((l) => `${JSON.stringify(l)}\n`)
        .join(''),
    )
    expect(made.code, made.stdout + made.stderr).toBe(0)
    const name = 'design.operation.list'
    const read = (more: object) =>
      ok([name, JSON.stringify({ partId, ...more }), '--project', copy]) as Promise<object>
    const batch = await cli(
      ['batch', '--project', copy],
      `${JSON.stringify({ name, args: { partId } })}\n`,
    )
    const line = JSON.parse(batch.stdout.split('\n')[0]!) as { value: object }
    const summary = await read({})
    expect(summary).toEqual(line.value)
    expect(summary).toHaveProperty('detail')
    expect(await read({ detail: 'full' })).not.toHaveProperty('detail')
    expect((await cli([name, '{"detail":"some"}', '--project', copy])).code).toBe(2)
  })

  it('the save at the end refuses a file that changed on disk; --replace-changed replaces it (EX4)', async () => {
    const before = readFileSync(file)
    const theirs = Buffer.concat([before, Buffer.from('another program was here')])
    const edit = (name: string) =>
      `${JSON.stringify({ name: 'design.part.update', args: { partId, name } })}\n`
    const run = (name: string, ...more: string[]) =>
      cli(['batch', '--project', file, ...more], edit(name), () => writeFileSync(file, theirs))
    const replaced = await run('Replaced', '--replace-changed')
    expect(replaced.code, replaced.stderr).toBe(0)
    expect(await partName()).toBe('Replaced')
    const refused = await run('Refused')
    expect(refused.code).not.toBe(0)
    expect(refused.stderr).toContain('--replace-changed')
    expect(readFileSync(file).equals(theirs)).toBe(true)
    // the refused changes are kept: answered from the next session
    writeFileSync(file, before)
    const listed = (await ok(['project.recovery.list'])) as { projects: { key: string }[] }
    for (const { key } of listed.projects)
      await ok([
        'project.recovery.resolve',
        JSON.stringify({ key, action: 'discard' }),
        '--confirm',
      ])
  })

  it('one-shot on a project: --no-save in the help; a stale --expected-revision is a conflict', async () => {
    const get = partName
    // the default save and --no-save are in the help (DF196)
    const help = await cli(['batch', '--help'])
    expect(help.stderr).toContain('--no-save discards the changes')
    // --json prints the ResultWire; a stale --expected-revision is a retryable conflict (3)
    const stale = await cli([
      'design.part.update',
      JSON.stringify({ partId, name: 'X' }),
      '--project',
      file,
      '--expected-revision',
      '9999',
      '--json',
    ])
    expect(stale.code).toBe(3)
    expect(JSON.parse(stale.stdout)).toMatchObject({
      ok: false,
      error: { code: 'command.conflict' },
      retryable: true,
    })
    expect(await get()).toBe('Kept')
  })

  it('exec runs a script on the project (saved on change), --read refuses edits, errors exit non-zero (llm-api.md#cli-exec)', async () => {
    const rename = `const { parts } = await dfyom.design.part.list({})
await dfyom.design.part.update({ partId: parts[0].id, name: 'Scripted' })
console.log('renamed')
return (await dfyom.design.part.get({ partId: parts[0].id })).part.name`
    const r = await cli(['exec', '-', '--project', file], rename)
    expect(r.code, r.stderr).toBe(0)
    expect(JSON.parse(r.stdout)).toMatchObject({
      value: 'Scripted',
      logs: ['renamed'],
      calls: 3,
      committed: ['design.part.update'],
      jobIds: [],
    })
    const name = (await ok(['design.part.get', JSON.stringify({ partId }), '--project', file])) as {
      part: { name: string }
    }
    expect(name.part.name).toBe('Scripted')
    // execute_read's rule: an edit is refused (permission, 4); the failure goes to stderr
    const read = await cli(['exec', '-', '--project', file, '--read'], rename)
    expect(read.code).toBe(4)
    expect(read.stdout).toBe('')
    expect(read.stderr).toMatch(
      /^permission\.denied: design\.part\.update: execute_read only reads/,
    )
    // --json: the structured error on stdout; a script fault is script.runtime (6)
    const thrown = await cli(['exec', '-', '--json'], 'throw new Error("boom")')
    expect(thrown.code).toBe(6)
    expect(JSON.parse(thrown.stdout)).toMatchObject({
      ok: false,
      error: { code: 'script.runtime' },
      calls: 0,
    })
    expect((await cli(['exec'])).code).toBe(2)
    expect((await cli(['exec', join(t.dir, 'missing.js')])).code).toBe(2)
  })

  it('exec saves nothing after a failed script, unless with --save-failed (G1, llm-api.md#cli-exec)', async () => {
    const half = `const { parts } = await dfyom.design.part.list({})
await dfyom.design.part.update({ partId: parts[0].id, name: 'Half done' })
throw new Error('boom')`
    const before = readFileSync(file)
    const failed = await cli(['exec', '-', '--project', file], half)
    expect(failed.code).toBe(6)
    expect(failed.stderr).toContain('not saved: the script failed')
    expect(failed.stderr).toContain('--save-failed')
    expect(readFileSync(file).equals(before)).toBe(true)
    // nothing is left behind to recover: the run is as if it had not been
    expect(await ok(['project.recovery.list'])).toEqual({ projects: [] })
    // a new project is not written either
    const made = join(t.dir, 'made.dfyom')
    const fresh = await cli(
      ['exec', '-', '--new', 'Made', '--save-as', made],
      'throw new Error("x")',
    )
    expect(fresh.code).toBe(6)
    expect(existsSync(made)).toBe(false)
    const both = await cli(['exec', '-', '--project', file, '--save-failed', '--no-save'], half)
    expect(both.code).toBe(2)
    // asked for, the committed calls are kept
    const kept = await cli(['exec', '-', '--project', file, '--save-failed'], half)
    expect(kept.code).toBe(6)
    expect(kept.stderr).toContain('saved ')
    const name = (await ok(['design.part.get', JSON.stringify({ partId }), '--project', file])) as {
      part: { name: string }
    }
    expect(name.part.name).toBe('Half done')
  })

  it('mcp --tools: unknown modes and --areas with code mode are usage errors', async () => {
    const bad = await cli(['mcp', '--tools', 'some'])
    expect(bad.code).toBe(2)
    expect(bad.stderr).toMatch(/^input\.malformed: --tools must be code or all/)
    const mixed = await cli(['mcp', '--tools', 'code', '--areas', 'design'])
    expect(mixed.code).toBe(2)
  })

  it('imports an STL reference (the real enclosure file), saves and reopens it', async () => {
    const big = { ...testStock(), length: '300', width: '200', thickness: '50' }
    const bigStock = (
      (await ok(['library.stock.add', JSON.stringify({ values: big })])) as {
        id: string
      }
    ).id
    const refFile = join(t.dir, 'reference.dfyom')
    const lines = [
      { name: 'design.part.add', args: { name: 'Base', stockLibraryItemId: bigStock } },
    ].map((l) => JSON.stringify(l))
    const first = await cli(['batch', '--new', 'Ref', '--save-as', refFile], lines.join('\n'))
    expect(first.code, first.stderr).toBe(0)
    const pid = (JSON.parse(first.stdout) as { value: { partId: string } }).value.partId
    // a separate invocation: import into the saved project, saved on change
    const imported = (await ok([
      'design.reference.import',
      JSON.stringify({ partId: pid, path: ENCLOSURE }),
      '--project',
      refFile,
    ])) as { referenceId: string; sourceUnit: string; warnings: { code: string }[] }
    expect(imported.sourceUnit).toBe('mm')
    expect(imported.warnings.map((w) => w.code)).toEqual(['reference.unitGuessed'])
    // reopened from the file: the record and its asset came back
    const listed = (await ok([
      'design.reference.list',
      JSON.stringify({ partId: pid }),
      '--project',
      refFile,
    ])) as {
      references: { id: string; asset: { triangles: number }; placed: { max: { z: number } } }[]
    }
    expect(listed.references).toHaveLength(1)
    expect(listed.references[0]).toMatchObject({
      id: imported.referenceId,
      asset: { triangles: 49_806 },
    })
    expect(listed.references[0]!.placed.max.z).toBeCloseTo(0, 3)
    const entries = unzipSync(readFileSync(refFile))
    expect(Object.keys(entries).filter((n) => n.startsWith('assets/'))).toHaveLength(1)
  })

  it('imports an SVG drawing as shapes (the enclosure sections) through the worker pool', async () => {
    const svgFile = join(t.dir, 'shapes.dfyom')
    const line = JSON.stringify({
      name: 'design.part.add',
      args: { name: 'Base', stockLibraryItemId: stock },
    })
    const first = await cli(['batch', '--new', 'Svg', '--save-as', svgFile], line)
    expect(first.code, first.stderr).toBe(0)
    const pid = (JSON.parse(first.stdout) as { value: { partId: string } }).value.partId
    const imported = (await ok([
      'design.shape.import',
      JSON.stringify({ partId: pid, path: ENCLOSURE_SVG }),
      '--project',
      svgFile,
    ])) as { shapeIds: string[]; report: { unit: string; imported: Record<string, number> } }
    expect(imported.shapeIds).toEqual(['shape1', 'shape2'])
    expect(imported.report).toMatchObject({ unit: 'mm', imported: { path: 2 } })
    const listed = (await ok([
      'design.shape.list',
      JSON.stringify({ partId: pid }),
      '--project',
      svgFile,
    ])) as { shapes: { name: string; kind: string }[] }
    expect(listed.shapes.map((x) => [x.name, x.kind])).toEqual([
      ['outline', 'region'],
      ['cavity', 'region'],
    ])
  })

  it('pockets a text in a font file through the worker pool (docs/modes/text.md#reading-font-files)', async () => {
    const textFile = join(t.dir, 'text.dfyom')
    const font = join(t.dir, 'Test Sans.otf')
    writeFileSync(font, fixtureFontBytes())
    const line = JSON.stringify({
      name: 'design.part.add',
      args: { name: 'Sign', stockLibraryItemId: stock },
    })
    const first = await cli(['batch', '--new', 'Text', '--save-as', textFile], line)
    expect(first.code, first.stderr).toBe(0)
    const pid = (JSON.parse(first.stdout) as { value: { partId: string } }).value.partId
    expect(
      await ok([
        'design.text.set',
        JSON.stringify({ partId: pid, text: 'HO', font: { file: font }, height: '20 mm' }),
        '--project',
        textFile,
      ]),
    ).toMatchObject({ featureId: 'text1', operationIds: ['text1_pocket'] })
    const zip = unzipSync(readFileSync(textFile))
    expect(Object.keys(zip).filter((n) => /^assets\/[0-9a-f]{64}\.otf$/.test(n))).toHaveLength(1)
  })

  it('exit codes: usage and input 2, permission 4', async () => {
    expect((await cli([])).code).toBe(2)
    expect((await cli(['--bogus'])).code).toBe(2)
    expect((await cli(['nope.x.y'])).code).toBe(2)
    expect((await cli(['design.part.list', '{bad'])).code).toBe(2)
    const noProject = await cli(['design.part.list'])
    expect(noProject.code).toBe(2)
    expect(noProject.stderr).toContain('(noProject)')
    expect((await cli(['plan.toolpath.generate', '{}', '--no-wait'])).code).toBe(2)
    // --connect takes an instance id only if one follows; none is running here
    const connect = await cli(['project.list', '--connect'])
    expect(connect.code).toBe(2)
    expect(connect.stderr).toContain(`no running ${APP_NAME} instance`)
    const denied = await cli(['run.machine.unlock', '{}', '--project', file])
    expect(denied.code).toBe(4)
    expect(denied.stdout).toBe('')
  })

  it('stdout holds only results, never log lines (even at debug)', async () => {
    const r = await cli(['library.stock.list', '--log-level', 'debug'])
    expect(r.code).toBe(0)
    expect(() => JSON.parse(r.stdout) as unknown).not.toThrow()
    expect(r.stdout).not.toMatch(/"level":/)
  })

  it('dfyom mcp exits 0 at the end of stdin', async () => {
    const r = await cli(['mcp'])
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('')
  })

  it('a reader that closes the pipe (`dfyom tools | head`) is no error (DU19)', async () => {
    const child = spawn(process.execPath, [inject('cliEntry'), 'tools', '--data-dir', t.dir], {
      env: {
        ...process.env,
        DFYOM_TEST_WORKER_ENTRY: inject('productionWorkerEntry'),
        DFYOM_TEST_MACHINE_ENTRY: inject('machineEntry'),
        DFYOM_TEST_SCRIPT_ENTRY: inject('scriptEntry'),
      },
    })
    child.stdout.destroy()
    let stderr = ''
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()))
    const code = await new Promise((resolve) => child.on('close', resolve))
    expect(stderr).toBe('')
    expect(code).toBe(0)
  })

  it('primer prints the primer or a topic; an unknown topic lists them (AI4)', async () => {
    expect((await cli(['primer'])).stdout).toBe(`${CODE_PRIMER}\n`)
    expect((await cli(['primer', 'frames'])).stdout).toContain('Frames (mm)')
    const r = await cli(['primer', 'nope'])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('frames, operations')
  })

  it('stderr carries the code: message line only; --log-level adds the log copy', async () => {
    const plain = await cli(['nope.x.y'])
    expect(plain.stderr).toBe(`command.unknown: nope.x.y is no function; see ${APP_ID} tools\n`)
    const logged = await cli(['design.part.list', '--log-level', 'warn'])
    expect(logged.stderr).toMatch(/"level":40/)
    expect(logged.stderr).toContain('input.malformed: design.part.list: no project is bound')
  })

  it('dfyom mcp answers a call still in flight when stdin ends', async () => {
    const p = spawnCli(['mcp'], t.dir)
    p.send(INITIALIZE)
    expect((await p.next())['id']).toBe(1)
    p.send(INITIALIZED)
    p.send(toolCall(2, 'project_create', { name: 'Late', unitSystem: 'mm' }))
    p.end()
    const answer = (await p.next()) as { id: number; result: { isError: boolean } }
    expect(answer).toMatchObject({ id: 2, result: { isError: false } })
    expect((await p.exited).code).toBe(0) // the unchanged untitled project is removed
  })

  /** Projects of the data dir that still hold a lock file (a dead lock = a crashed instance). */
  const locks = () =>
    existsSync(join(t.dir, 'projects'))
      ? readdirSync(join(t.dir, 'projects')).filter((k) =>
          existsSync(join(t.dir, 'projects', k, 'lock.json')),
        )
      : []

  it('batch: unsaved projects are named on stderr and the exit code is 6', async () => {
    const lines = [
      { name: 'project.create', args: { name: 'Unsaved', unitSystem: 'mm' } },
      { name: 'design.part.add', args: { name: 'P', stockLibraryItemId: stock } },
    ].map((l) => JSON.stringify(l))
    const r = await cli(['batch'], lines.join('\n'))
    expect(
      r.stdout
        .trim()
        .split('\n')
        .map((l) => (JSON.parse(l) as { ok: boolean }).ok),
    ).toEqual([true, true])
    expect(r.code).toBe(6)
    expect(r.stderr).toMatch(/^unsaved changes kept for recovery: Unsaved \(/m)
    expect(locks()).toEqual([])
  })

  it('batch: "apply": false leaves an edit pending until a project.apply line', async () => {
    const p = spawnCli(['batch'], t.dir)
    const send = async (line: object) => {
      p.send(line)
      return (await p.next()) as { ok: boolean; value: unknown; applied?: unknown }
    }
    expect(
      (await send({ name: 'project.create', args: { name: 'Pending', unitSystem: 'mm' } })).ok,
    ).toBe(true)
    // an empty part has no derived work: never pending (apply.md § What is pending)
    const part = await send({
      name: 'design.part.add',
      args: { name: 'P', stockLibraryItemId: stock },
      apply: false,
    })
    expect(part.applied).toBeUndefined()
    expect((await send({ name: 'project.pending.get', args: {} })).value).toMatchObject({
      count: 0,
    })
    const { partId } = part.value as { partId: string }
    const facing = await send({
      name: 'design.facing.add',
      args: { partId, depth: '0.5' },
      apply: false,
    })
    expect(facing.ok).toBe(true)
    expect(facing.applied).toBeUndefined()
    expect((await send({ name: 'project.pending.get', args: {} })).value).toMatchObject({
      count: 1,
    })
    expect((await send({ name: 'project.apply', args: {} })).value).toMatchObject({ changes: 1 })
    expect((await send({ name: 'project.pending.get', args: {} })).value).toMatchObject({
      count: 0,
    })
    p.kill('SIGTERM')
    await p.exited
  })

  it('SIGTERM shuts down under control: locks released, unsaved changes recoverable, 143', async () => {
    const p = spawnCli(['batch'], t.dir)
    p.send({ name: 'project.create', args: { name: 'Signalled', unitSystem: 'mm' } })
    expect((await p.next())['ok']).toBe(true)
    p.send({ name: 'design.part.add', args: { name: 'P', stockLibraryItemId: stock } })
    expect((await p.next())['ok']).toBe(true)
    expect(locks()).toHaveLength(1)
    p.kill('SIGTERM')
    const exit = await p.exited
    expect(exit.code).toBe(143)
    expect(exit.stderr).toMatch(/unsaved changes kept for recovery: Signalled/)
    expect(locks()).toEqual([])
    const listed = (await ok(['project.recovery.list'])) as { projects: unknown[] }
    expect(listed.projects.length).toBeGreaterThanOrEqual(2)
  })
})
