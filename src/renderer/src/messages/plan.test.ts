// Plan finding texts: the design tool findings of E4 worded from their params (task F5), every
// other code the core's message, sentence-cased. Doc: docs/modes/plan-v0.2.md#implementation-task-e4
import { describe, expect, it } from 'vitest'
import { PLAN_WARNING_CODES, type PlanWarning } from '../../../core/plan/checks'
import {
  FINDING_TITLES,
  findingText,
  findingTitle,
  passRefusal,
  planMessages,
  UNKNOWN_FINDING_TITLE,
} from './plan'
import { runMessages } from './run'

const finding = (over: Partial<PlanWarning>): PlanWarning =>
  ({
    code: 'plan.check',
    severity: 'error',
    message: 'no tool assigned',
    rule: 'noTool',
    planOperationId: 'op-1',
    field: 'tool',
    params: {},
    ...over,
  }) as PlanWarning

it('UXP4: a refused pass change names its cause; an unknown one leaves it to the caller', () => {
  const refused = (rule: string) => ({
    code: 'plan.pass' as const,
    issues: [{ path: ['passes', 0, 'join'], rule, message: 'code text' }],
  })
  expect(passRefusal(refused('wallsBeforeCut'))?.title).toBe('Walls would come first')
  expect(passRefusal(refused('dependency'))?.message).toMatch(/Pass order/)
  expect(passRefusal(refused('unknownPass'))).toBeUndefined()
  expect(passRefusal({ ...refused('dependency'), code: 'plan.aid' })).toBeUndefined()
})

