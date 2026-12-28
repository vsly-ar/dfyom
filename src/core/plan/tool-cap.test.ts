// Spec: docs/architecture/feeds-speeds.md#tool-max-feed-hardening-df860: a library tool's max
// feed and max plunge rate hold every resolved value (calculator, preset, entered, locked, a
// finishing pass's own) with the findings the doc names.
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { None, Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { feed, len, num, qty, rpm } from '../library/library.fixture'
import { Tool } from '../library/tool'
import { ToolValuesDtoSchema } from '../library/tool.dto'
import type { MachineLimits } from '../feeds-speeds/suggest'
import { withToolCaps } from '../feeds-speeds/suggest'
import { Quantity } from '../quantity/quantity'
import { pickPreset, resolveFeeds, resolvePassFeeds, type FeedsInput } from './feeds'
import { flat6 } from './plan.fixture'

function tool(values: object): Tool {
  return expectOk(
    parseWith(ToolValuesDtoSchema, { kind: 'tool', ...values }, 'test').andThen((d) =>
      Tool.fromDTO(d),
    ),
  )
}
const q = (dto: ReturnType<typeof qty>) => expectOk(Quantity.fromDTO(dto))

/** The user's 3020: 24,000 rpm, 3000 mm/min X/Y, 1000 Z. */
const ROUTER: MachineLimits = {
  minSpeed: 6000,
  maxSpeed: 24000,
  maxFeedXY: 3000,
  maxFeedZ: 1000,
  power: None,
  rigidity: 'extrusion',
}
/** The extra-long 1/4" as a 6 mm flat: 500 mm/min, plunge 150. */
const capped = (presets: object[] = []) =>
  tool({ ...flat6(), presets, maxFeedRate: feed('500'), maxPlungeRate: feed('150') })
const PRESET = {
  name: 'Soft fast',
  materialClass: 'softwood',
  spindleSpeed: rpm('18000'),
  feedRate: feed('1800'),
  plungeRate: feed('600'),
}

function input(over: Partial<FeedsInput> = {}): FeedsInput {
  return {
    kind: 'pocket',
    tool: capped(),
    preset: None,
    overrides: {},
    materialClass: 'softwood',
    machine: Some(ROUTER),
    auto: true,
    ...over,
  }
}

describe('tool max feed (DF860)', () => {
  it('joins the machine limits: the calculator lowers the speed with the feed', () => {
    // a spindle that turns slow enough to keep the chip at 500 mm/min
    const slow = Some({ ...ROUTER, minSpeed: 1000 })
    const free = resolveFeeds(input({ tool: tool({ ...flat6(), presets: [] }), machine: slow }))
    expect(free.fields.feedRate.unwrap().value).toBeGreaterThan(500)
    const r = resolveFeeds(input({ machine: slow }))
    expect(r.fields.feedRate.unwrap()).toMatchObject({ value: 500, source: 'calculator' })
    expect(r.fields.plungeRate.unwrap().value).toBeLessThanOrEqual(150)
    // the chip load kept (DF56): the speed came down with the feed
    expect(r.chipLoad.unwrap()).toBeCloseTo(free.chipLoad.unwrap(), 6)
    expect(r.fields.spindleSpeed.unwrap().value).toBeLessThan(
      free.fields.spindleSpeed.unwrap().value,
    )
    // no finding for a value the calculator holds with the chip kept; the Why names the tool
    expect(r.warnings.filter((w) => w.code === 'feeds.feedClamped')).toEqual([])
    const why = resolvePassFeeds(input({ machine: slow }), [
      { id: 'clear', type: 'clear', enabled: true, targets: [], tool: 't', params: {} },
    ] as never).passes[0]!.why
    expect(why).toContainEqual({ factor: 'Tool max feed', effect: 'Feed rate 500 mm/min' })
    // at the 3020's 6000 rpm minimum the chip drops: the warning names the tool's cap
    const floor = resolveFeeds(input())
    expect(floor.fields.feedRate.unwrap().value).toBe(500)
    expect(floor.warnings).toContainEqual(
      expect.objectContaining({
        code: 'feeds.feedClamped',
        message: expect.stringContaining("the tool's max feed"),
      }),
    )
    expect(withToolCaps(Some(ROUTER), capped()).unwrap()).toMatchObject({
      maxFeedXY: 500,
      maxFeedZ: 150,
      toolFeed: true,
      toolPlunge: true,
    })
    // a cap above the machine's changes nothing
    const loose = tool({ ...flat6(), maxFeedRate: feed('9000') })
    expect(withToolCaps(Some(ROUTER), loose).unwrap()).toBe(ROUTER)
  })

  it("a preset's feed is held, with a note", () => {
    const t = capped([PRESET])
    const r = resolveFeeds(
      input({ tool: t, preset: pickPreset(t, 'softwood', undefined), auto: false }),
    )
    expect(r.fields.feedRate.unwrap()).toMatchObject({ value: 500, source: 'preset' })
    expect(r.fields.plungeRate.unwrap()).toMatchObject({ value: 150, source: 'preset' })
    const held = r.warnings.filter((w) => w.code === 'feeds.feedClamped')
    expect(held).toMatchObject([
      {
        severity: 'info',
        rule: 'toolMaxFeed',
        field: 'feedRate',
        params: { value: 1800, max: 500 },
      },
      {
        severity: 'info',
        rule: 'toolMaxPlunge',
        field: 'plungeRate',
        params: { value: 600, max: 150 },
      },
    ])
    expect(r.chipLoad.unwrap()).toBeCloseTo(500 / (18000 * 2), 9)
  })

  it('an entered feed is held with a warning; a locked one enters the calculator as the cap', () => {
    const entered = resolveFeeds(input({ overrides: { feedRate: q(feed('800')) } }))
    expect(entered.fields.feedRate.unwrap()).toMatchObject({ value: 500, source: 'override' })
    expect(entered.warnings).toContainEqual(
      expect.objectContaining({
        code: 'feeds.feedClamped',
        severity: 'warning',
        rule: 'toolMaxFeed',
        params: { value: 800, max: 500 },
      }),
    )
    const locked = resolveFeeds(
      input({ overrides: { feedRate: q(feed('800')) }, locked: ['feedRate'] }),
    )
    expect(locked.fields.feedRate.unwrap().value).toBe(500)
    // the speed follows the cap, not the 800 typed: the chip load is the calculator's
    const auto = resolveFeeds(input())
    expect(locked.fields.spindleSpeed.unwrap().value).toBeCloseTo(
      auto.fields.spindleSpeed.unwrap().value,
      6,
    )
  })

  it("a finishing pass's own entry is held and said on the operation", () => {
    const r = resolvePassFeeds(
      input({ finishOverrides: { walls: { feedRate: q(feed('2000')) } } }),
      [
        {
          id: 'clear',
          type: 'clear',
          enabled: true,
          targets: [],
          tool: 't',
          params: {} as never,
        },
        {
          id: 'walls',
          type: 'walls',
          enabled: true,
          targets: [],
          tool: 't',
          params: { finishAllowance: 0.2, finishStepdown: 0 },
        },
      ] as never,
    )
    const walls = r.passes.find((p) => p.pass === 'walls')!
    expect(walls.fields.feedRate.unwrap().value).toBe(500)
    expect(r.feeds.warnings).toContainEqual(
      expect.objectContaining({ rule: 'toolMaxFeed', params: { value: 2000, max: 500 } }),
    )
    for (const p of r.passes) expect(p.fields.feedRate.unwrap().value).toBeLessThanOrEqual(500)
  })

  it('without a plan machine the values are still held', () => {
    const t = capped([PRESET])
    const r = resolveFeeds(
      input({ tool: t, machine: None, preset: pickPreset(t, 'softwood', undefined), auto: false }),
    )
    expect(r.fields.feedRate.unwrap().value).toBe(500)
    const calc = resolveFeeds(input({ machine: None }))
    expect(calc.fields.feedRate.unwrap().value).toBeLessThanOrEqual(500)
    expect(calc.fields.plungeRate.unwrap().value).toBeLessThanOrEqual(150)
  })

  it('a tool without caps resolves as before', () => {
    const t = tool({ ...flat6(), presets: [PRESET] })
    const r = resolveFeeds(
      input({ tool: t, preset: pickPreset(t, 'softwood', undefined), auto: false }),
    )
    expect(r.fields.feedRate.unwrap().value).toBe(1800)
    expect(r.warnings.filter((w) => w.code === 'feeds.feedClamped')).toEqual([])
  })

  // Doc: docs/architecture/feeds-speeds.md#the-speed-of-end-mills-and-locked-feeds-hardening-df993
  describe('DF993: in metal the capped feed keeps the spindle’s speed up', () => {
    const NOVA: MachineLimits = {
      minSpeed: 6200,
      maxSpeed: 29300,
      maxFeedXY: 3000,
      maxFeedZ: 1000,
      power: Some(700),
      rigidity: 'hobby',
    }
    const bit = (presets: object[] = []) =>
      tool({ ...flat6(), diameter: len('6.31'), presets, maxFeedRate: feed('500') })
    const passes = [
      { id: 'clear', type: 'clear', enabled: true, targets: [], tool: 't', params: {} },
      {
        id: 'walls',
        type: 'walls',
        enabled: true,
        targets: [],
        tool: 't',
        params: { finishAllowance: 0.2, finishStepdown: 0.3 },
      },
    ] as never
    const run = (over: Partial<FeedsInput> = {}) =>
      resolvePassFeeds(
        input({ tool: bit(), materialClass: 'aluminum', machine: Some(NOVA), ...over }),
        passes,
      )
    const speed = (f: { fields: ReturnType<typeof resolveFeeds>['fields'] }) =>
      f.fields.spindleSpeed.unwrap().value

    it('the finishing pass keeps the slower speed: its thinned chip would rub at the new one', () => {
      const r = run()
      expect(speed(r.feeds)).toBe(14_650)
      const walls = r.passes[1]!
      expect(speed(walls)).toBeCloseTo(500 / (2 * 0.02794), 6) // as before the rule
      expect(walls.finish.unwrap().fz).toBeGreaterThan(0.0095) // 0.006 at 14,650 rpm
      expect(walls.chipLoad.unwrap()).toBeCloseTo(500 / (2 * speed(walls)), 9)
      // an entered speed is the operation's, the finishing pass's too
      const own = run({ overrides: { spindleSpeed: q(rpm('12000')) } })
      expect(own.passes.map(speed)).toEqual([12_000, 12_000])
      // without a cap nothing moves
      const free = run({ tool: tool({ ...flat6(), diameter: len('6.31'), presets: [] }) })
      expect(speed(free.passes[1]!)).toBe(speed(free.feeds))
    })

    it('a recommended preset and a locked feed at the cap run at the same speed', () => {
      const t = bit([
        {
          name: 'Alu',
          recommended: true,
          materialClass: 'aluminum',
          spindleSpeed: rpm('15000'),
          feedRate: feed('840'),
          plungeRate: feed('100'),
        },
      ])
      const preset = run({ tool: t, preset: pickPreset(t, 'aluminum', undefined), auto: false })
      expect(speed(preset.feeds)).toBe(14_650)
      expect(speed(preset.passes[1]!)).toBeLessThan(9000)
      expect(preset.feeds.warnings.filter((w) => w.rule !== 'finishRubbing')).toEqual([])
      const locked = run({ overrides: { feedRate: q(feed('500')) }, locked: ['feedRate'] })
      expect(speed(locked.feeds)).toBe(14_650)
      expect(speed(locked.passes[1]!)).toBeLessThan(9000)
      expect(locked.passes[0]!.why).toContainEqual({
        factor: 'Spindle torque',
        effect: 'Spindle speed 14650 rpm',
      })
      expect(locked.feeds.warnings.filter((w) => w.rule !== 'finishRubbing')).toEqual([])
    })

    // Doc: docs/architecture/feeds-speeds.md#the-finishing-passs-speed-fix-in-metal-hardening-df1010
    describe('DF1010: the finishing pass’s rubbing fix keeps the spindle’s torque', () => {
      const one = (flutes: string, max = '500') =>
        tool({
          ...flat6(),
          diameter: len('6.31'),
          fluteCount: num(flutes),
          presets: [],
          maxFeedRate: feed(max),
        })
      const rub = (r: ReturnType<typeof run>) =>
        r.feeds.warnings.filter((w) => w.rule === 'finishRubbing')
      const at = (n: string) => ({
        overrides: { spindleSpeed: q(rpm(n)) },
        locked: ['spindleSpeed'] as const,
      })

      it('offers half the top speed, for the finishing pass, where the chip has room', () => {
        // the 1/4" 1 flute at 600 mm/min, the speed locked at 29,000 rpm
        const t = one('1', '600')
        const [w] = rub(run({ tool: t, ...at('29000') }))
        expect(w).toMatchObject({ severity: 'warning', params: { finishSpindleSpeed: 14_650 } })
        expect(w!.params['spindleSpeedForMinimum']).toBeUndefined()
        expect(w!.message).toContain('A spindle speed of 14650 rpm for the finishing pass')
        // entered on the finishing pass: the finding is gone, the clearing keeps its speed
        const own = (n: string) =>
          run({
            tool: t,
            ...at('29000'),
            finishOverrides: { walls: { spindleSpeed: q(rpm(n)) } },
          })
        expect(rub(own('14650'))).toEqual([])
        expect(own('14650').passes.map(speed)).toEqual([29_000, 14_650])
        // a speed entered there that still rubs is judged at that speed
        const [still] = rub(own('28000'))
        expect(still!.params['chipLoad']).toBeCloseTo(
          (w!.params['chipLoad'] as number) * (29 / 28),
          9,
        )
      })

      it('offers no speed below half the top speed: the message names what helps', () => {
        // the 1/4" 1 flute: before "a spindle speed of at most 6880 rpm", locked for the operation
        const [w] = rub(run({ tool: one('1') }))
        expect(w!.params['spindleSpeedForMinimum']).toBeUndefined()
        expect(w!.params['finishSpindleSpeed']).toBeUndefined()
        expect(w!.params['allowanceForMinimum']).toBeGreaterThan(0.2)
        expect(w!.message).toMatch(
          /A finishing allowance of at least [\d.]+ mm makes a real chip\.$/,
        )
      })

      it('wood is offered no speed below half the top speed either (DF1589)', () => {
        const machine = Some({ ...NOVA, minSpeed: 500 })
        const [w] = rub(run({ tool: one('2'), machine, materialClass: 'hardwood' }))
        expect(w!.params['spindleSpeedForMinimum']).toBeUndefined()
        expect(w!.params['finishSpindleSpeed']).toBeUndefined()
      })
    })
  })
})
