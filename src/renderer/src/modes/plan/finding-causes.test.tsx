// Hardening DF300 (UX audit 2026-12-08 #5): plan findings of one cause on several operations are
// one card naming the operations (listed on request), with one fix for all where the fix is
// unambiguous (the spindle clamped to the machine, the recommended feed, a slope finish).
// Doc: docs/conventions/ui.md#warnings-and-dfm
import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { PartDTO } from '../../../../core/design/part.dto'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { foldVBitPairs } from '../../../../core/plan/vbit-angle'
import { groupRows, WarningList } from '../../ui'
import { exportWarningViews, openWarningCount } from './ExportDialog'
import { findingText, findingTitle } from '../../messages/plan'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { surfaceMapCovers } from '../run/PlanChecks'
import { findingFix, fixForAll, groupFix, presetCapTarget } from './finding-fixes'
import type { PlanOperationView } from './model'
import { fieldLabel } from './operation-fields'
import {
  findingSubject,
  planWarningCount,
  planWarningLabels,
  planWarningView,
  planWarningViews,
} from './plan-warnings'

const part = {
  operations: ['pocket1', 'pocket2', 'pocket3', 'profile1'].map((id, i) => ({
    id,
    name: i < 3 ? `Pocket ${i + 1}` : 'Profile 1',
  })),
  features: [],
} as unknown as PartDTO

const plan = {
  id: 'plan1',
  design: { part },
  snapshots: [],
  setups: [
    {
      id: 's1',
      name: 'Top',
      operations: ['pocket1', 'pocket2', 'pocket3', 'profile1'].map((d, i) => ({
        id: `op${i + 1}`,
        designOperationIds: [d],
      })),
      passes: [],
    },
  ],
} as unknown as PlanDTO

const spindle = (op: string): PlanWarning => ({
  code: 'plan.machine',
  severity: 'warning',
  rule: 'spindleRange',
  field: 'spindleSpeed',
  planOperationId: op,
  message: 'spindle speed is outside the spindle range (GRBL clamps silently)',
  params: { spindleSpeed: 18000, min: 0, max: 12000 },
})
const rubs = (op: string, field: string, chip: number): PlanWarning => ({
  code: 'feeds.rubbing',
  severity: 'warning',
  rule: field === 'feedRate' ? 'feeds.rubbing' : 'finishRubbing',
  field,
  planOperationId: op,
  message: `Chips are thinner than the data minimum (${chip} mm): the tool rubs and heats.`,
  params: { chipLoad: chip, minimum: 0.1 },
})
const feedView = (id: string, value: number, recommended: number | null) =>
  ({
    id,
    feeds: {
      feedRate: {
        value,
        unit: 'mm/min',
        source: 'preset',
        locked: false,
        recommended: recommended === null ? null : { value: recommended, unit: 'mm/min' },
      },
    },
  }) as unknown as PlanOperationView

describe('the export dialog’s open warnings (DF1596)', () => {
  const loose: PlanWarning = {
    code: 'plan.zRefGone',
    severity: 'warning',
    rule: 'zRefGone',
    planOperationId: 'op4',
    message: 'The part is released early.',
    params: {},
  }
  const list = [rubs('op1', 'feedRate', 0.05), rubs('op2', 'feedRate', 0.05), loose]
  const r = { setupId: 's1', warnings: [], planWarnings: { count: 3 } }

  it('counts the cards of the plan’s list, as the status bar does', () => {
    expect(openWarningCount(r, plan, list, 'mm')).toBe(2)
    expect(planWarningCount(list, plan).warnings).toBe(2)
    // what the program said itself is above the line already
    expect(openWarningCount({ ...r, warnings: [loose] }, plan, list, 'mm')).toBe(1)
  })

  it('keeps the export’s own count until the list is read', () => {
    expect(openWarningCount(r, plan, undefined, 'mm')).toBe(3)
    expect(openWarningCount({ ...r, planWarnings: { count: 0 } }, plan, list, 'mm')).toBe(0)
  })
})