describe('plan finding texts', () => {
  it('drops the operation name the core puts in front for agents (D4): the finding sits at it', () => {
    expect(findingText(finding({ message: 'Pocket 1 (op-1): no tool assigned' }))).toBe(
      'No tool assigned.',
    )
    expect(
      findingText(finding({ code: 'plan.aid', message: 'Witness mark 1 (op-1) cuts the part' })),
    ).toBe('Witness mark 1 cuts the part.')
  })

  it('says how much material a pass leaves standing, over what and where (DF1115)', () => {
    const params = {
      setupId: 's1',
      x: 66.3,
      y: 0.8,
      height: 5.7,
      excess: 5.1,
      sizeX: 4.5,
      sizeY: 40,
    }
    const names = { design: () => '', planOperation: () => '', setup: () => 'Bottom' }
    const text = (rule: string) => findingText(finding({ rule, params }), 'mm', names)
    expect(text('materialStanding')).toBe(
      'Up to 5.70 mm stands above the floor over 4.50 mm × 40.00 mm at X 66.30 mm Y 0.80 mm in Bottom, 5.10 mm more than one stepdown.',
    )
    expect(text('nothingCut')).toMatch(/^The pass has no cutting moves, but up to 5\.70 mm stands/)
    expect(text('floorStanding')).toMatch(/ in Bottom, where the tool reaches\.$/)
    // DF1636
    expect(
      findingText(finding({ rule: 'wallFoot', params: { ...params, width: 2.5 } }), 'mm', names),
    ).toBe(
      'About 5.70 mm stands above the slope within 2.50 mm of its walls, the most at X 66.30 mm Y 0.80 mm: the tool does not reach the foot of a wall. A smaller tool in the slope finish leaves less.',
    )
    expect(findingTitle(finding({ rule: 'materialStanding', params }))).toBe(
      'Material left standing',
    )
  })

  it('gives a registration hole near a cut its gap and dowel height in project units (DF812)', () => {
    const at = { setup: 'Top', operation: 'Profile 1', aid: 'Registration hole 1', clearance: 1 }
    const text = (rule: string, params: object, units: 'mm' | 'inch' = 'mm') =>
      findingText(
        finding({
          code: 'plan.aid',
          rule,
          message: 'Profile 1 (op-1) cuts into the dowel in Registration hole 1: move the hole',
          planOperationId: 'op-1',
          params: { ...at, ...params },
        }),
        units,
      )
    expect(text('holeInCut', { gap: 0.5 })).toBe(
      '0.50 mm from the cut of Profile 1 (Top): keep 1.00 mm.',
    )
    expect(text('holeInCut', {})).toBe('In the cut of Profile 1 (Top).')
    expect(text('holeInCut', { height: 14 })).toBe(
      'In the cut of Profile 1 (Top): dowel at most 14.00 mm above the table.',
    )
    expect(text('pinHeight', { height: 16.5 })).toBe(
      'Top faces over it: dowel at most 16.50 mm above the table.',
    )
    expect(text('pinHeight', { height: 12.7 }, 'inch')).toContain('0.50')
    expect(text('pinInCut', {})).toBe(
      'Profile 1 cuts into the dowel in Registration hole 1: move the hole.',
    )
  })

  it('says where the laser module meets the stock or a clamp while milling, and what helps (DF832)', () => {
    const at = { setupId: 's', x: 65, y: 30, nozzleZ: -2, top: 0, missing: 4, neededStickout: 34 }
    const text = (rule: string, params: object, units: 'mm' | 'inch' = 'mm') =>
      findingText(finding({ code: 'plan.laser', rule, params: { ...at, ...params } }), units)
    expect(text('moduleStock', { inside: 1 })).toBe(
      'With the tool at X 65.00 mm, Y 30.00 mm the nozzle is at Z -2.00 mm and the stock under it at Z 0.00 mm: 4.00 mm short of a 2.00 mm gap. Use at least 34.00 mm stickout, raise the module or take it off.',
    )
    const inch = text(
      'moduleStock',
      { x: 50.8, y: 25.4, nozzleZ: -2.54, neededStickout: 38.1 },
      'inch',
    )
    expect(inch).toContain('X 2.000 in, Y 1.000 in')
    expect(inch).toContain('Z -0.100 in')
    expect(inch).toContain('1.500 in stickout')
    expect(inch).not.toContain('mm')
    const clamp = text('moduleClamp', { items: 'Clamp 1', maxStickout: 32 })
    expect(clamp).toContain('and Clamp 1 under it')
    expect(clamp).toContain('The tool goes at most 32.00 mm out: use a longer one')
    expect(clamp).toContain('or move Clamp 1.')
    expect(text('moduleUnchecked', { missing: 'focusDistance' })).toContain(
      'Nozzle to focus is not entered',
    )
    expect(text('moduleUnchecked', { missing: 'offset,focusBelowNose' })).toBe(
      'Not entered in the machine: the laser’s offset and the focus below the nose.',
    )
  })

  it('tabs that merge (DF811): the gaps, the operation by name and the tool', () => {
    expect(
      findingText(
        finding({
          code: 'plan.tabsMerge',
          rule: 'merge',
          params: { operation: 'profile1', merged: 2, count: 4, toolDiameter: 6 },
        }),
        'mm',
        { design: () => 'Outline', planOperation: () => 'Outline' } as never,
      ),
    ).toBe(
      '2 of 4 gaps between tabs of Outline are too narrow for the 6.00 mm tool: not cut free there. Use fewer or narrower tabs.',
    )
  })

  it('a roughing suggestion (FR3): the tool, the generated times and the saving', () => {
    expect(
      findingText(
        finding({
          code: 'plan.roughSuggestion',
          rule: 'faster',
          params: {
            tool: 'tool-4',
            toolName: 'Flat 1/4',
            diameter: 6.35,
            seconds: 3492.2,
            suggestedSeconds: 851.2,
            toolChange: 60,
            saved: 2581.1,
          },
        }),
        'mm',
        { design: () => 'Pocket 1', planOperation: () => 'Pocket 1' } as never,
      ),
    ).toBe(
      'Roughing with Flat 1/4 (Ø 6.35 mm) first: 14 min 11 s instead of 58 min 12 s, saves 43 min 1 s.',
    )
    expect(
      findingTitle(
        finding({ code: 'plan.roughSuggestion', rule: 'faster', params: { saved: 2581.1 } }),
      ),
    ).toBe('Rough first: saves 43 min 1 s')
    expect(findingTitle(finding({ code: 'plan.roughSuggestion', rule: 'faster' }))).toBe(
      'Rough first to save time',
    )
    // DF860: the tool's caps, entered or preset values and the calculator's own clamp
    const clamped = (rule: string | undefined, message: string) =>
      findingTitle(finding({ code: 'feeds.feedClamped', ...(rule ? { rule } : {}), message }))
    expect(clamped('toolMaxFeed', 'x')).toBe('Feed held at the tool max')
    expect(clamped('toolMaxPlunge', 'x')).toBe('Plunge held at the tool max')
    expect(clamped(undefined, "Feed rate limited to the tool's max feed: x")).toBe(
      'Feed held at the tool max',
    )
    expect(clamped(undefined, 'Feed rate limited to the machine maximum (X/Y)')).toBe(
      'Feed limited to the machine max',
    )
  })

  it('names operations and setups by name in order, loose-piece, cut-out, corner and rest findings, never by id (DF43)', () => {
    const NAMES: Record<string, string> = {
      pocket1: 'Pocket 1',
      profile1: 'Profile 1',
      'op-2': 'Hole 1',
      top: 'Top',
      bottom: 'Bottom',
    }
    const names = {
      design: (id: string) => NAMES[id] ?? 'Unknown operation',
      planOperation: (id: string) => NAMES[id] ?? 'Unknown operation',
      setup: (id: string) => NAMES[id] ?? 'Unknown',
    }
    const texts = [
      finding({ code: 'plan.order', rule: 'edgeBefore', params: { dependsOn: 'op-2' } }),
      finding({ code: 'plan.order', rule: 'onBefore', params: { dependsOn: 'op-2' } }),
      finding({
        code: 'plan.loosePiece',
        rule: 'profileFirst',
        params: { profile: 'profile1', operation: 'pocket1' },
      }),
      finding({
        code: 'plan.cutoutBeforeSetup',
        rule: 'cutoutLast',
        params: { profile: 'profile1', setupId: 'top', nextSetupId: 'bottom' },
      }),
      finding({
        rule: 'cornerRadius',
        params: { operation: 'pocket1', radius: 3, cornerRadius: 0 },
      }),
      finding({
        code: 'plan.restMaterial',
        rule: 'restMaterial',
        params: { operation: 'pocket1', area: 12.34, u: 10, v: 5 },
      }),
      // DF1365
      finding({
        code: 'plan.restMaterial',
        rule: 'cellsUncut',
        params: { operation: 'pocket1', area: 12.34, share: 0.0312, pieces: 4 },
      }),
      finding({
        code: 'plan.restMaterial',
        rule: 'cellsUncut',
        params: { operation: 'pocket1', area: 2, share: 0.004, pieces: 0 },
      }),
      // DF1399
      finding({
        code: 'plan.restMaterial',
        rule: 'regionUncut',
        params: { operation: 'pocket1', count: 5, diameter: 6, places: '10,5;20,5;30,5' },
      }),
      finding({
        code: 'plan.restMaterial',
        rule: 'regionNoCut',
        params: { operation: 'pocket1', count: 1, diameter: 6, places: '10,5' },
      }),
    ].map((w) => findingText(w, 'mm', names))
    expect(texts).toEqual([
      'This operation chamfers an edge of Hole 1, which comes later.',
      'This operation starts from a surface of Hole 1, which comes later.',
      'Profile 1 is cut before Pocket 1 inside it: the piece may be loose.',
      'Profile 1 cuts through in setup Top before setup Bottom: held only by its tabs while re-fixtured.',
      'Tool radius 3.00 mm is above the smallest inside corner of Pocket 1 (sharp): that corner keeps the tool radius.',
      '12.3 mm² of Pocket 1 near (10.00 mm, 5.00 mm) stays uncut: a neck is narrower than the tool.',
      '12.3 mm² (3.1 %) of Pocket 1 stays uncut: parts of its cells are narrower than the tool.',
      '2 mm² (0.4 %) of Pocket 1 stays uncut: only corners, which keep the tool radius.',
      '5 regions of Pocket 1 are not cut, near (10.00 mm, 5.00 mm), (20.00 mm, 5.00 mm), (30.00 mm, 5.00 mm) and 2 more: narrower than the 6.00 mm tool.',
      'The region of Pocket 1 near (10.00 mm, 5.00 mm) is not cut: no toolpath goes there.',
    ])
    for (const t of texts) expect(t).not.toMatch(/pocket1|profile1|op-2/)
  })

  it('names where the collet nut size is entered (DF132 Q181) and shows the holder collision as the core words it', () => {
    const names = { design: () => '', planOperation: () => '', setup: () => 'Top' }
    expect(
      findingText(
        finding({
          code: 'plan.holder.unknown',
          severity: 'info',
          rule: 'unknown',
          field: 'machine.holder',
          message: 'The machine has no collet nut size: …',
          params: { setupId: 's1' },
        }),
        'mm',
        names,
      ),
    ).toBe(
      'The workholding of Top is checked against the tool only: the machine has no collet nut size. Enter it under Holder in the machine’s Spindle tab (Library) to check the nut and spindle body against the clamps.',
    )
    expect(
      findingText(
        finding({
          code: 'plan.workholding.collision',
          rule: 'holder',
          field: 'stickout',
          message:
            'Pocket 1 (op-1): the collet nut (ER11, Ø19) at Z19 hits Toe clamp 1 near X19 Y40 (tip Z-6, Toe clamp 1 top Z25, margin 2 mm): chuck the tool with at least 36 mm out or move the item',
        }),
      ),
    ).toBe(
      'The collet nut (ER11, Ø19) at Z19 hits Toe clamp 1 near X19 Y40 (tip Z-6, Toe clamp 1 top Z25, margin 2 mm): chuck the tool with at least 36 mm out or move the item.',
    )
  })

  it('words a clamped stepover in the user units (task U2)', () => {
    const w = finding({
      code: 'plan.stepoverClamped',
      severity: 'info',
      rule: 'offsetClearing',
      field: 'stepover',
      message: 'stepover clamped to 3 mm (half the tool) for offset clearing of op-1',
      params: { operation: 'op-1', stepover: 5, effective: 3 },
    })
    expect(findingText(w)).toBe('Clamped to 3.00 mm (half the tool) for offset clearing.')
    expect(findingText(w, 'inch')).not.toContain('mm')
    expect(
      findingText({ ...w, message: 'stepover clamped to 1 mm (the flat radius) for …' }),
    ).toContain('(the flat radius)')
  })

  it('words the region-width tool checks in the user units (BL2)', () => {
    const w = finding({
      rule: 'openingSize',
      message: 'tool diameter must fit the opening of profile1 (4.99 mm at its widest)',
      params: { operation: 'profile1', diameter: 6, opening: 4.99 },
    })
    expect(findingText(w)).toBe(
      'The tool (6.00 mm) is too wide for the opening: it is 4.99 mm at its narrowest.',
    )
    expect(findingText(w, 'inch')).not.toContain('mm')
    expect(findingText(finding({ rule: 'pocketSize', params: { diameter: 6, pocket: 5 } }))).toBe(
      'The tool (6.00 mm) is too wide for the pocket: it is 5.00 mm at its narrowest.',
    )
    // without the numbers, and for other rules, the core text stays
    expect(findingText(finding({ rule: 'openingSize', message: 'too wide' }))).toBe('Too wide.')
    expect(findingText(finding({}))).toBe('No tool assigned.')
  })

  it('names the openingSize check of a design tool (BL2)', () => {
    expect(
      findingText(
        finding({
          code: 'plan.designToolReplaced',
          severity: 'info',
          rule: 'openingSize',
          params: { check: 'openingSize', designTool: 'Flat 6', tool: 'Flat 3' },
        }),
      ),
    ).toBe('The design’s tool, the Flat 6, is too wide for the opening: Flat 3 is used instead.')
  })

  it('names both V-bits, their angles and what follows for the cut (DF1404)', () => {
    const w = finding({
      code: 'plan.vBitAngle',
      severity: 'warning',
      rule: 'wider',
      params: {
        operation: 'line1',
        tool: 'V 90',
        angle: 90,
        designTool: 'V 60',
        designAngle: 60,
        depth: 0.7,
        width: 1.4,
        designWidth: 0.808,
      },
    })
    const names = { design: () => 'Line 1', planOperation: () => '', setup: () => '' }
    expect(findingText(w, 'mm', names)).toBe(
      'Line 1 is cut with V 90 (90°), but designed with V 60 (60°): the cut comes out wider, 1.40 mm instead of 0.81 mm. Assign a 60° V-bit, or choose this one in Design.',
    )
    expect(findingTitle(w)).toBe('V-bit angle differs from the design')
  })

  it('words the design tool findings from their params', () => {
    expect(
      findingText(
        finding({
          code: 'plan.designToolReplaced',
          severity: 'info',
          rule: 'reach',
          params: { check: 'reach', designTool: 'Flat 6', tool: 'Flat 6 long' },
        }),
      ),
    ).toBe('The design’s tool, the Flat 6, does not reach the depth: Flat 6 long is used instead.')
    expect(
      findingText(
        finding({
          code: 'plan.designToolFailed',
          rule: 'fluteLength',
          params: { check: 'fluteLength', designTool: 'Flat 6', alternatives: 'Flat 4, Flat 3' },
        }),
      ),
    ).toBe(
      'The design’s locked tool, the Flat 6, has too short a flute. Tools that fit: Flat 4, Flat 3. Assign another tool here, change the machine, or change the design.',
    )
    expect(
      findingText(
        finding({
          code: 'plan.toolUnresolved',
          rule: 'noMatchingTool',
          params: { designTool: '1/4" flat end mill', alternatives: '' },
        }),
      ),
    ).toBe(
      'No library tool that matches the design’s locked 1/4" flat end mill passes the plan checks. No library tool fits. Add a matching tool to the library, or assign another tool here.',
    )
    // an unlocked tool no library tool fits: the limit the smallest one fails
    expect(
      findingText(
        finding({
          code: 'plan.toolUnresolved',
          rule: 'noFittingTool',
          params: { check: 'cornerRadius', closest: 'Flat 4', alternatives: '' },
        }),
      ),
    ).toBe(
      'No library tool passes the plan checks: the smallest, Flat 4, is too wide for the corner radius. Add a tool that fits to the library, or change the design.',
    )
    // DF1613: what makes the hole, once, not what is wrong with the smallest mill
    const noBore = { closest: 'Flat 3', diameter: 3, hole: 6, alternatives: '' }
    const hole = (params: Record<string, string | number>) =>
      findingText(finding({ code: 'plan.toolUnresolved', rule: 'noFittingTool', params }))
    expect(hole({ ...noBore, check: 'helixDiameter', bottom: 'through' })).toBe(
      'The library has no drill of Ø 6 mm and no flat end mill over Ø 3 mm and under Ø 6 mm: add one, or change the hole.',
    )
    expect(hole({ ...noBore, check: 'helixDiameter', bottom: 'flat' })).toBe(
      'The library has no flat end mill over Ø 3 mm and under Ø 6 mm: add one, or change the hole.',
    )
    // DF541: a depth no tool reaches: the closest tool and the lengths
    expect(
      findingText(
        finding({
          code: 'plan.toolUnresolved',
          rule: 'noFittingTool',
          params: { check: 'fluteLength', closest: 'Flat 6', needed: 20.5, has: 20 },
        }),
      ),
    ).toBe(
      'No library tool passes the plan checks: the closest, Flat 6, has too short a flute (flute 20.00 mm, needs 20.50 mm). Add a tool with a longer flute to the library, or change the design.',
    )
    // an unknown check still reads as a sentence
    expect(
      findingText(
        finding({
          code: 'plan.designToolReplaced',
          params: { check: 'newRule', designTool: 'Flat 6', tool: 'Flat 4' },
        }),
      ),
    ).toContain('Flat 6, fails a plan check: Flat 4 is used instead.')
  })

  it('keeps the core message, sentence-cased, for other codes', () => {
    expect(findingText(finding({}))).toBe('No tool assigned.')
  })
})

