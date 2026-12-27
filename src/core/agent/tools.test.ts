// @module-tag heavy
// Tool mapping: names, parity with both registries, annotations, size budget, compact schemas.
// Spec: docs/architecture/llm-api.md#testing (Mapping (core))
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { expectOk } from '../../shared/testing/result'
import { parseArgs } from '../commands/args'
import { toolDescriptor } from '../commands/json-schema'
import { createAppScopeRegistry, createProjectRegistry } from '../commands/registry'
import { ToolChangeDtoSchema, ToolSetterDtoSchema } from '../library/machine.dto'
import { SESSION_TOOLS } from './session'
import {
  agentToolNames,
  buildAgentTool,
  buildAgentTools,
  compactSchema,
  EXPECTED_REVISION,
  filterAreas,
  fromMcpName,
  mcpToolList,
  TOOLS_LIST_BUDGET_CHARS,
  toMcpName,
  type AgentTool,
  type JsonObject,
  equivalentShortForms,
  listedAnnotations,
  withNullableTypes,
  withoutConstTypes,
  withoutEnumTypes,
  withoutRepeatedDescriptions,
  describedOn,
  withoutImpliedTypes,
  withoutNoOpKeywords,
  withoutValidationOnlyKeywords,
} from './tools'
import { guideAll } from './primer'

const registries = () => ({
  app: expectOk(createAppScopeRegistry()),
  project: expectOk(createProjectRegistry()),
})
const allTools = () => expectOk(buildAgentTools(registries(), SESSION_TOOLS))
const tool = (tools: AgentTool[], name: string) => {
  const t = tools.find((x) => x.name === name)
  expect(t, name).toBeDefined()
  return t!
}

/** Inlines `$ref`s to `#/$defs/…` (siblings such as `description` win over the definition's). */
function expand(node: unknown, defs: JsonObject): unknown {
  if (Array.isArray(node)) return node.map((n) => expand(n, defs))
  if (typeof node !== 'object' || node === null) return node
  const o = node as JsonObject
  if (typeof o['$ref'] === 'string') {
    const { $ref, ...rest } = o
    const target = defs[($ref as string).replace('#/$defs/', '')]
    return { ...(expand(target, defs) as JsonObject), ...(expand(rest, defs) as JsonObject) }
  }
  return Object.fromEntries(
    Object.entries(o)
      .filter(([k]) => k !== '$defs')
      .map(([k, v]) => [k, expand(v, defs)]),
  )
}

// what the instructions and the guide say together (primer.ts)
const GUIDE = guideAll('all')

