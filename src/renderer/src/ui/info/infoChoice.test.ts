// Adopted from cnc-code `src/ui/infoChoice.test.ts` (as-is).
import { describe, expect, it } from 'vitest'
import { chooseView, resolveView, viewKey } from './infoChoice'

const views = [{ kind: 'sketch' }, { kind: 'anim' }, { kind: 'chart', key: 'rpm' }]

describe('active (i) view choice', () => {
  it('keys a view by its key, else its kind', () => {
    expect(views.map(viewKey)).toEqual(['sketch', 'anim', 'rpm'])
  })

  it('opens the first view when nothing is remembered', () => {
    expect(resolveView(views, undefined)).toBe(0)
  })

  it('opens the remembered view', () => {
    expect(resolveView(views, 'anim')).toBe(1)
    expect(resolveView(views, 'rpm')).toBe(2)
  })

  it('falls back to the first view when the remembered one is gone', () => {
    expect(resolveView(views, 'calc')).toBe(0)
    expect(resolveView(views, 'chart')).toBe(0)
  })

  it('has nothing to open without views', () => {
    expect(resolveView([], 'anim')).toBe(-1)
  })

  it('remembers a pick other than the first, and forgets the first', () => {
    const picked = chooseView({ other: 'calc' }, 'hole.tool', views, 'anim')
    expect(picked).toEqual({ other: 'calc', 'hole.tool': 'anim' })
    expect(chooseView(picked, 'hole.tool', views, 'sketch')).toEqual({ other: 'calc' })
  })

  it('does not change the picks it is given', () => {
    const before = { 'hole.tool': 'anim' }
    chooseView(before, 'hole.tool', views, 'sketch')
    expect(before).toEqual({ 'hole.tool': 'anim' })
  })
})
