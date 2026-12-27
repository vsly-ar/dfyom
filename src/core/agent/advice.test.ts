// What an agent reads beside a refusal (AI6, FT12).
// Spec: docs/architecture/llm-api.md#refusals-with-the-next-step
import { describe, expect, it } from 'vitest'
import { AppError, type Issue } from '../../shared/errors/app-error'
import { withAdvice, withJobAdvice } from './advice'
import { nearestFunctions, unknownName } from './nearest'

const advised = (issue: Omit<Issue, 'path'> & { path?: Issue['path'] }, name = 'x.y') =>
  withAdvice(
    name,
    new AppError('input.malformed', 'refused', {
      where: 'w',
      issues: [{ path: ['on'], ...issue }],
    }),
  )

describe('withAdvice', () => {
  it('adds the valid values and limits the message leaves out, in the issue and the message', () => {
    const e = advised({
      rule: 'onSurface',
      message: 'must be a face',
      params: { allowed: ['stock.top', 'stock.bottom'], max: 10 },
    })
    expect(e.issues[0]!.message).toBe('must be a face; valid: stock.top, stock.bottom; at most 10')
    expect(e.message).toBe('refused; valid: stock.top, stock.bottom; at most 10')
    expect(e.issues[0]!.rule).toBe('onSurface')
    expect(e.frames).toHaveLength(1)
  })

  it('says where unknown ids are listed, once', () => {
    expect(advised({ rule: 'unknownPart', message: 'no such part' }).message).toContain(
      'design.part.list has the ids',
    )
    expect(
      advised({ path: ['toolLibraryItemId'], rule: 'unknownItem', message: 'no such item' })
        .message,
    ).toContain('library.tool.list')
    const said = { rule: 'unknownShape', message: 'no such shape; design_shape_list lists them' }
    expect(advised(said).issues[0]!.message).toBe(said.message)
  })

  it('names the confirm tool and the call where confirm: true is asked for', () => {
    const e = advised({ rule: 'confirmOverwrite', message: 'set confirm: true' }, 'plan.export')
    expect(e.message).toContain('ask the user first')
    expect(e.message).toContain('confirm tool { name: "plan.export", args }')
  })

  it('says a step that several issues share once, and in a failed job as well', () => {
    const error = new AppError('plan.check', 'no speed', {
      issues: ['spindleSpeed', 'feedRate'].map((f) => ({
        path: [f],
        rule: 'unresolved',
        message: `${f} has no value`,
      })),
    })
    const e = withAdvice('plan.export', error)
    expect(e.issues[0]!.message).toContain('toolMaterial')
    expect(e.issues[1]!.message).toBe('feedRate has no value')
    const job = {
      name: 'plan.toolpath.generate',
      outcome: { ok: false, error: error.toWireData() },
    }
    expect(withJobAdvice(job)).toMatchObject({ outcome: { error: { message: e.message } } })
    const done = { name: 'x', outcome: { ok: true, value: 1 } }
    expect(withJobAdvice(done)).toBe(done)
  })

  it('leaves an error alone that needs none', () => {
    const e = new AppError('input.malformed', 'm', {
      issues: [{ path: [], rule: 'positive', message: 'must be greater than 0' }],
    })
    expect(withAdvice('x.y', e)).toBe(e)
  })
})

describe('nearest functions', () => {
  const names = ['design.pocket.add', 'design.pocket.update', 'plan.toolpath.generate', 'job.wait']
  it('finds other verbs, typos and other areas; says none when nothing is near', () => {
    expect(nearestFunctions('design.pocket.create', names)[0]).toBe('design.pocket.add')
    expect(nearestFunctions('design.pockets.add', names)[0]).toBe('design.pocket.add')
    expect(nearestFunctions('toolpath.generate', names)[0]).toBe('plan.toolpath.generate')
    // a name of Object.prototype is no table entry
    expect(nearestFunctions('constructor', names)).toEqual([])
    expect(unknownName('zzz', [])).toContain('zzz is no function')
  })
})