describe('plan findings of one cause (DF300)', () => {
  it('one card per cause, naming its operations; one fix sends every operation’s edit', async () => {
    const apply = vi.fn()
    const select = vi.fn()
    const findings = [
      spindle('op1'),
      rubs('op1', 'feedRate', 0.04),
      rubs('op1', 'spindleSpeed', 0.05),
      spindle('op2'),
      rubs('op2', 'feedRate', 0.04),
      spindle('op3'),
      spindle('op4'),
    ]
    const items = planWarningViews(findings, plan, {
      onSelect: select,
      apply,
      operations: [feedView('op1', 1500, 1800), feedView('op2', 1500, null)],
    })
    const { user, container } = renderUi(<WarningList labels={planWarningLabels} items={items} />)
    const list = screen.getByRole('list', { name: 'Plan checks' })
    // 7 findings, 2 cards
    expect(list.querySelectorAll(':scope > li')).toHaveLength(2)
    const [speed, rub] = [...list.querySelectorAll(':scope > li')] as HTMLElement[]
    expect(within(speed!).getByText('Spindle speed out of range')).toBeTruthy()
    // DF583 (UX audit 3 L15): the count once, the subject itself opens the list
    const count = within(speed!).getByRole('button', { name: '4 operations' })
    expect(count).toHaveAttribute('aria-expanded', 'false')
    expect(within(speed!).queryByRole('button', { name: /^Show the/ })).toBeNull()
    expect(speed!).not.toHaveTextContent(/Show the|4 operations.*4 operations/)
    await user.click(count)
    expect(count).toHaveAttribute('aria-expanded', 'true')
    const ops = within(speed!).getByRole('list', {
      name: 'Operations with Spindle speed out of range',
    })
    expect(
      within(ops)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Pocket 1', 'Pocket 2', 'Pocket 3', 'Profile 1'])
    await user.click(within(speed!).getByRole('button', { name: 'Use 12000 rpm' }))
    expect(apply).toHaveBeenCalledWith(
      ['op1', 'op2', 'op3', 'op4'].map((planOperationId) => ({
        planOperationId,
        overrides: { spindleSpeed: '12000 rpm' },
      })),
    )
    // Tool rubs on two operations (twice on the first): their names, no fix (op2 has none)
    expect(within(rub!).getByRole('button', { name: 'Pocket 1, Pocket 2' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(within(rub!).queryByRole('button', { name: /^Use/ })).toBeNull()
    await expectNoAxeViolations(container)
  })

  it('DF880: a pass’s finding names its operation and pass; its subject opens the field', async () => {
    const select = vi.fn()
    const unset = (field: string): PlanWarning => ({
      code: 'plan.check',
      severity: 'error',
      rule: 'unresolved',
      field: `passes.slope.${field}`,
      planOperationId: 'op1',
      message: `${field} has no entered, preset or calculator value`,
      params: {},
    })
    const findings = [unset('spindleSpeed'), unset('feedRate'), spindle('op2')]
    const items = planWarningViews(findings, plan, { onSelect: select })
    expect(items.map((v) => v.subject)).toEqual([
      'Pocket 1 · Slope finish',
      'Pocket 1 · Slope finish',
      'Pocket 2',
    ])
    const { user } = renderUi(<WarningList labels={planWarningLabels} items={items} />)
    await user.click(screen.getAllByRole('button', { name: 'Pocket 1 · Slope finish' })[0]!)
    expect(select).toHaveBeenCalledWith('op1', findings[0])
    // the Checks block names the field after its pass
    expect(fieldLabel('passes.slope.spindleSpeed')).toBe('Slope finish · Spindle speed')
    expect(fieldLabel('passes.rough.stockRadial')).toMatch(/^Roughing · /)
    expect(findingSubject('Pocket 1', 'feedRate')).toBe('Pocket 1')
  })

  it('DF1411: V-bits of another angle: one card per pair, in the plan and in the export', () => {
    const vBit = (op: string, id: string, tool = 'V 90', angle = 90): PlanWarning => ({
      code: 'plan.vBitAngle',
      severity: 'warning',
      rule: 'wider',
      field: 'tool',
      planOperationId: op,
      message: `${id} is cut with ${tool}`,
      params: {
        operation: id,
        tool,
        angle,
        designTool: 'V 60',
        designAngle: 60,
        depth: 1,
        width: 2,
        designWidth: 1.15,
      },
    })
    const findings = [
      vBit('op1', 'pocket1'),
      vBit('op2', 'pocket2', 'V 120', 120),
      vBit('op3', 'pocket3'),
      vBit('op4', 'profile1'),
    ]
    const cards = (views: ReturnType<typeof planWarningViews>) =>
      groupRows(views, true).map((r) => r.members.map((v) => v.subject))
    const want = [['Pocket 1', 'Pocket 3', 'Profile 1'], ['Pocket 2']]
    expect(cards(planWarningViews(findings, plan))).toEqual(want)
    expect(planWarningViews(findings, plan)[0]!.group?.text).toBe(
      'Cut with V 90 (90°), but designed with V 60 (60°): the cuts come out wider, at most 2.00 mm instead of 1.15 mm. Assign a 60° V-bit, or choose this one in Design.',
    )
    const folded = foldVBitPairs(findings)
    expect(folded).toHaveLength(2)
    expect(cards(exportWarningViews(folded, plan, 'mm'))).toEqual(want)
    // the clones of a Line are in the same card as another Line
    const clone = (n: number) => ({
      id: `clones1_${n}_pocket1`,
      name: `Pocket 1 · ${n}`,
      featureId: 'clones1',
      featureRole: `${n}_pocket1`,
    })
    const cloned = {
      ...plan,
      design: {
        part: {
          operations: [part.operations[0], clone(2), part.operations[2]],
          features: [
            {
              id: 'clones1',
              kind: 'clones',
              name: 'Clones 1',
              source: { operationIds: ['pocket1'] },
            },
          ],
        },
      },
      setups: [
        {
          id: 's1',
          name: 'Top',
          operations: ['pocket1', 'clones1_2_pocket1', 'pocket3'].map((d, i) => ({
            id: `op${i + 1}`,
            designOperationIds: [d],
          })),
          passes: [],
        },
      ],
    } as unknown as PlanDTO
    const three = [vBit('op1', 'pocket1'), vBit('op2', 'clones1_2_pocket1'), vBit('op3', 'pocket3')]
    // alone the two positions are a clone group
    expect(planWarningView(three[0]!, cloned).group).toBeDefined()
    expect(groupRows(planWarningViews(three, cloned), true)).toHaveLength(1)
  })

  it('a finding of one operation keeps its card; its own fix', () => {
    const apply = vi.fn()
    const [only] = planWarningViews([rubs('op1', 'feedRate', 0.04)], plan, {
      apply,
      operations: [feedView('op1', 1500, 1800)],
    })
    expect(only!.group).toBeUndefined()
    expect(only!.subject).toBe('Pocket 1')
    only!.fix!.onApply()
    expect(apply).toHaveBeenCalledWith([
      { planOperationId: 'op1', overrides: { feedRate: '1800 mm/min' } },
    ])
  })

  it('the fixes: spindle to the limit it passes, the higher recommended feed, a slope finish', () => {
    expect(
      findingFix(
        { ...spindle('op1'), params: { spindleSpeed: 4000, min: 5000, max: 12000 } },
        [],
        'mm',
      )?.label,
    ).toBe('Use 5000 rpm')
    // a recommendation not above the feed: no fix
    expect(findingFix(rubs('op1', 'feedRate', 0.04), [feedView('op1', 1500, 1400)], 'mm')).toBe(
      undefined,
    )
    expect(
      findingFix(
        {
          code: 'plan.check',
          severity: 'warning',
          rule: 'slopeSteps',
          field: 'passes',
          planOperationId: 'op3',
          message: 'the slope keeps the clearing’s steps: add a slope pass',
          params: { angle: 10 },
        },
        [],
        'mm',
      ),
    ).toEqual({
      label: 'Add slope finish',
      kind: 'slope',
      edits: [{ planOperationId: 'op3', passes: [{ type: 'slope', enabled: true }] }],
    })
    // DF1635: no fix that makes a pass without a tool; one there without it gets the tool that fits
    const steps = (params: object) => ({
      code: 'plan.check' as const,
      severity: 'warning' as const,
      rule: 'slopeSteps',
      field: 'passes',
      planOperationId: 'op3',
      message: 'the slope keeps the clearing’s steps',
      params: { angle: 10, ...params },
    })
    expect(findingFix(steps({ match: 160, widest: 15 }), [], 'mm')).toBeUndefined()
    expect(findingText(steps({ match: 160, widest: 15, pass: 'on' }), 'mm')).toBe(
      'The clearing’s steps stay on the slope: its slope finish has no tool and cuts nothing. Add a ball end mill up to 15.00 mm or a 160° V-bit to the library, then choose it in the pass.',
    )
    expect(findingFix(steps({ tool: 'Ball 6', pass: 'on' }), [], 'mm')).toMatchObject({
      label: 'Choose its tool',
      tip: 'Ball 6',
    })
    // DF1641: a slope finish switched off is switched on, not added again
    expect(findingFix(steps({ tool: 'Ball 6', pass: 'off' }), [], 'mm')).toMatchObject({
      label: 'Turn on slope finish',
      edits: [{ planOperationId: 'op3', passes: [{ type: 'slope', enabled: true }] }],
    })
    expect(findingText(steps({ tool: 'Ball 6' }), 'mm')).toBe(
      'The clearing’s steps stay on the slope: add a slope finish, Ball 6 fits.',
    )
    // DF1123: a wide bevel without a roughing, where the edge takes one
    const wide = (canRough: 0 | 1) => ({
      code: 'plan.check' as const,
      severity: 'warning' as const,
      rule: 'bevelNoRough',
      field: 'passes',
      planOperationId: 'op5',
      message: 'the bevel is wider than the V-bit’s cutting edge',
      params: { width: 6, cuttingEdge: 3, canRough },
    })
    expect(findingFix(wide(1), [], 'mm')).toEqual({
      label: 'Add roughing',
      kind: 'rough',
      edits: [{ planOperationId: 'op5', passes: [{ type: 'rough', enabled: true }] }],
    })
    expect(findingFix(wide(0), [], 'mm')).toBeUndefined()
    // FR3: the suggested roughing pass with its library tool (docs/modes/rough-suggestion.md#ui)
    const rough = {
      code: 'plan.roughSuggestion' as const,
      severity: 'info' as const,
      rule: 'faster',
      field: 'passes.rough',
      planOperationId: 'op4',
      message: 'a roughing pass with Flat 1/4 first takes 851 s instead of 3492 s',
      params: { tool: 'tool-4', toolName: 'Flat 1/4', diameter: 6.35, seconds: 3492.2 },
    }
    expect(findingFix(rough, [], 'mm')).toEqual({
      label: 'Add roughing',
      kind: 'rough',
      edits: [{ planOperationId: 'op4', passes: [{ type: 'rough', tool: 'tool-4' }] }],
    })
    expect(findingFix({ ...rough, params: {} }, [], 'mm')).toBeUndefined()
    // DF1159: a slope's quicker pair, the values that are named
    const pair = {
      code: 'plan.check' as const,
      severity: 'info' as const,
      rule: 'pairFaster',
      field: 'stepdown',
      planOperationId: 'op4',
      message: '80 s instead of 100 s with the slope finish',
      params: { stepdown: 1.22, stepover: 1.18, feedRate: 555, seconds: 80, before: 100 },
    }
    expect(findingFix(pair, [], 'mm')).toEqual({
      label: 'Use this cut',
      kind: 'pair',
      tip: '1.22 mm, 1.18 mm, 555 mm/min',
      edits: [
        {
          planOperationId: 'op4',
          overrides: { stepdown: '1.22 mm', stepover: '1.18 mm', feedRate: '555 mm/min' },
        },
      ],
    })
    expect(
      findingFix({ ...pair, rule: 'pairSlower', params: { stepdown: 2 } }, [], 'mm')?.edits,
    ).toEqual([{ planOperationId: 'op4', overrides: { stepdown: '2 mm' } }])
    expect(findingFix({ ...pair, params: {} }, [], 'mm')).toBeUndefined()
    // DF1143: a slow stepdown reset, on the pass that has it
    const slow = {
      ...pair,
      rule: 'slowStepdown',
      message: 'slow',
      params: { stepdown: 0.9, seconds: 306, before: 1440 },
    }
    expect(findingTitle(slow)).toBe('Slow stepdown: 24 min, automatic ≈ 5 min')
    expect(findingFix(slow, [], 'mm')).toEqual({
      label: 'Reset stepdown',
      kind: 'stepdown',
      tip: '0.9 mm',
      edits: [{ planOperationId: 'op4', overrides: { stepdown: null } }],
    })
    expect(findingFix({ ...slow, field: 'passes.rough.stepdown' }, [], 'mm')?.edits).toEqual([
      { planOperationId: 'op4', overrides: { stepdown: null }, passType: 'rough' },
    ])
    // DF1162: offset rings slower than adaptive clearing
    expect(findingFix({ ...pair, rule: 'slopeAdaptive', field: 'clearing' }, [], 'mm')).toEqual({
      label: 'Use adaptive clearing',
      kind: 'adaptive',
      edits: [
        { planOperationId: 'op4', passes: [{ type: 'clear', params: { clearing: 'adaptive' } }] },
      ],
    })
    // TP5: separate regions cut level by level, faster one after the other
    const region = {
      ...pair,
      rule: 'regionFaster',
      field: 'order',
      message: 'slow',
      params: { seconds: 240, before: 372 },
    }
    expect(findingTitle(region)).toBe('By depth: 6 min 12 s, by region 4 min')
    expect(findingFix(region, [], 'mm')).toEqual({
      label: 'Cut by region',
      kind: 'region',
      edits: [{ planOperationId: 'op4', passes: [{ type: 'clear', params: { order: 'region' } }] }],
    })
    // DF1279: adaptive much slower than the offset passes, back on the pass that has it
    const plain = {
      ...pair,
      rule: 'adaptiveSlower',
      field: 'passes.rough.clearing',
      message: 'slow',
      params: { stepdown: 0.25, seconds: 424, before: 2647, pass: 'profile' },
    }
    const back = {
      params: { clearing: null },
      feeds: { overrides: { stepdown: null, stepover: null, feedRate: null } },
    }
    expect(findingTitle(plain)).toBe('Adaptive: 44 min 7 s, offset 7 min 4 s')
    expect(findingFix(plain, [], 'mm')).toEqual({
      label: 'Use offset clearing',
      kind: 'plain',
      tip: 'Stepdown 0.25 mm, full-width slots',
      edits: [{ planOperationId: 'op4', passes: [{ type: 'rough', ...back }] }],
    })
    expect(findingFix({ ...plain, field: 'clearing' }, [], 'mm')?.edits).toEqual([
      { planOperationId: 'op4', passes: [{ type: 'profile', ...back }] },
    ])
    // DF1325: adaptive asked, offset passes cut: the same way back
    const unused = {
      code: 'plan.adaptiveUnused' as const,
      severity: 'info' as const,
      rule: 'narrow',
      planOperationId: 'op4',
      field: 'clearing',
      message: 'too little room; a slot 12.7 mm wide has room',
      params: { setupId: 'setup-1', pass: 'profile', slot: 12.7 },
    }
    expect(findingTitle(unused)).toBe('Too narrow for adaptive')
    expect(findingText(unused, 'inch')).toBe('Too little room; a slot 0.500 in wide has room.')
    expect(findingFix(unused, [], 'mm')).toEqual({
      label: 'Use offset clearing',
      kind: 'plain',
      edits: [{ planOperationId: 'op4', passes: [{ type: 'profile', ...back }] }],
    })
    // DF984: a setup's order, no operation's (docs/modes/plan-v0.4.md#passes-with-their-own-tool-df984)
    expect(
      findingFix(
        {
          code: 'plan.toolOrder',
          severity: 'info',
          rule: 'fewerChanges',
          message: 'Bottom: another machining order saves 1 tool change',
          params: { setupId: 'setup-1', saved: 1 },
        },
        [],
        'mm',
      ),
    ).toEqual({
      label: 'Group by tool',
      kind: 'order',
      edits: [{ setupId: 'setup-1', passOrder: 'byTool' }],
    })
    // DF1440: a tile mark on the part, with and without waste to move it into
    const mark = (noWaste: object): PlanWarning => ({
      code: 'plan.overcut',
      severity: 'error',
      rule: 'part',
      message: '',
      planOperationId: 'op1',
      params: { into: 0.4, depth: 0.4, x: 1, y: 2, z: 3, count: 1, wall: 0, aid: 1, ...noWaste },
    })
    expect(findingText(mark({}), 'mm')).toMatch(/Move it into the waste\.$/)
    expect(findingText(mark({ noWaste: 1 }), 'mm')).toMatch(
      /There is no waste here: leave a border round the part, or face it off\.$/,
    )
    const stays = { ...mark({ noWaste: 1 }), code: 'plan.tiling' as const, rule: 'markOnPart' }
    expect(findingTitle(stays)).toBe('Mark on the part · no waste')
    // DF1485: the end of a valley, deeper than along its line, and alone
    const valley = (more: object): PlanWarning => ({
      code: 'plan.check',
      severity: 'warning',
      rule: 'valleyCut',
      message: '',
      planOperationId: 'op1',
      params: { height: 2.7, excess: 0.1, sizeX: 3, sizeY: 50, x: 38, y: 10, ...more },
    })
    const end = { endHeight: 13.2, endX: 39, endY: 1 }
    expect(findingText(valley({}), 'mm')).not.toMatch(/end of/)
    expect(findingText(valley(end), 'mm')).toMatch(
      /two floors meet, over .* At an end of that line, X 39.00 mm Y 1.00 mm, it cuts up to 13.20 mm deep\./,
    )
    expect(findingText(valley({ ...end, height: 13.2 }), 'mm')).toMatch(
      /13.20 mm deep into the fin at an end of the line where two floors meet, at X 39.00 mm/,
    )
    // DF1439: a facing of the plane, in the design, before what stands on it
    const PLANE = { planeName: 'Bevel', facePlane: 'plane1', faceBefore: 'line1' }
    const cone: PlanWarning = {
      code: 'plan.overcut',
      severity: 'error',
      rule: 'part',
      message: '',
      planOperationId: 'op1',
      params: { ...mark({ aid: 0 }).params, ...PLANE },
    }
    expect(findingText(cone, 'mm')).toMatch(/Face Bevel before it: the tool widens/)
    expect(findingFix(cone, [], 'mm')).toEqual({
      label: 'Face Bevel first',
      kind: 'facePlane',
      tip: 'A facing on the plane, before this operation in the design',
      edits: [{ facePlane: 'plane1', before: 'line1' }],
    })
    // a plan that no longer follows its design: said, not offered
    expect(findingFix({ ...cone, params: { planeName: 'Bevel' } }, [], 'mm')).toBeUndefined()
    // DF988, DF1002: a face cut both ways: a floor pass One way
    expect(
      findingFix(
        {
          code: 'plan.facingFinish',
          severity: 'info',
          rule: 'bothWays',
          message: '',
          planOperationId: 'op1',
          params: { operation: 'facing1', finish: 2.49, stepover: 4.665 },
        },
        [],
        'mm',
      ),
    ).toEqual({
      label: 'Finish one way',
      kind: 'face',
      tip: 'Floor pass one way, rows 2.49 mm apart',
      edits: [
        {
          planOperationId: 'op1',
          passes: [
            {
              type: 'floor',
              enabled: true,
              params: { floorPattern: 'oneWay' },
              feeds: { overrides: { stepover: '2.49 mm' } },
            },
          ],
        },
      ],
    })
    // an own-tool pass's speed (ownerFindings' `passes.<type>.` field): that pass's feeds
    expect(
      findingFix({ ...spindle('op3'), field: 'passes.slope.spindleSpeed' }, [], 'mm')?.edits,
    ).toEqual([
      { planOperationId: 'op3', overrides: { spindleSpeed: '12000 rpm' }, passType: 'slope' },
    ])
    expect(findingFix({ ...spindle('op3'), field: 'passes.slope.feedRate' }, [], 'mm')).toBe(
      undefined,
    )
    // a group's members with different fixes: none
    const a = findingFix(spindle('op1'), [], 'mm')
    const b = findingFix(
      { ...spindle('op2'), params: { spindleSpeed: 1, min: 5000, max: 12000 } },
      [],
      'mm',
    )
    expect(groupFix([a, b])).toBeUndefined()
    expect(groupFix([a, undefined])).toBeUndefined()
  })

  it('DF1236: travel low over an uneven raw top: both heights named, one press raises them', () => {
    const w = (params: PlanWarning['params']): PlanWarning => ({
      code: 'plan.rawTop',
      severity: 'warning',
      rule: 'heightLow',
      field: 'setup.retractHeight',
      message: '',
      params: { setupId: 's1', margin: 1, ...params },
    })
    const one = w({ retractHeight: 1, clearanceHeight: 10, needed: 1.5, flatness: 0.5 })
    expect(findingTitle(one)).toBe('Travel low over the raw top')
    expect(findingText(one, 'mm')).toBe(
      'Retract height 1.00 mm: the raw top may stand 0.50 mm higher than where Z0 is set. Use at least 1.50 mm to travel 1.00 mm above it.',
    )
    expect(findingFix(one, undefined, 'mm')).toEqual({
      label: 'Raise to 1.5 mm',
      kind: 'heights',
      tip: 'Retract height 1.5 mm',
      edits: [{ setupId: 's1', retractHeight: '1.5 mm' }],
    })
    // rounded up, and the clearance height kept above the retract height
    const both = w({ retractHeight: 1, clearanceHeight: 1.2, needed: 1.5, flatness: 0.5, over: 1 })
    expect(findingText(both, 'inch')).toBe(
      'Retract height 0.039 in, clearance height 0.047 in: the raw top may stand more than 0.020 in higher than where Z0 is set. Use at least 0.059 in to travel 0.039 in above it.',
    )
    expect(findingFix(both, undefined, 'inch')).toEqual({
      label: 'Raise to 0.06 in',
      kind: 'heights',
      tip: 'Retract height 0.06 in, clearance height 0.07 in',
      edits: [{ setupId: 's1', retractHeight: '0.06 in', clearanceHeight: '0.07 in' }],
    })
  })

  it('DF1406: a retract height under the travel margin: the value to set, one press sets it', () => {
    const w: PlanWarning = {
      code: 'plan.travel',
      severity: 'error',
      rule: 'retractLow',
      field: 'setup.retractHeight',
      planOperationId: 'op1',
      message: 'core',
      params: { setupId: 's1', z: 0.3, retractHeight: 0.3, clearanceHeight: 10, needed: 0.5 },
    }
    expect(findingTitle(w)).toBe('Retract height too low')
    expect(findingText(w, 'mm')).toBe(
      'The retract height is 0.30 mm, but travel stays at least 0.50 mm above the material. Set the retract height to 0.50 mm or more.',
    )
    expect(findingFix(w, [], 'mm')?.edits).toEqual([{ setupId: 's1', retractHeight: '0.5 mm' }])
    expect(findingFix(w, [], 'inch')?.edits).toEqual([{ setupId: 's1', retractHeight: '0.02 in' }])
  })

  it('DF1235: a facing of an uneven raw top: both numbers, no fix (the depth is the design’s)', () => {
    const w = (rule: string, params: PlanWarning['params']): PlanWarning => ({
      code: 'plan.rawTop',
      severity: 'warning',
      rule,
      planOperationId: 'op1',
      message: '',
      params: { setupId: 's1', operation: 'facing1', flatness: 0.5, ...params },
    })
    const shallow = w('facingShallow', { depth: 0.3 })
    expect(findingTitle(shallow)).toBe('Facing may leave raw spots')
    expect(findingText(shallow, 'mm')).toBe(
      'Faces 0.30 mm deep, but the raw top may be 0.50 mm lower in places than where Z0 is set: raw spots may stay. Face at least 0.50 mm deep.',
    )
    expect(findingText(w('facingShallow', { depth: 0.3, over: 1 }), 'inch')).toBe(
      'Faces 0.012 in deep, but the raw top may be more than 0.020 in lower in places than where Z0 is set: raw spots may stay. Face deeper than the top is uneven.',
    )
    const deep = w('firstPassDeep', { first: 1, reach: 1.5, allowed: 1 })
    expect(findingTitle(deep)).toBe('First pass may cut too deep')
    expect(findingText(deep, 'mm')).toBe(
      'The first pass goes 1.00 mm deep, but the raw top may stand 0.50 mm higher in places than where Z0 is set: there it cuts 1.50 mm, and the feeds are for 1.00 mm. Use a smaller stepdown.',
    )
    // DF1332: one per setup, the others counted
    const text = (more: number) => findingText({ ...deep, params: { ...deep.params, more } }, 'mm')
    expect(text(1)).toMatch(
      /smaller stepdown\. The same goes for 1 more operation of this setup\.$/,
    )
    expect(text(2)).toMatch(/The same goes for 2 more operations of this setup\.$/)
    for (const x of [shallow, deep]) expect(findingFix(x, [], 'mm')).toBeUndefined()
  })

  it('DF1237: sizes and the laser on an uneven raw top, and what a surface map covers', () => {
    const w = (rule: string, params: PlanWarning['params']): PlanWarning => ({
      code: 'plan.rawTop',
      severity: 'warning',
      rule,
      planOperationId: 'op1',
      message: '',
      params: { setupId: 's1', flatness: 0.2, ...params },
    })
    const groove = w('grooveUneven', { width: 0.6, least: 0.2, most: 1 })
    expect(findingTitle(groove)).toBe('Groove width uneven on the raw top')
    expect(findingText(groove, 'mm')).toBe(
      '0.60 mm wide where Z0 is set, but the raw top may be 0.20 mm higher or lower in places: there it comes out from 0.20 mm to 1.00 mm wide. Face the top first, or follow a surface map in Run.',
    )
    const hole = w('holeUneven', {
      depth: 0.2,
      least: 0,
      most: 0.7,
      flatness: 0.5,
      over: 1,
      more: 2,
    })
    expect(findingText(hole, 'mm')).toBe(
      '0.20 mm deep where Z0 is set, but the raw top may be more than 0.50 mm higher or lower in places: there it comes out from nothing to 0.70 mm deep, or more off. Face the top first, or follow a surface map in Run. The same goes for 2 more operations of this setup.',
    )
    const laser = w('laserUneven', {})
    expect(findingText(laser, 'mm')).toContain('a surface map does not move the laser')
    expect([groove, hole, laser].map(surfaceMapCovers)).toEqual([true, true, false])
  })

  it('DF1331: travel too close to an uneven raw top names it, in both units', () => {
    const w: PlanWarning = {
      code: 'plan.travel',
      severity: 'error',
      rule: 'travelOverRawTop',
      planOperationId: 'op1',
      message: 'raw',
      params: { setupId: 's1', x: 1, y: 2, z: 1.2, material: 0.5, flatness: 0.5 },
    }
    expect(findingTitle(w)).toBe('Travel low over the raw top')
    expect(findingText(w, 'mm')).toBe(
      'Travel at Z 1.20 mm comes too close to the raw top, which may stand 0.50 mm higher in places than where Z0 is set. Raise the retract and clearance heights, or face the top first.',
    )
    expect(findingText({ ...w, params: { ...w.params, over: 1 } }, 'inch')).toBe(
      'Travel at Z 0.047 in comes too close to the raw top, which may stand more than 0.020 in higher in places than where Z0 is set. Raise the retract and clearance heights, or face the top first.',
    )
    expect(findingFix(w, [], 'mm')).toBeUndefined()
  })

  it('DF1010: a rubbing finish in metal: the speed on the finishing pass only, or no fix', () => {
    const view = { id: 'op1', auto: 'on' } as unknown as PlanOperationView
    const w = rubs('op1', 'spindleSpeed', 0.005)
    const fix = (params: PlanWarning['params'], ops = [view]) =>
      findingFix({ ...w, params }, ops, 'mm')
    const own = {
      label: 'Use 14650 rpm',
      kind: 'spindle',
      edits: [
        { planOperationId: 'op1', overrides: { spindleSpeed: '14650 rpm' }, passType: 'walls' },
      ],
    }
    expect(fix({ finishSpindleSpeed: 14650 })).toEqual(own)
    // the pass's own entry needs no auto mode
    expect(fix({ finishSpindleSpeed: 14650 }, [])).toEqual(own)
    expect(fix({ allowanceForMinimum: 1.9 })).toBeUndefined()
    // wood: the operation's speed, locked, as before
    expect(fix({ spindleSpeedForMinimum: 4240 })?.edits).toEqual([
      {
        planOperationId: 'op1',
        overrides: { spindleSpeed: '4240 rpm' },
        locks: { spindleSpeed: true },
      },
    ])
  })

  it('DF653: the fix for all operations with the same finding and fix, one edit each', () => {
    const findings = [
      spindle('op1'),
      spindle('op2'),
      { ...spindle('op2'), field: 'passes.slope.spindleSpeed' },
      // the minimum passed: another fix, not in "All"
      { ...spindle('op3'), params: { spindleSpeed: 1, min: 5000, max: 12000 } },
      rubs('op1', 'feedRate', 0.04),
    ]
    const all = fixForAll(spindle('op1'), findings, [], 'mm')!
    expect(all.operations).toBe(2)
    expect(all.fix.edits).toEqual([
      { planOperationId: 'op1', overrides: { spindleSpeed: '12000 rpm' } },
      { planOperationId: 'op2', overrides: { spindleSpeed: '12000 rpm' } },
      { planOperationId: 'op2', overrides: { spindleSpeed: '12000 rpm' }, passType: 'slope' },
    ])
    // one operation alone, or a finding without a fix: no "All"
    expect(fixForAll(spindle('op1'), [spindle('op1')], [], 'mm')).toBeUndefined()
    expect(fixForAll(rubs('op1', 'spindleSpeed', 0.04), findings, [], 'mm')).toBeUndefined()
  })

  it('DF653: "Cap preset in library" only for a library preset’s speed above the machine', () => {
    const view = (source: string, value = 18000, presetName: string | null = 'Sheet') =>
      ({
        id: 'op1',
        tool: { snapshotId: 's', libraryItemId: 'tool-1', name: 'Flat 6' },
        presetName,
        feeds: { spindleSpeed: { value, unit: 'rpm', source } },
      }) as unknown as PlanOperationView
    expect(presetCapTarget(spindle('op1'), view('preset'))).toEqual({
      itemId: 'tool-1',
      preset: 'Sheet',
      field: 'spindleSpeed',
    })
    // an entered value, the calculator, no preset, a slope pass's own speed, under the minimum
    expect(presetCapTarget(spindle('op1'), view('override'))).toBeUndefined()
    expect(presetCapTarget(spindle('op1'), view('calculator'))).toBeUndefined()
    expect(presetCapTarget(spindle('op1'), view('preset', 18000, null))).toBeUndefined()
    expect(
      presetCapTarget({ ...spindle('op1'), field: 'passes.slope.spindleSpeed' }, view('preset')),
    ).toBeUndefined()
    expect(presetCapTarget(spindle('op1'), view('preset', 1000))).toBeUndefined()
  })

  it('DF571: a rubbing finishing pass locks the spindle speed that makes a real chip (auto mode)', () => {
    const finish = {
      ...rubs('op1', 'spindleSpeed', 0.046),
      params: { chipLoad: 0.046, minimum: 0.127, spindleSpeedForMinimum: 4240 },
    }
    const auto = { id: 'op1', auto: 'on', feeds: {} } as unknown as PlanOperationView
    expect(findingFix(finish, [auto], 'mm')).toEqual({
      label: 'Use 4240 rpm',
      kind: 'spindle',
      edits: [
        {
          planOperationId: 'op1',
          overrides: { spindleSpeed: '4240 rpm' },
          locks: { spindleSpeed: true },
        },
      ],
    })
    // on a preset the feed would not follow a lock: no fix; none without the speed
    expect(findingFix(finish, [{ ...auto, auto: 'off' }], 'mm')).toBeUndefined()
    expect(findingFix(rubs('op1', 'spindleSpeed', 0.046), [auto], 'mm')).toBeUndefined()
    // DF862: a rough pass's finding (ownerFindings' `passes.rough.` field) edits the rough pass,
    // never the cutting pass, whatever the cutting pass's mode
    const rough = { ...finish, field: 'passes.rough.spindleSpeed' }
    expect(findingFix(rough, [{ ...auto, auto: 'off' }], 'mm')?.edits).toEqual([
      {
        planOperationId: 'op1',
        overrides: { spindleSpeed: '4240 rpm' },
        locks: { spindleSpeed: true },
        passType: 'rough',
      },
    ])
    expect(
      findingFix({ ...spindle('op1'), field: 'passes.rough.spindleSpeed' }, [], 'mm')?.edits,
    ).toEqual([
      { planOperationId: 'op1', overrides: { spindleSpeed: '12000 rpm' }, passType: 'rough' },
    ])
  })

  it('DF1169: Add slope finish on a chamfer beside a slope left in steps, one line', () => {
    const steps = (more: object): PlanWarning => ({
      code: 'plan.check',
      severity: 'error',
      rule: 'cutIntoMaterial',
      planOperationId: 'op2',
      message: 'the tool cuts under material',
      params: {
        setupId: 's1',
        x: 1,
        y: 2,
        z: -5,
        material: -2,
        role: 'cut',
        stepsOf: 'op1',
        ...more,
      },
    })
    const fits = steps({ stepsTool: 'Ball 6' })
    expect(findingFix(fits, [], 'mm')).toEqual({
      label: 'Add slope finish',
      kind: 'slope',
      tip: 'Ball 6',
      edits: [{ planOperationId: 'op1', passes: [{ type: 'slope', enabled: true }] }],
    })
    expect(findingFix(steps({ stepsTool: 'Ball 6', stepsPass: 'off' }), [], 'mm')).toMatchObject({
      label: 'Turn on slope finish',
    })
    expect(findingText(fits, 'mm')).toBe(
      'The slope beside this edge still stands in steps: finish it first.',
    )
    // no tool in the library: what to get, no button
    const none = steps({ stepsWidest: 8.1 })
    expect(findingFix(none, [], 'mm')).toBeUndefined()
    expect(findingText(none, 'mm')).toBe(
      'The slope beside this edge still stands in steps: add a ball end mill up to 8.10 mm to the library, then a slope finish.',
    )
  })

  it('DF891: Add margin on a slope finish’s Cut under uncut material, its tip, one edit', async () => {
    const apply = vi.fn()
    const refused: PlanWarning = {
      code: 'plan.check',
      severity: 'error',
      rule: 'cutIntoMaterial',
      planOperationId: 'op1',
      message: 'the tool cuts at X 0.001 Y 2.261 Z -5.737 under material up to Z -2.44',
      params: { setupId: 's1', x: 0.001, y: 2.261, z: -5.737, material: -2.44, role: 'link' },
    }
    // without the core's fix (another pass, or none found): no button
    expect(findingFix(refused, [], 'mm')).toBeUndefined()
    const fixable = { ...refused, params: { ...refused.params, fixMargin: 2.5, fixSides: 'vMin' } }
    expect(findingFix(fixable, [], 'mm')).toEqual({
      label: 'Add margin',
      kind: 'margin',
      tip: '2.5 mm at Front',
      edits: [
        {
          planOperationId: 'op1',
          passes: [{ type: 'slope', params: { margin: '2.5 mm', marginSides: 'vMin' } }],
        },
      ],
    })
    expect(
      findingFix(
        { ...fixable, params: { ...fixable.params, fixMargin: 4, fixSides: 'uMin,uMax' } },
        [],
        'inch',
      )?.tip,
    ).toBe('0.1575 in at Left, Right')
    const items = planWarningViews([fixable], plan, { apply })
    const { user, container } = renderUi(<WarningList labels={planWarningLabels} items={items} />)
    const button = screen.getByRole('button', { name: 'Add margin' })
    await user.hover(button)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('2.5 mm at Front')
    await user.click(button)
    // one gesture: the slope pass's two params in one update
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledWith([
      {
        planOperationId: 'op1',
        passes: [{ type: 'slope', params: { margin: '2.5 mm', marginSides: 'vMin' } }],
      },
    ])
    await expectNoAxeViolations(container)
  })
})