describe('past the travel (DF1638)', () => {
  const w = (params: PlanWarning['params'], message = 'stock length exceeds the X travel') =>
    findingText(
      { code: 'plan.machine', severity: 'warning', rule: 'travel', message, params },
      'mm',
    )
  it('gives both lengths and the ways out; Z has none of them', () => {
    expect(w({ axis: 'x', size: 610, travel: 400 })).toMatch(
      /^The stock is 610.* along X, the travel 400.*\. Split the part in Design, or cut the setup in tiles\.$/,
    )
    expect(w({ axis: 'y', size: 606, travel: 400, excess: 206 }, 'profile 1 spans too much')).toBe(
      'Profile 1 spans too much. Split the part in Design, or cut the setup in tiles.',
    )
    expect(w({ axis: 'z', size: 90, travel: 80 })).toBe('Stock length exceeds the X travel.')
  })
})

describe('plan status texts', () => {
  it('leaves the face out of a setup subtitle when the name already says it', () => {
    expect(planMessages.setup.rowMeta('top', 'front left', 0, 'Top')).toBe('G54 front left · 0°')
    expect(planMessages.setup.rowMeta('top', 'front left', 90, 'Flip')).toBe(
      'Top · G54 front left · 90°',
    )
    expect(planMessages.setup.rowMeta('bottom', undefined, 0)).toBe('Bottom · 0°')
  })

  it('names the notes only when there is nothing else (UXD-15)', () => {
    expect(planMessages.warnings.count(0, 0, 2)).toBe('2 notes')
    expect(planMessages.warnings.count(0, 1, 2)).toBe('1 warning')
    expect(runMessages.preflight.planChecksCount(0, 0, 1)).toBe('1 note')
    expect(runMessages.preflight.planChecksCount(1, 2, 3)).toBe('1 error · 2 warnings')
  })

  it('counts errors and warnings, never notes', () => {
    expect(planMessages.warnings.count(0, 0)).toBe('0 warnings')
    expect(planMessages.warnings.count(1, 2)).toBe('1 error, 2 warnings')
  })

  it('DF136 H2: the thin-wall hint in the project units', () => {
    const w = finding({
      code: 'plan.thinWallFinish',
      severity: 'info',
      message: 'x',
      rule: 'thinWallFinish',
      field: 'strategy.finishStepdown',
      params: { web: 1.5, what: 'webs', finishStepdown: 10, suggested: 3 },
    })
    expect(findingText(w)).toBe(
      'The webs are 1.50 mm thin and finished in levels of 10.00 mm: a thin wall bends under a full-height pass. Finish in steps of at most 3.00 mm.',
    )
  })

  it('zHeadroom: a stickout only where the recommended one clears it (DF945)', () => {
    const params = {
      tool: 'Flat 1F',
      stickout: 62,
      clearanceHeight: 20,
      needed: 21,
      available: 11,
      spoilboardThickness: 12,
    }
    const w = (p: PlanWarning['params']) =>
      findingText(finding({ code: 'plan.machine', rule: 'zHeadroom', message: 'core', params: p }))
    expect(w(params)).toContain('lower the clearance height or use a shorter tool.')
    expect(w({ ...params, recommendedStickout: 52 })).toContain(
      'lower the clearance height or use the recommended stickout, 52.00 mm.',
    )
  })

  it('zReach once per setup: the other tools short too, and what to measure (DF150)', () => {
    const w = finding({
      code: 'plan.machine',
      severity: 'warning',
      rule: 'zReach',
      field: 'setup',
      message: 'core text',
      params: {
        tool: 'Flat 1F',
        stickout: 29.7,
        zMin: -10.5,
        lowest: 8.2,
        toolsShort: 3,
        shortMin: 8.4,
      },
    })
    expect(findingText(w)).toBe(
      'Flat 1F at 29.70 mm stickout cannot reach Z-10.50 mm: the Z travel ends at Z8.20 mm. 2 other tools are short too (by at least 8.40 mm). Raise the stock on a thicker spoilboard. If this machine does cut there, the machine profile is off: with Z homed, measure from the collet nut face down to the bare table and enter it as Spindle nose to table under Z height in the machine (Library); check the Z travel and the spoilboard thickness too.',
    )
  })

  it('DF702: a changed stock with both sizes in project units and the way out per status', () => {
    const w = (params: PlanWarning['params'], rule = 'stockSize') =>
      finding({
        code: 'plan.stockChanged',
        severity: 'warning',
        rule,
        params: {
          status: 'settledDesign',
          planLength: 101.6,
          planWidth: 50.8,
          planThickness: 19.05,
          designLength: 101.6,
          designWidth: 50.8,
          designThickness: 12.7,
          ...params,
        },
      })
    expect(findingText(w({}))).toBe(
      'This plan cuts 101.6 × 50.8 × 19.05 mm; the stock in Design is now 101.6 × 50.8 × 12.7 mm. Rebuild the plan to take it.',
    )
    expect(findingText(w({ status: 'finalized' }), 'inch')).toBe(
      'This plan cuts 4 × 2 × 0.75"; the stock in Design is now 4 × 2 × 0.5". Set the plan back to settled design, then rebuild it to take it.',
    )
    expect(findingText(w({ status: 'inUse', designThickness: 19.05 }, 'stockValues'))).toBe(
      'The stock in Design has other values (its material or name) than this plan’s. Duplicate the plan and rebuild the copy to take it.',
    )
    expect(
      findingText(w({ status: 'draft', blocked: 'rebuild blocked: the part doesn’t fit' })),
    ).toContain('now 101.6 × 50.8 × 12.7 mm. The plan cannot take it: the part doesn’t fit.')
  })

  it('DF198 BH8: bedInsert in the project units, the app naming where the placement is set', () => {
    const names = {
      design: () => 'profile 1',
      planOperation: () => 'profile 1',
      setup: () => 'Top',
    }
    const w = finding({
      code: 'plan.workholding.bedInsert',
      severity: 'warning',
      rule: 'bedInsert',
      field: 'strategy.breakthrough',
      params: { setupId: 's', holes: 'C3, D3', x: 50.8, y: 25.4, lowestZ: -20.32 },
    })
    expect(findingText(w, 'inch', names)).toBe(
      'Profile 1 breaks through to Z -0.800 in over bed holes C3, D3 near X 2.000 in Y 1.000 in: the bit cuts into the flush insert. Use less breakthrough, a sacrificial board under the stock, or move the stock off the holes.',
    )
    const unplaced = finding({
      code: 'plan.workholding.bedInsert',
      severity: 'info',
      rule: 'bedInsertUnplaced',
      field: 'setup.placement',
      params: { setupId: 's', axes: 'x,y' },
    })
    expect(findingText(unplaced, 'mm', names)).toBe(
      'Profile 1 breaks through, but the stock’s X and Y placement is not set: the bed’s flush inserts are not checked. Set the placement under On the machine in the setup.',
    )
    // at its field the operation is the one shown
    expect(findingText(w)).toMatch(/^The cut breaks through to Z -20\.32 mm over bed holes C3, D3/)
  })
})

