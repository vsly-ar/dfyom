// parseArgs: unknown keys at any depth, with a hint naming the closest valid key.
// Spec: docs/architecture/llm-api.md#a5-unknown-arguments-and-projectclose
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { closest, parseArgs } from './args'

const Wait = z.object({
  jobId: z.string(),
  timeoutSeconds: z.number().default(30),
})

const Shape = z.object({
  partId: z.string(),
  items: z.array(
    z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('circle'), center: z.array(z.number()), diameter: z.string() }),
      z.object({ kind: z.literal('rectangle'), length: z.string(), width: z.string() }),
    ]),
  ),
  options: z.object({ depth: z.string().optional() }).optional(),
})

describe('parseArgs', () => {
  it('accepts known keys and defaults', () => {
    expect(expectOk(parseArgs(Wait, { jobId: 'j1' }, 'job.wait'))).toEqual({
      jobId: 'j1',
      timeoutSeconds: 30,
    })
  })

  it('names the closest valid key of an unknown one', () => {
    for (const wrong of ['timeout', 'timeoutMs', 'timeoutSecond', 'TimeoutSeconds']) {
      const e = expectErrCode(
        parseArgs(Wait, { jobId: 'j1', [wrong]: 5 }, 'job.wait'),
        'input.malformed',
      )
      expect(e.message).toBe(
        `job.wait: unknown argument "${wrong}"; did you mean "timeoutSeconds"?`,
      )
      expect(e.issues[0]).toMatchObject({
        path: [wrong],
        rule: 'unrecognized_keys',
        params: { key: wrong, suggestion: 'timeoutSeconds', valid: ['jobId', 'timeoutSeconds'] },
      })
    }
  })

  it('gives no suggestion for an unrelated key, but lists the valid ones', () => {
    const e = expectErrCode(
      parseArgs(Wait, { jobId: 'j', colour: 1 }, 'job.wait'),
      'input.malformed',
    )
    expect(e.message).toBe('job.wait: unknown argument "colour"; valid: jobId, timeoutSeconds')
    expect(e.issues[0]?.params).toEqual({ key: 'colour', valid: ['jobId', 'timeoutSeconds'] })
  })

  it('walks nested objects, arrays and discriminated unions', () => {
    const e = expectErrCode(
      parseArgs(
        Shape,
        {
          partId: 'p',
          items: [
            { kind: 'circle', center: [0, 0], diameter: '6 mm' },
            { kind: 'rectangle', length: '1', width: '2', widht: '3' },
          ],
          options: { dept: '1' },
        },
        'design.shape.add',
      ),
      'input.malformed',
    )
    expect(e.message).toBe(
      'design.shape.add: unknown argument "widht"; did you mean "width"? (+ 1 more)',
    )
    expect(e.issues.map((i) => [i.path, i.params?.['suggestion']])).toEqual([
      [['items', 1, 'widht'], 'width'],
      [['options', 'dept'], 'depth'],
    ])
    expect(e.issues[0]?.params?.['valid']).toEqual(['kind', 'length', 'width'])
  })

  it('names the first malformed value in the message', () => {
    const e = expectErrCode(parseArgs(Wait, {}, 'job.wait'), 'input.malformed')
    expect(e.message).toMatch(/^job\.wait: jobId: /)
  })
})

describe('closest', () => {
  it('prefers a close spelling, accepts containment, rejects unrelated names', () => {
    expect(closest('key', ['key', 'keys'])).toBe('key')
    expect(closest('dept', ['depth', 'diameter'])).toBe('depth')
    expect(closest('stockId', ['stockLibraryItemId', 'stock'])).toBe('stock')
    expect(closest('x', ['y', 'z'])).toBeUndefined()
    expect(closest('apply', ['jobId', 'timeoutSeconds'])).toBeUndefined()
  })
})

// AI6: docs/architecture/llm-api.md#refusals-with-the-next-step
describe('refused values say what to write', () => {
  const Op = z.object({
    partId: z.string(),
    side: z.enum(['outside', 'inside', 'on']).optional(),
    center: z.tuple([z.string(), z.string()]).optional(),
    depth: z.string().optional(),
    toolLibraryItemId: z
      .string()
      .regex(/^[a-z0-9-]+$/)
      .optional(),
  })
  const refused = (raw: unknown, schema: z.ZodType = Op) =>
    parseArgs(schema, raw, 'x.y').unwrapErr()

  it('a misnamed key is named also when it leaves a required one missing, as one mistake', () => {
    const e = refused({ partID: 'p', depth: '3' })
    expect(e.issues).toHaveLength(1)
    expect(e.issues[0]).toMatchObject({ path: ['partID'], params: { suggestion: 'partId' } })
  })

  it('says the valid keys of an object once, however many are wrong', () => {
    const [a, b] = refused({ partId: 'p', zzz: 1, qqq: 2 }).issues
    expect(a!.message).toContain('valid: partId')
    expect(b!.message).toBe('unknown argument "qqq"')
  })

  it('a number for a quantity: write it as text, with its unit', () => {
    expect(refused({ partId: 'p', depth: 3 }).message).toContain(
      'write "3" (a length also with its unit, "3 mm")',
    )
  })

  it('a missing value says its form and where ids come from', () => {
    expect(refused({}).message).toContain('partId: is missing: text, from design.part.list')
  })

  it('a wrong choice lists the valid ones; a wrong form shows the right one', () => {
    expect(refused({ partId: 'p', side: 'outer' }).message).toContain(
      'valid: "outside", "inside", "on"',
    )
    for (const center of [{ x: '1', y: '2' }, ['1', '2', '3']])
      expect(refused({ partId: 'p', center }).message).toContain('must be [text, text]')
  })

  it('a name given for an id: the function with the ids, never the pattern', () => {
    const { message } = refused({ partId: 'p', toolLibraryItemId: 'My Tool' })
    expect(message).toContain('library.tool.list')
    expect(message).not.toContain('a-z')
  })

  it('a wrong kind lists the kinds', () => {
    const e = refused({ partId: 'p', items: [{ kind: 'square' }] }, Shape)
    expect(e.message).toContain('valid: "circle", "rectangle"')
  })
})
