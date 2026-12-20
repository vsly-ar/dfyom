// @module-tag heavy
// DF831: the program of a setup that mills nothing: its zeroing tool as tool 1, the spindle never
// on, then the laser (docs/modes/laser-passes.md#a-setup-that-mills-nothing-df831,
// docs/architecture/grbl.md#split-files).
import { describe, expect, it } from 'vitest'
import { fail, Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { len, libraryInput, rpm } from '../library/library.fixture'
import { plateEtch, type PlateEtch } from '../plan/laser-marks.fixture'
import { flat6 } from '../plan/plan.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { programToolChanges } from './export'
import { MAX_LINE_BYTES } from './grbl/format'
import { FOCUS_LEG_TEXT, headChanges, LEG_NO_TOOL_TEXT, LEG_ZERO_TEXT } from './grbl/head-change'
import { laserStretches } from '../run/laser-stretch'
import { exportPlan, type ExportFiles } from './plan-export'

const region2d = nodeRegion2d()
const services = () => ({
  region2d,
  workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  toolpaths: createToolpathCache(),
})
const exportOf = (p: PlateEtch, opts: object = {}) =>
  exportPlan(p.s.d.doc, p.planId, services() as never, { setupId: p.etchId, ...opts })
const MANUAL = { spindle: { control: 'manual', maxSpeed: rpm('30000') } }
const GCODE = { spindle: { control: 'gcode', maxSpeed: rpm('30000') } }
const ER11 = {
  nutDiameter: len('19'),
  nutLength: len('18'),
  bodyDiameter: len('65'),
  maxShank: len('7'),
}
const at = (lines: readonly string[], text: string) => lines.findIndex((l) => l.includes(text))

describe('a setup that mills nothing, the laser leg: its program (DF831)', () => {
  it('no tool, no tool change, the spindle never on; the leg named; the laser at Z0', async () => {
    for (const machine of [MANUAL, GCODE]) {
      const p = await plateEtch({ machine })
      const e = expectOk(await exportOf(p, { firstToolLoaded: false }))
      expect(e.lines).toContain(`(${LEG_NO_TOOL_TEXT})`)
      expect(e.lines).toContain(`(${LEG_ZERO_TEXT})`)
      expect(e.lines).toContain(`(${FOCUS_LEG_TEXT})`)
      expect(e.text).not.toMatch(
        /TOOL CHANGE|\bM0\b|\bM3\b|Tool 1|Stop the spindle|Take the tool out/,
      )
      expect(e.lines.every((l) => Buffer.byteLength(l) <= MAX_LINE_BYTES)).toBe(true)
      expect(headChanges(e.lines).isOk()).toBe(true)
      // Z0 is the focus on the surface: the line at Z 0, the travel at the clearance 10
      expect(e.lines).toContain('Z0')
      expect(programToolChanges(e)).toEqual([])
      const zs = e.lines.flatMap((l) => /^G0 Z([\d.]+)/.exec(l)?.slice(1).map(Number) ?? [])
      expect(Math.min(...zs)).toBe(10)
      // Run shows no planned stickout: the focus line is not one
      expect(laserStretches(e.lines).unwrap()[0]?.planned).toBeUndefined()
    }
  })

  it('in inches, and the laser’s file alone when split', async () => {
    const p = await plateEtch({ machine: { ...MANUAL, programUnits: 'in' } })
    const e = expectOk(await exportOf(p, { split: true }))
    expect(e.lines.some((l) => l.includes('G20'))).toBe(true)
    expect(e.split!.milling).toBeUndefined()
    const laser = e.split!.laser.lines
    expect(laser).toContain('(LASER FILE: zero X Y, and Z with the laser leg)')
    expect(laser).toContain(`(${LEG_ZERO_TEXT})`)
    expect(laser.join('\n')).not.toContain('run it after the milling file')
    expect(laser.filter((l) => Buffer.byteLength(l) > MAX_LINE_BYTES)).toEqual([])
  })

  it('before or after a milled setup: the leg; the milled setup is as before', async () => {
    for (const p of [await plateEtch({ before: true }), await plateEtch({ after: true })]) {
      const e = expectOk(await exportOf(p, { firstToolLoaded: false }))
      expect(e.lines).toContain(`(${LEG_ZERO_TEXT})`)
      expect(e.text).not.toContain('TOOL CHANGE')
    }
    const after = await plateEtch({ after: true })
    const milled = expectOk(
      await exportPlan(after.s.d.doc, after.planId, services() as never, {
        setupId: after.afterId!,
      }),
    )
    expect(milled.text).toMatch(/\bM3\b/)
    expect(milled.text).not.toMatch(/Laser only|laser leg/)
  })
})

describe('a setup that mills nothing, a Z0 tool named instead: its program (DF831)', () => {
  it('names the tool to put in and zero Z with, never starts the spindle, then the laser', async () => {
    for (const machine of [MANUAL, GCODE]) {
      const p = await plateEtch({ stickout: '30', machine })
      const e = expectOk(await exportOf(p, { firstToolLoaded: false }))
      expect(e.lines).toContain('(Tool 1: Flat 6, dia 6 mm, stickout 30 mm exact)')
      expect(e.lines).toContain('(Laser only: zero Z with T1, the spindle stays off)')
      // the manual spindle's stop says nothing of a spindle that never turned
      expect(e.lines).toContain(
        'M0 ;Install T1 Flat 6, 6 mm flat, stickout 30 mm exact, then zero Z',
      )
      expect(e.text).not.toMatch(/\bM3\b/)
      expect(e.text).not.toContain('Stop the spindle')
      expect(e.lines.every((l) => Buffer.byteLength(l) <= MAX_LINE_BYTES)).toBe(true)
      expect(at(e.lines, 'TOOL CHANGE 1')).toBeLessThan(at(e.lines, 'HEAD CHANGE 1'))
      expect(headChanges(e.lines).isOk()).toBe(true)
      // the laser counts from that tip: 45 below the nose − 30
      expect(e.lines).toContain('(Focus height: stickout 30 mm exact, Flat 6)')
      expect(e.lines).toContain('Z15')
      // Run's Expected tool and pre-flight read the zeroing tool, and its key
      const [first] = programToolChanges(e)
      expect(first).toMatchObject({
        n: 1,
        name: 'Flat 6, 6 mm flat, stickout 30 mm exact',
        pauses: true,
      })
      expect(first!.key).toMatch(/@30$/)
      // not one Z below the laser's travel while the module hangs beside the tool
      const zs = e.lines.flatMap((l) => /^G0 Z([\d.]+)$/.exec(l)?.slice(1).map(Number) ?? [])
      expect(Math.min(...zs)).toBe(25)
    }
  })

  it('the tool in the spindle already: no stop for it (DF712)', async () => {
    const p = await plateEtch({ stickout: '30' })
    const key = programToolChanges(expectOk(await exportOf(p)))[0]!.key!
    const held = expectOk(await exportOf(p, { inSpindle: { tool: { key, name: 'Flat 6' } } }))
    expect(held.text).not.toContain('M0 ;Install')
    const other = expectOk(
      await exportOf(p, { inSpindle: { tool: { key: `${key}x`, name: 'Flat 6' } } }),
    )
    expect(other.text).toContain('M0 ;Install T1 Flat 6')
  })

  it('in inches, a long tool name within the line limit, with the manual spindle', async () => {
    const p = await plateEtch({
      machine: { ...MANUAL, programUnits: 'in' },
    })
    const { id } = (await p.s.run('library.tool.add', {
      values: libraryInput({
        ...flat6(),
        name: 'Very long name of a flat end mill used only to take the zero',
        maxStickout: len('25.4'),
      }),
    })) as { id: string }
    await p.zero({ zeroTool: id })
    const e = expectOk(await exportOf(p, { firstToolLoaded: false, split: true }))
    expect(e.lines.some((l) => l.startsWith('M0 ;Install T1 Very long'))).toBe(true)
    expect(e.lines.some((l) => l.includes('G20'))).toBe(true)
    expect(e.text).toContain('stickout 1 in')
    for (const f of [e.lines, e.split!.laser.lines])
      expect(f.filter((l) => Buffer.byteLength(l) > MAX_LINE_BYTES)).toEqual([])
    expect(e.split!.laser.lines).toContain('(Stickout 1 in exact: the focus counts from its tip)')
    expect(
      e.split!.laser.lines.some((l) => l.startsWith('(LASER FILE: zero X Y, and Z with Very')),
    ).toBe(true)
  })

  it('toolOut: the tool comes out before the laser, Z0 kept', async () => {
    for (const toolOut of ['off', 'on']) {
      const p = await plateEtch({
        stickout: '30',
        params: { laserPreset: 'Marks', toolOut },
      })
      const e = expectOk(await exportOf(p, { firstToolLoaded: false }))
      const out = at(e.lines, 'Take the tool out')
      expect(out > 0).toBe(toolOut === 'on')
      if (out > 0) {
        expect(out).toBeGreaterThan(at(e.lines, 'TOOL CHANGE 1'))
        expect(out).toBeLessThan(at(e.lines, 'HEAD CHANGE 1'))
        expect(e.lines[out]).not.toContain('Stop the spindle')
      }
      expect(e.lines).toContain('Z15')
    }
  })

  it('split: the laser’s file alone, which says what takes Z0', async () => {
    const p = await plateEtch({ stickout: '30', params: { laserPreset: 'Marks', toolOut: 'on' } })
    const e = expectOk(await exportOf(p, { split: true }))
    expect(e.split!.milling).toBeUndefined()
    const laser = e.split!.laser
    expect(laser.lines).toContain('(LASER FILE: zero X Y, and Z with Flat 6)')
    expect(laser.lines).toContain('(Stickout 30 mm exact: the focus counts from its tip)')
    expect(laser.text).not.toContain('run it after the milling file')
    expect(laser.text).not.toContain('HEAD CHANGE')
    expect(laser.lines).toContain('Z15')
  })

  // DF945: nobody measures the tool the focus counts from, so each place that installs it says
  // "exact", also where the recommended number comes from a limit and not from a need
  it.each([
    // flutes 12 + 1 = 13
    { by: 'min', tool: { fluteLength: '12', overallLength: '60' }, holder: {}, stickout: '13' },
    // the collet stays off 25 mm of flutes, but the tool goes 20.55 mm out at most
    {
      by: 'max',
      tool: { fluteLength: '25', overallLength: '60', maxStickout: '20.55' },
      holder: {},
      stickout: '20.5',
    },
    // 60 − 21.75 in the bore: 38.25, up to the next whole one
    {
      by: 'stop',
      tool: { fluteLength: '12', overallLength: '60' },
      holder: { colletDepth: len('21.75') },
      stickout: '39',
    },
  ])(
    'a Z0 tool at its recommended stickout, decided by its $by: exactly $stickout mm',
    async ({ tool, holder, stickout }) => {
      const p = await plateEtch({ machine: { ...MANUAL, holder: { ...ER11, ...holder } } })
      const { id } = (await p.s.run('library.tool.add', {
        values: { name: 'Zero pin', type: 'flatEndMill', diameter: '6', fluteCount: '2', ...tool },
      })) as { id: string }
      await p.zero({ zeroTool: id })
      const e = expectOk(await exportOf(p, { firstToolLoaded: false, split: true }))
      const said = `stickout ${stickout} mm exact`
      expect(e.lines).toContain(`(Tool 1: Zero pin, dia 6 mm, ${said})`)
      expect(e.lines).toContain(`(DFYOM TOOL CHANGE 1: Zero pin, 6 mm flat, ${said})`)
      expect(e.lines.some((l) => l.startsWith('M0 ;Install') && l.includes(said))).toBe(true)
      expect(e.lines).toContain(`(Focus height: ${said}, Zero pin)`)
      expect(e.split!.laser.lines).toContain(
        `(Stickout ${stickout} mm exact: the focus counts from its tip)`,
      )
      // and the laser goes to the focus of that very number: 45 below the nose − it
      expect(e.lines).toContain(`Z${Math.round((45 - Number(stickout)) * 1000) / 1000}`)
      expect(programToolChanges(e)[0]!.key).toMatch(new RegExp(`@${stickout}$`))
    },
  )

  it('a tool the laser counts from is exact in the milled setup it is put in for too', async () => {
    const milled = async (zeroStickout: string) => {
      const p = await plateEtch({ after: true, stickout: zeroStickout })
      return expectOk(
        await exportPlan(p.s.d.doc, p.planId, services() as never, { setupId: p.afterId! }),
      ).lines
    }
    expect((await milled('25')).some((l) => /^\(Tool 1: .*stickout 25 mm exact\)$/.test(l))).toBe(
      true,
    )
    // put in at another stickout for the laser: installed anew, so this one is not the focus's
    expect((await milled('30')).some((l) => /^\(Tool 1: .*stickout 25 mm\)$/.test(l))).toBe(true)
  })

  it('a setup that mills nothing after a milled one and before one', async () => {
    const before = await plateEtch({ before: true, stickout: '40' })
    const b = expectOk(await exportOf(before, { firstToolLoaded: false }))
    expect(b.lines.some((l) => /^\(Tool 1: .*stickout 40 mm exact\)$/.test(l))).toBe(true)
    expect(b.lines).toContain('Z5')
    const after = await plateEtch({ after: true, stickout: '25' })
    const a = expectOk(await exportOf(after, { firstToolLoaded: false }))
    expect(a.lines.some((l) => /^\(Tool 1: .*stickout 25 mm exact\)$/.test(l))).toBe(true)
    expect(a.lines).toContain('Z20')
    // the milled setup after it exports as before: its own tool, the spindle on
    const milled = expectOk(
      await exportPlan(after.s.d.doc, after.planId, services() as never, {
        setupId: after.afterId!,
      }),
    )
    expect(milled.text).toMatch(/\bM3\b/)
    expect(milled.text).not.toContain('Laser only')
  })

  it('a stored moduleOff is ignored where nothing is milled', async () => {
    const p = await plateEtch({ stickout: '30' })
    const plain = expectOk(await exportOf(p)).text
    await p.zero({ moduleOff: true })
    expect(expectOk(await exportOf(p)).text).toBe(plain)
  })
})

describe('plan.export of a setup that mills nothing (DF831)', () => {
  const written = new Map<string, string>()
  const files: ExportFiles = {
    async write(target, text, o) {
      if (!o.confirm && [target, ...(o.free ?? [])].some((f) => written.has(f)))
        return fail('input.malformed', 'exists', { issues: [] })
      written.set(target, text)
      return Ok({ filePath: target })
    },
  }

  it('writes only the laser’s file, and says it is the program', async () => {
    written.clear()
    const p = await plateEtch({
      stickout: '30',
      services: { ...services(), exportFiles: files } as never,
    })
    const r = (await p.s.run('plan.export', {
      planId: p.planId,
      setupId: p.etchId,
      target: '/out/plate.nc',
    })) as { filePath: string; lines: number; laserFile?: Record<string, unknown> }
    expect([...written.keys()]).toEqual(['/out/plate-laser.nc'])
    expect(r.filePath).toBe('/out/plate-laser.nc')
    expect(r.laserFile).toMatchObject({ filePath: '/out/plate-laser.nc' })
    expect(r.lines).toBe(written.get('/out/plate-laser.nc')!.trimEnd().split('\n').length)
  })
})