describe('agent tools', () => {
  it('the name mapping is bijective for every registry and session name', () => {
    const tools = allTools()
    const mcp = new Set(tools.map((t) => t.mcpName))
    expect(mcp.size).toBe(tools.length)
    for (const t of tools) {
      expect(t.name).not.toContain('_')
      expect(fromMcpName(toMcpName(t.name))).toBe(t.name)
      expect(t.mcpName).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
    }
  })

  it('the tool list equals both registries plus the session tools (parity is structural)', () => {
    const { app, project } = registries()
    const names = allTools().map((t) => t.name)
    // v0.5 Q229: UI-first commands (`agentTool: false`) are no tools
    const tool = (c: { agentTool?: false }) => c.agentTool !== false
    expect(names).toEqual([
      ...app.commands.filter(tool).map((c) => c.name),
      ...app.queries.map((q) => q.name),
      ...project.commands.filter(tool).map((c) => c.name),
      ...project.queries.map((q) => q.name),
      ...SESSION_TOOLS.map((s) => s.name),
    ])
    expect(project.commands.map((c) => c.name)).toContain('run.machine.spindle')
    expect(names).not.toContain('run.machine.spindle')
    // DF243: the spindle stop in a feed hold is UI-only
    expect(project.commands.map((c) => c.name)).toContain('run.machine.holdSpindle')
    expect(names).not.toContain('run.machine.holdSpindle')
    // DF172 R2 (RQ11): the tool setter probe is UI-only too
    expect(project.commands.map((c) => c.name)).toContain('run.machine.probeSetter')
    expect(names).not.toContain('run.machine.probeSetter')
    // names are unique across both registries and the session tools
    expect(new Set(names).size).toBe(names.length)
    expect(names).toEqual(
      expect.arrayContaining(['project.open', 'library.tool.add', 'history.list', 'job.wait']),
    )
  })

  it('no command, query or tool schema has an arg named expectedRevision (the primer has it)', () => {
    const { app, project } = registries()
    for (const def of [...app.commands, ...app.queries, ...project.commands, ...project.queries]) {
      const schema = expectOk(toolDescriptor(def)).inputSchema
      expect(Object.keys((schema['properties'] as object) ?? {}), def.name).not.toContain(
        EXPECTED_REVISION,
      )
    }
    for (const t of allTools())
      expect(Object.keys((t.inputSchema['properties'] as object) ?? {}), t.name).not.toContain(
        EXPECTED_REVISION,
      )
    expect(GUIDE).toContain(EXPECTED_REVISION)
  })

  it('every input schema is an object schema', () => {
    for (const t of allTools()) expect(t.inputSchema['type'], t.name).toBe('object')
  })

  it('derives annotations and kind lines from the definitions', () => {
    const tools = allTools()
    expect(tool(tools, 'design.part.list')).toMatchObject({
      annotations: { readOnlyHint: true, idempotentHint: true },
    })
    // an async query (ADR 0021) is a read-only tool like any query
    expect(tool(tools, 'design.reference.find')).toMatchObject({
      annotations: { readOnlyHint: true, idempotentHint: true },
    })
    expect(tool(tools, 'design.pocket.add')).toMatchObject({
      annotations: { destructiveHint: false },
      description: expect.stringMatching(/ Undoable\.$/),
    })
    // effect with confirm → destructive
    expect(tool(tools, 'library.tool.remove').annotations).toEqual({ destructiveHint: true })
    expect(tool(tools, 'library.tool.add')).toMatchObject({
      annotations: { destructiveHint: false },
      description: expect.stringMatching(/Not undoable \(app data\)\.$/),
    })
    expect(tool(tools, 'project.recovery.list')).toMatchObject({
      annotations: { readOnlyHint: true, idempotentHint: true },
      description: expect.stringMatching(/Read-only\.$/),
    })
    expect(tool(tools, 'plan.toolpath.generate').description).toMatch(/Starts a job\.$/)
    // machine commands: destructive, open world
    expect(tool(tools, 'run.machine.home').annotations).toMatchObject({
      destructiveHint: true,
      openWorldHint: true,
    })
    expect(tool(tools, 'run.machine.reset').description).toContain(
      'Runs immediately, past the queue.',
    )
    expect(tool(tools, 'job.abort').description).toContain('Runs immediately')
    expect(tool(tools, 'job.wait').annotations).toEqual({
      readOnlyHint: true,
      idempotentHint: true,
    })
    expect(tool(tools, 'project.bind').annotations).toEqual({
      destructiveHint: false,
      idempotentHint: true,
    })
  })

  it('--areas keeps the listed areas, the session tools and history/job', () => {
    const tools = allTools()
    const design = filterAreas(tools, ['design'])
    const areas = new Set(design.map((t) => t.area))
    expect([...areas].sort()).toEqual(['design', 'history', 'job', 'project'])
    expect(design.filter((t) => t.area === 'project').map((t) => t.scope)).toEqual(
      expect.arrayContaining(['session']),
    )
    expect(design.some((t) => t.name === 'project.open')).toBe(false)
    expect(filterAreas(tools, undefined)).toHaveLength(tools.length)
  })

  it(`tools/list stays under the size budget (${TOOLS_LIST_BUDGET_CHARS} chars)`, () => {
    const size = JSON.stringify({ tools: mcpToolList(allTools()) }).length
    expect(size).toBeLessThan(TOOLS_LIST_BUDGET_CHARS)
  })

  it('EB1: edge breaks are listed; the plain chamfer tools stay callable, unlisted', () => {
    const tools = allTools()
    const listed = mcpToolList(tools).map((t) => t.name)
    expect(listed).toContain('design_edgeBreak_add')
    expect(listed).toContain('design_edgeBreak_update')
    expect(listed).not.toContain('design_chamfer_add')
    expect(listed).not.toContain('design_chamfer_update')
    // still tools (MCP calls, CLI, code mode): their full schemas and descriptions
    const add = tool(tools, 'design.chamfer.add')
    expect(add.listed).toBe(false)
    expect(JSON.stringify(add.inputSchema)).toContain('Earlier drilling, pocket, profile or Line')
  })

  it('construction surfaces are in the output schemas only (DF118 V2, construction-surfaces.md#agent-api)', () => {
    const tools = allTools()
    for (const name of ['design.warning.list', 'design.part.evaluate']) {
      const t = tool(tools, name)
      expect(JSON.stringify(t.outputSchema)).toContain('"construction"')
      expect(JSON.stringify(t.inputSchema)).not.toContain('construction')
    }
    expect(JSON.stringify({ tools: mcpToolList(tools) })).not.toContain('consumedBy')
    expect(GUIDE).toContain('construction surface')
  })

  it('the primer names the import loop (v0.6 IM9, import.md#agent-api)', () => {
    const line = GUIDE.split('\n').find((l) => l.startsWith('- Import'))
    expect(line).toBeDefined()
    for (const s of [
      'design_shape_import',
      'design_reference_import',
      'kind: "operations"',
      'suggest.from',
      'design_reference_compare',
      'design_source_list',
    ])
      expect(line).toContain(s)
  })

  it('tools/list has no output schema, no title and no safe-integer bounds', () => {
    const list = mcpToolList(allTools())
    expect(JSON.stringify(list)).not.toContain(String(Number.MAX_SAFE_INTEGER))
    for (const t of list) {
      expect(t).not.toHaveProperty('outputSchema')
      expect(t).not.toHaveProperty('title')
    }
  })

  it('tools/list has no record-id patterns and no validation-only string bounds (A8)', () => {
    const text = JSON.stringify(mcpToolList(allTools()))
    expect(text).not.toContain('"minLength":1,')
    expect(text).not.toMatch(/"maxLength":(12\d|1[3-9]\d|[2-9]\d\d|\d{4,})\b/)
    expect(text).not.toContain('{1,128}')
    expect(text).not.toContain('^shape[')
    // constraints an agent needs stay: enums, required keys, item counts, short length limits
    expect(text).toContain('"enum":')
    expect(text).toContain('"maxItems":20')
    expect(text).toContain('"maxLength":64')
    const b = withoutValidationOnlyKeywords({
      type: 'string',
      pattern: '^[a-z0-9_-]{1,120}$',
      minLength: 1,
      maxLength: 256,
    })
    expect(b).toEqual({ type: 'string' })
    expect(
      withoutValidationOnlyKeywords({ type: 'string', pattern: '^x$', maxLength: 60 }),
    ).toEqual({ type: 'string', pattern: '^x$', maxLength: 60 })
    // headroom 6: list bounds no sensible call hits, as the string ones; tuple lengths stay
    expect(withoutValidationOnlyKeywords({ type: 'array', minItems: 1, maxItems: 1000 })).toEqual({
      type: 'array',
    })
    expect(withoutValidationOnlyKeywords({ type: 'array', minItems: 1, maxItems: 1 })).toEqual({
      type: 'array',
      minItems: 1,
      maxItems: 1,
    })
    expect(withoutValidationOnlyKeywords({ type: 'array', maxItems: 64 })).toEqual({
      type: 'array',
      maxItems: 64,
    })
    expect(text).not.toContain('"minItems":1,')
    expect(text).not.toContain('"maxItems":1000')
  })

  it('compact schemas are equivalent to the generated ones', () => {
    const { app, project } = registries()
    for (const def of [...app.commands, ...app.queries, ...project.commands, ...project.queries]) {
      const d = expectOk(toolDescriptor(def))
      for (const s of [d.inputSchema, d.listedInputSchema, d.outputSchema]) {
        const { $schema: _, ...plain } = equivalentShortForms(s)
        if (JSON.stringify(plain).includes('"$ref"')) continue // recursive: kept as generated
        const compact = compactSchema(s)
        expect(expand(compact, (compact['$defs'] as JsonObject) ?? {}), def.name).toEqual(
          expand(plain, (plain['$defs'] as JsonObject) ?? {}),
        )
      }
    }
  })

  it('compactSchema shares repeated sub-schemas and keeps per-use descriptions', () => {
    const q = z.object({ source: z.string().min(1).max(256), unit: z.enum(['mm', 'in', 'deg']) })
    const s = z.object({ a: q.describe('first'), b: q.describe('second'), c: q })
    const compact = compactSchema(z.toJSONSchema(s, { io: 'input' }) as JsonObject)
    expect(compact['$schema']).toBeUndefined()
    expect(compact['properties']).toEqual({
      a: { $ref: '#/$defs/d1', description: 'first' },
      b: { $ref: '#/$defs/d1', description: 'second' },
      c: { $ref: '#/$defs/d1' },
    })
  })

  it('compactSchema shares a node only where the $ref is shorter (tools/list budget)', () => {
    const s = z.object({
      a: z.string().describe('a'),
      b: z.string().describe('b'),
      c: z.string(),
      d: z.string(),
    })
    const compact = compactSchema(z.toJSONSchema(s, { io: 'input' }) as JsonObject)
    expect(compact['$defs']).toBeUndefined()
    expect(compact['properties']).toEqual({
      a: { type: 'string', description: 'a' },
      b: { type: 'string', description: 'b' },
      c: { type: 'string' },
      d: { type: 'string' },
    })
  })

  it('writes the equivalent short forms: const without type, nullable type arrays, no allow-all', () => {
    expect(withoutConstTypes({ type: 'string', const: 'line' })).toEqual({ const: 'line' })
    expect(withoutConstTypes({ type: 'boolean', const: true })).toEqual({ const: true })
    expect(withoutConstTypes({ type: 'integer', const: 2 })).toEqual({ const: 2 })
    // a type the const does not have stays (that schema accepts nothing; keep it as generated)
    expect(withoutConstTypes({ type: 'string', const: 2 })).toEqual({ type: 'string', const: 2 })

    expect(
      withNullableTypes({ description: 'd', anyOf: [{ type: 'string' }, { type: 'null' }] }),
    ).toEqual({ description: 'd', type: ['string', 'null'] })
    expect(
      withNullableTypes({ anyOf: [{ type: 'string', enum: ['x', 'y'] }, { type: 'null' }] }),
    ).toEqual({ type: ['string', 'null'], enum: ['x', 'y', null] })
    // keywords of the type ignore a null, so they move along
    expect(
      withNullableTypes({
        anyOf: [{ type: 'array', items: { type: 'string' }, maxItems: 4 }, { type: 'null' }],
      }),
    ).toEqual({ type: ['array', 'null'], items: { type: 'string' }, maxItems: 4 })
    // keywords that constrain a null too (const, $ref, unions, …) keep the union
    for (const branch of [
      { type: 'string', const: 'x' },
      { type: 'object', anyOf: [{ required: ['a'] }, { required: ['b'] }] },
      { type: 'string', description: 'own' },
    ]) {
      const kept = { anyOf: [branch, { type: 'null' }] }
      expect(withNullableTypes(kept)).toEqual(kept)
    }
    const clash = { maxItems: 2, anyOf: [{ type: 'array', maxItems: 4 }, { type: 'null' }] }
    expect(withNullableTypes(clash)).toEqual(clash)

    expect(
      withoutNoOpKeywords({
        type: 'object',
        properties: {
          a: { type: 'object', properties: {}, additionalProperties: {} },
          properties: { type: 'string' },
        },
      }),
    ).toEqual({
      type: 'object',
      properties: { a: { type: 'object' }, properties: { type: 'string' } },
    })
    // the root keeps its (empty) properties
    expect(withoutNoOpKeywords({ type: 'object', properties: {} })).toEqual({
      type: 'object',
      properties: {},
    })

    // an enum fixes the type when every value has it
    expect(withoutEnumTypes({ type: 'string', enum: ['a', 'b'] })).toEqual({ enum: ['a', 'b'] })
    expect(withoutEnumTypes({ type: ['string', 'null'], enum: ['a', null] })).toEqual({
      enum: ['a', null],
    })
    expect(withoutEnumTypes({ type: 'integer', enum: [1, 2] })).toEqual({ enum: [1, 2] })
    // a value of another type stays refused by the type: keep it as generated
    for (const kept of [
      { type: 'string', enum: ['a', 2] },
      { type: 'integer', enum: [1.5] },
      { type: 'string', enum: ['a', null] },
    ])
      expect(withoutEnumTypes(kept)).toEqual(kept)
    // a property named "type" or "enum" is not a keyword
    const props = {
      type: 'object',
      properties: { type: { type: 'string' }, enum: { type: 'string' } },
    }
    expect(withoutEnumTypes(props)).toEqual(props)
  })

  it('an update tool leaves out the field descriptions its add tool lists ("Args as")', () => {
    const add = {
      type: 'object',
      properties: {
        depth: { type: 'string', description: 'Below on' },
        tabs: { type: 'object', properties: { count: { type: 'string', description: 'n' } } },
        op: { type: 'string', description: 'add' },
      },
    }
    const update = {
      type: 'object',
      description: 'root stays',
      properties: {
        featureId: { type: 'string', description: 'own' },
        depth: { type: 'string', description: 'Below on' },
        tabs: { type: 'object', properties: { count: { type: 'string', description: 'n' } } },
        op: { type: 'string', description: 'differs' },
      },
    }
    expect(withoutRepeatedDescriptions(update, [add])).toEqual({
      type: 'object',
      description: 'root stays',
      properties: {
        featureId: { type: 'string', description: 'own' },
        depth: { type: 'string' },
        tabs: { type: 'object', properties: { count: { type: 'string' } } },
        op: { type: 'string', description: 'differs' },
      },
    })
    // a union source (an item kind per branch) counts its branches' fields
    const union = { oneOf: [{ properties: { sides: { type: 'string', description: '3–64' } } }] }
    expect(
      withoutRepeatedDescriptions(
        { properties: { sides: { type: 'string', description: '3–64' } } },
        [union],
      ),
    ).toEqual({ properties: { sides: { type: 'string' } } })

    const names = new Set(['design.hole.add', 'design.hole.update', 'design.shape.add'])
    expect(describedOn('design.hole.update', names)).toEqual({
      sources: [{ tool: 'design.hole.add' }],
      argsAs: 'design.hole.add',
    })
    expect(describedOn('design.shape.item.update', names).argsAs).toBe('design.shape.add items')
    expect(describedOn('design.part.update', names).sources).toEqual([])

    // on the real tools: only descriptions go, the line names a listed tool, and the full
    // schema keeps every description
    const { app, project } = registries()
    const tools = allTools()
    const strip = (n: unknown): unknown =>
      Array.isArray(n)
        ? n.map(strip)
        : typeof n === 'object' && n !== null
          ? Object.fromEntries(
              Object.entries(n)
                .filter(([k, v]) => !(k === 'description' && typeof v === 'string'))
                .map(([k, v]) => [k, strip(v)]),
            )
          : n
    let described = 0
    for (const def of [...app.commands, ...app.queries, ...project.commands, ...project.queries]) {
      if ('agentTool' in def && def.agentTool === false) continue
      const t = tool(tools, def.name)
      const as = / Args as ([a-z.<>]+[a-zA-Z.]*)( items)?\.$/.exec(t.description)
      if (as === null) continue
      described++
      if (!as[1]!.includes('<kind>')) tool(tools, as[1]!)
      const generated = expectOk(toolDescriptor(def)).listedInputSchema
      const { $schema: _s, ...plain } = equivalentShortForms(generated)
      const defs = (t.inputSchema['$defs'] as JsonObject | undefined) ?? {}
      expect(strip(expand(t.inputSchema, defs)), def.name).toEqual(
        strip(expand(plain, (plain['$defs'] as JsonObject) ?? {})),
      )
      expect(JSON.stringify(t.inputSchema).length, def.name).toBeLessThan(
        JSON.stringify(compactSchema(generated)).length,
      )
    }
    expect(described).toBeGreaterThanOrEqual(10)
    expect(tool(tools, 'design.hole.update').description).toMatch(/Args as design\.hole\.add\.$/)
    expect(JSON.stringify(tool(tools, 'design.hole.update').inputSchema)).not.toContain(
      'countersink; default 90°',
    )
    expect(JSON.stringify(tool(tools, 'design.hole.add').inputSchema)).toContain(
      'countersink; default 90°',
    )
    expect(JSON.stringify(tool(tools, 'design.hole.update').fullInputSchema)).toContain(
      'countersink; default 90°',
    )
  })

  it("design.hole.add lists its defaults' inch values and derivations (headroom 6, after DF602)", () => {
    const hole = mcpToolList(allTools()).find((t) => t.name === 'design_hole_add')!
    const text = JSON.stringify(hole.inputSchema)
    for (const s of [
      'with purpose/fit refills sizes',
      'Default clearance',
      'ISO 273',
      'else 6 mm / 1/4\\"',
      'head height + headSink (recess 2 mm)',
      'head Ø + 2 × headSink',
      'default chamfer',
      'default 1 mm / 1/32\\"',
      'for table defaults',
      'nut height + headSink',
      '0.8 mm / 1/32\\" (corner tool)',
      'null = none',
    ])
      expect(text, s).toContain(s)
  })

  it('lists no idempotent or destructive hint beside readOnlyHint (meaningless per MCP)', () => {
    expect(listedAnnotations({ readOnlyHint: true, idempotentHint: true })).toEqual({
      readOnlyHint: true,
    })
    expect(listedAnnotations({ destructiveHint: false, idempotentHint: true })).toEqual({
      destructiveHint: false,
      idempotentHint: true,
    })
    const list = mcpToolList(allTools())
    expect(list.find((t) => t.name === 'design_part_list')?.annotations).toEqual({
      readOnlyHint: true,
    })
  })

  it('lists no hint at the MCP default: destructive and open world are what an absent hint says (headroom 6)', () => {
    expect(listedAnnotations({ destructiveHint: true, openWorldHint: true })).toEqual({})
    expect(listedAnnotations({ destructiveHint: false, idempotentHint: false })).toEqual({
      destructiveHint: false,
    })
    expect(listedAnnotations({ openWorldHint: false })).toEqual({ openWorldHint: false })
    const tools = allTools()
    const list = mcpToolList(tools)
    // a machine command: destructive and open world, both the defaults, so no annotations at all
    expect(tool(tools, 'run.machine.home').annotations).toMatchObject({
      destructiveHint: true,
      openWorldHint: true,
    })
    expect(list.find((t) => t.name === 'run_machine_home')).not.toHaveProperty('annotations')
    expect(tool(tools, 'run.machine.home').description).toContain('Affects a machine.')
    for (const t of list) {
      expect(t.annotations, t.name).not.toEqual({})
      expect(t.annotations?.destructiveHint, t.name).not.toBe(true)
      expect(t.annotations?.openWorldHint, t.name).not.toBe(true)
    }
  })

  it('lists schemas without the types their keywords imply (headroom 6)', () => {
    const tools = allTools()
    const list = mcpToolList(tools)
    for (const t of list) {
      expect(t.inputSchema.type, t.name).toBe('object')
      const walk = (n: unknown, root: boolean): void => {
        if (Array.isArray(n)) return n.forEach((c) => walk(c, false))
        if (typeof n !== 'object' || n === null) return
        const o = n as JsonObject
        if (!root && o['type'] === 'object')
          expect('properties' in o || 'additionalProperties' in o, t.name).toBe(false)
        if (o['type'] === 'array') expect('items' in o || 'prefixItems' in o, t.name).toBe(false)
        expect(o['propertyNames'], t.name).not.toEqual({ type: 'string' })
        for (const [k, v] of Object.entries(o))
          if (k !== 'enum' && k !== 'const' && k !== 'default') walk(v, false)
      }
      walk(t.inputSchema, true)
    }
    // the listing differs from the tool's schema only by those types
    const add = tool(tools, 'design.hole.add')
    const listed = list.find((t) => t.name === 'design_hole_add')!
    expect(listed.inputSchema).toEqual(withoutImpliedTypes(add.inputSchema))
    expect(
      withoutImpliedTypes({
        type: 'object',
        properties: {
          p: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 },
          o: { type: 'object', properties: { x: { type: 'string' } } },
          n: { type: ['object', 'null'], properties: { x: { type: 'string' } } },
          s: { type: 'object', description: 'As design.pocket.add shape' },
          r: { type: 'object', propertyNames: { type: 'string' }, additionalProperties: {} },
        },
      }),
    ).toEqual({
      type: 'object',
      properties: {
        p: { items: { type: 'string' }, minItems: 2, maxItems: 2 },
        o: { properties: { x: { type: 'string' } } },
        n: { type: ['object', 'null'], properties: { x: { type: 'string' } } },
        s: { type: 'object', description: 'As design.pocket.add shape' },
        r: { additionalProperties: {} },
      },
    })
    // the full schemas keep every type (dfyom://schema/{name}, the typed API)
    expect(JSON.stringify(add.fullInputSchema)).toContain('"type":"array"')
  })

  it('listed sketches ("As <tool> <arg>") only shorten the listing: the full args validate', () => {
    const { app, project } = registries()
    const tools = allTools()
    const sketched = [...app.commands, ...app.queries, ...project.commands, ...project.queries]
      .filter((def) => def.listedArgs !== undefined)
      .map((def) => def.name)
    expect(sketched.sort()).toEqual([
      'design.clones.preview',
      'design.clones.update',
      'design.drilling.add',
      'design.edgeBreak.update',
      'design.engraving.add',
      'design.engraving.update',
      'design.facing.add',
      'design.facing.update',
      'design.hole.update',
      'design.line.add',
      'design.line.update',
      'design.mark.add',
      'design.mark.update',
      'design.part.add',
      'design.part.update',
      'design.pattern.add',
      'design.pattern.update',
      'design.pocket.add',
      'design.pocket.update',
      'design.profile.add',
      'design.profile.update',
      'design.shape.item.update',
      'design.shape.update',
      'design.text.set',
      'library.cuttingPreset.update',
      'library.machine.add',
      'library.machine.update',
      'library.stock.update',
      'library.tool.update',
      'library.workholding.update',
      'plan.design.operation.update',
      'plan.update',
      'plan.workholding.set',
    ])
    for (const def of [...app.commands, ...app.queries, ...project.commands, ...project.queries]) {
      if (def.listedArgs === undefined) continue
      const t = tool(tools, def.name)
      const defs = (t.inputSchema['$defs'] as JsonObject | undefined) ?? {}
      const listed = (expand(t.inputSchema, defs) as JsonObject)['properties'] as Record<
        string,
        JsonObject
      >
      const full = expectOk(toolDescriptor(def)).inputSchema['properties'] as JsonObject
      for (const key of Object.keys(def.listedArgs)) {
        // corner reliefs: in words on the pocket's add, by name alone elsewhere (the budget)
        if (key === 'reliefs') {
          const words = String(listed[key]?.['description'] ?? '')
          expect(words.startsWith('{kind: dogbone'), def.name).toBe(
            def.name === 'design.pocket.add',
          )
          const refused = parseArgs(def.args, { reliefs: { bogusKey: 1 } }, def.name)
          expect(refused.isErr(), def.name).toBe(true)
          continue
        }
        // DF1533: notes by id in words; the texts are checked on the call
        if (key === 'notes') {
          expect(listed[key]?.['description'], def.name).toBe('Markdown by id; null removes')
          const refused = parseArgs(def.args, { notes: { pocket1: 5 } }, def.name)
          expect(refused.isErr(), def.name).toBe(true)
          continue
        }
        // a machine's laser, probe, work area, tool change and setter spot, holder and bed: in
        // words on the add, every other field in full (the budget; before LZ7)
        if (def.name === 'library.machine.add') {
          const fields = (listed[key] as JsonObject)['properties'] as Record<string, JsonObject>
          const all = (full[key] as JsonObject)['properties'] as JsonObject
          expect(Object.keys(fields)).toEqual(Object.keys(all))
          // FR7 (proposal-fits-and-repeats.md#room-in-toolslist): the nested groups point to get
          // and to the full schema instead
          const pointed =
            'As library.machine.get shows; in full at dfyom://schema/library.machine.add'
          const inWords: Record<string, readonly string[]> = {
            laser: [pointed],
            probe: [pointed],
            workArea: ['x?', 'y?', 'z?', 'min?', 'max?'],
            toolChange: Object.keys(ToolChangeDtoSchema.shape),
            toolSetter: Object.keys(ToolSetterDtoSchema.shape),
            holder: [pointed],
            bed: [pointed],
          }
          for (const [field, names] of Object.entries(inWords)) {
            expect(fields[field]?.['properties'], field).toBeUndefined()
            const words = String(fields[field]?.['description'])
            for (const f of names) expect(words, `${field}.${f}`).toContain(f)
            // the full shape still validates what an agent passes
            // (an object the words accept and the full shape refuses: a wrong kind of value)
            const bad =
              field === 'workArea'
                ? { x: 'far' }
                : field === 'holder'
                  ? { preset: 'er99' }
                  : { bogusKey: 1 }
            const refused = parseArgs(def.args, { values: { [field]: bad } }, def.name)
            expect(refused.isErr(), field).toBe(true)
            expect(
              refused
                .unwrapErr()
                .issues.some((i) => i.path.join('.').startsWith(`values.${field}`)),
              field,
            ).toBe(true)
          }
          continue
        }
        // a text's args: the primer says what they take (the budget, text.md#agent-api)
        if (def.name === 'design.text.set') {
          expect(full[key], key).toBeDefined()
          expect(GUIDE.split('\n').find((l) => l.startsWith('- design_text_set'))).toContain(key)
          continue
        }
        // DF1198: a Line's tabs are a profile's less `positions`: the sketch names every field
        if (def.name === 'design.line.add' && key === 'tabs') {
          const words = String(listed[key]?.['description'])
          for (const f of ['count', 'width', 'thickness']) expect(words).toContain(f)
          const refused = parseArgs(def.args, { tabs: { positions: [] } }, def.name)
          expect(refused.isErr()).toBe(true)
          expect(refused.unwrapErr().issues.some((i) => i.path[0] === key)).toBe(true)
          continue
        }
        // PF0: workholding items list every field; their meanings are in the full schema
        if (def.name === 'plan.workholding.set') {
          const items = (listed[key] as JsonObject)['items'] as JsonObject
          const fullItems = (full[key] as JsonObject)['items'] as JsonObject
          expect(Object.keys(items['properties'] as JsonObject)).toEqual(
            Object.keys(fullItems['properties'] as JsonObject),
          )
          expect(String(listed[key]?.['description'])).toContain(
            'dfyom://schema/plan.workholding.set',
          )
          expect(String((full[key] as JsonObject)['description'])).toContain('uMin left')
          continue
        }
        // the sketch names the tool that lists the arg in full, and it exists
        const as = /^As ([a-z.]+[a-zA-Z.]*) /.exec(String(listed[key]?.['description']))
        expect(as, `${def.name}.${key}`).not.toBeNull()
        tool(tools, as![1]!)
        expect(full[key], `${def.name}.${key}`).toBeDefined()
        // an object the sketch accepts but the full arg refuses is refused, under that key
        const bogus = { bogusKey: 1 }
        const value = listed[key]?.['type'] === 'array' ? [bogus] : bogus
        const parsed = parseArgs(def.args, { [key]: value }, def.name)
        expect(parsed.isErr(), `${def.name}.${key}`).toBe(true)
        expect(
          parsed.unwrapErr().issues.some((i) => i.path[0] === key),
          `${def.name}.${key}`,
        ).toBe(true)
      }
      // dfyom://schema/{name} serves the full input schema
      expect(t.fullInputSchema).toEqual(compactSchema(expectOk(toolDescriptor(def)).inputSchema))
      expect(JSON.stringify(t.fullInputSchema).length).toBeGreaterThan(
        JSON.stringify(t.inputSchema).length,
      )
    }
    expect(GUIDE).toContain('As <tool> <arg>')
  })
})

describe('one tool without the others (PF10)', () => {
  it('is the very tool of the whole list, for every tool; the names are the list’s', () => {
    const [regs, tools] = [registries(), allTools()]
    for (const t of tools)
      expect(expectOk(buildAgentTool(regs, SESSION_TOOLS, t.name)).unwrap()).toEqual(t)
    expect(agentToolNames(regs, SESSION_TOOLS)).toEqual(tools.map((t) => t.name))
  })

  it('there is none for an unknown name', () => {
    const made = expectOk(buildAgentTool(registries(), SESSION_TOOLS, 'design.nothing'))
    expect(made.isNone()).toBe(true)
  })
})