// DF1683: docs/modes/edge-chamfers.md#the-warning-point-on-a-finished-floor
describe('a point on a finished floor', () => {
  it('says how near, where and what to change', () => {
    const w = (rule: string, gap: number) =>
      findingText(
        finding({
          code: 'plan.tipOnFloor',
          rule,
          params: { setupId: 's', gap, x: 50, y: 28.82, z: -5.5 },
        }),
        'mm',
      )
    expect(w('contour', 0)).toBe(
      'The tool’s point runs on a finished floor and may leave a line in it, at X 50.00 mm, Y 28.82 mm, Z -5.50 mm. Set Entry to Contour.',
    )
    expect(w('wall', 0.03)).toBe(
      'The tool’s point comes within 0.03 mm of a finished floor and may leave a line in it, at X 50.00 mm, Y 28.82 mm, Z -5.50 mm. Use a smaller V-bit or make the floor deeper.',
    )
  })
})

// Hardening DF228 RL10 (findings): docs/modes/run-layout.md#implementation-rl10-findings
describe('plan finding titles', () => {
  it('gives every core code a title, and every listed rule its own', () => {
    for (const code of PLAN_WARNING_CODES) {
      const title = findingTitle(finding({ code, rule: 'someNewRule', message: 'x' }))
      expect(title, code).toBe(FINDING_TITLES[code].default)
      expect(title, code).not.toBe(UNKNOWN_FINDING_TITLE)
      for (const [rule, own] of Object.entries(FINDING_TITLES[code].rules ?? {}))
        expect(findingTitle(finding({ code, rule, message: 'x' })), `${code} ${rule}`).toBe(own)
    }
  })

  it('falls back for a code the catalogue does not know', () => {
    expect(findingTitle(finding({ code: 'plan.someday' as PlanWarning['code'] }))).toBe('Check')
  })

  it('says what the finding is about from its params', () => {
    const w = (over: Partial<PlanWarning>) => findingTitle(finding(over))
    expect(
      w({ code: 'plan.workholding.bedInsert', rule: 'bedInsert', params: { holes: 'C3' } }),
    ).toBe('Breakthrough over C3')
    expect(
      w({ code: 'plan.workholding.bedInsert', rule: 'bedInsert', params: { holes: 'C3, D3' } }),
    ).toBe('Breakthrough over C3, D3')
    expect(
      w({
        code: 'plan.workholding.bedInsert',
        rule: 'bedInsert',
        params: { holes: 'A1, A2, A3, A4, A5' },
      }),
    ).toBe('Breakthrough over A1, A2 +3')
    expect(w({ code: 'plan.machine', rule: 'outsideReach', params: { axis: 'x' } })).toBe(
      'Cut past the X reach',
    )
    expect(w({ code: 'plan.machine', rule: 'zeroOutsideReach', params: { axis: 'y' } })).toBe(
      'Work zero out of Y reach',
    )
    expect(w({ code: 'plan.check', rule: 'travel', params: { axis: 'z' } })).toBe(
      'Past the Z travel',
    )
    expect(
      w({
        code: 'plan.machine',
        rule: 'maxFeedRate',
        message: 'plunge rate exceeds the Z max feed rate',
      }),
    ).toBe('Plunge above the Z max')
    expect(
      w({
        code: 'feeds.feedClamped',
        message: 'Plunge rate limited to the machine maximum (Z).',
        params: { suggested: 900, maxFeedRate: 500 },
      }),
    ).toBe('Plunge limited to Z max')
    expect(w({ code: 'feeds.feedClamped', params: { suggested: 9000, spindleSpeed: 18000 } })).toBe(
      'Feed limited to the machine max',
    )
    expect(w({ code: 'feeds.lockInactive', rule: 'lockOutsideAuto', field: 'feedRate' })).toBe(
      'Feed rate lock inactive',
    )
    expect(w({ code: 'plan.thinWallFinish', params: { what: 'pins' } })).toBe(
      'Thin pins in deep levels',
    )
    expect(
      w({
        code: 'plan.alignment',
        rule: 'none',
        message: 'Setup 2 is zeroed on the stock corner only; add alignment points',
      }),
    ).toBe('Zeroed on the corner only')
    expect(w({ code: 'plan.alignment', rule: 'none', message: 'zeroed on its work zero' })).toBe(
      'Zeroed on the work zero only',
    )
    expect(w({ code: 'plan.workholding.none', rule: 'none' })).toBe('No workholding')
    expect(w({ code: 'feeds.powerSkipped', rule: 'feeds.powerSkipped' })).toBe(
      'Spindle power not set',
    )
  })
})
