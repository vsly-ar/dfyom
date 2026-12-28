// Help tips (DF229): the copy rules of docs/conventions/info-tips.md#copy-rules on every HelpTip of
// the catalogues, and coverage: every GRBL 1.1 setting has a compact tip (`grblHelp`), including
// every setting a machine field maps (`mappedSetting`); every term link and More › reaches a help
// article (src/core/help).
// Doc: docs/conventions/info-tips.md#help-tips-df229, docs/plans/proposal-help-tips.md#27-tests
import { describe, expect, it } from 'vitest'
import { mappedSetting } from '../../../core/library/grbl-import'
import { machineValues, rpm } from '../../../core/library/library.fixture'
import { GRBL_SETTINGS } from '../../../core/run/grbl/settings-catalog'
import { helpLibrary } from '../../../core/help/bundled'
import { wikiLinks, wikiPlainText } from '../../../shared/wiki-link'
import { grblNumbers, helpTipSpeech, tipSentence, type HelpTip } from '../ui/info/help-tip'
import { chamferMessages } from './chamfer'
import { cornerReliefMessages } from './corner-reliefs'
import { designMessages } from './design'
import { DESIGN_ARTICLES } from './design-help'
import { grblHelp } from './grbl'
import { laserMessages } from './laser'
import { libraryMessages } from './library'
import { lineMessages } from './line'
import { referenceMessages } from './reference'
import { RUN_ARTICLES, runMessages, runTips } from './run'
import { shapeMessages } from './shape'

const machineTips = libraryMessages.machine.tips
/** Choice and switch fields: their Typical names a choice, not a number with a unit. */
const CHOICE_TIPS = new Set([
  'rigidity',
  'probe.kind',
  'probe.carriage3d',
  'homingCorner',
  'softLimits',
  'controller',
  'toolChanger',
  'programUnits',
  'spindle.control',
])

/** Term links and More › of `tips` that reach no article or heading. */
function unresolved(tips: Readonly<Record<string, HelpTip>>): string[] {
  const lib = helpLibrary()
  const hasAnchor = (id: string, anchor: string | undefined) =>
    anchor === undefined || lib.get(id)?.headings.some((h) => h.slug === anchor) === true
  const missing: string[] = []
  for (const [n, tip] of Object.entries(tips)) {
    for (const part of [tip.what, tip.why, tip.typical, tip.unset])
      for (const l of wikiLinks(part ?? '')) {
        const ref = lib.resolve(l.target)
        if (ref === undefined) missing.push(`${n}: [[${l.target}]]`)
        else if (!hasAnchor(ref.id, l.anchor)) missing.push(`${n}: [[${l.target}#${l.anchor}]]`)
      }
    if (tip.more !== undefined && lib.get(tip.more.article) === undefined)
      missing.push(`${n}: more ${tip.more.article}`)
    else if (tip.more !== undefined && !hasAnchor(tip.more.article, tip.more.anchor))
      missing.push(`${n}: more ${tip.more.article}#${tip.more.anchor}`)
  }
  return missing
}

/** A number with a unit ("1500 mm/min", "0.010 mm", "25 ms", "320 steps/mm", "12,000 rpm"). */
const WITH_UNIT = /\d\s*(mm\/min|mm\/s²|mm|µs|ms|s\b|rpm|steps\/mm|%|kW|W|°)/

/** The rule breaks of one tip shown under `label`. */
function helpTipProblems(tip: HelpTip, label: string, unitless = false): string[] {
  const out: string[] = []
  const what = wikiPlainText(tip.what).trim()
  if (what.toLowerCase().startsWith(label.toLowerCase())) out.push('what repeats the label')
  for (const part of [tip.what, tip.why, tip.typical, tip.unset])
    if (part !== undefined && /^optional\b/i.test(part.trim())) out.push('bare "Optional"')
  if (!/[.!?]$/.test(what)) out.push('what ends without a full stop')
  if (tipSentence(tip).length > 160) out.push(`what + why ${tipSentence(tip).length} > 160`)
  if (helpTipSpeech(tip).length > 280) out.push(`whole tip ${helpTipSpeech(tip).length} > 280`)
  if (
    tip.typical !== undefined &&
    /\d/.test(tip.typical) &&
    !unitless &&
    !WITH_UNIT.test(tip.typical)
  )
    out.push('typical without a unit')
  for (const n of grblNumbers(tip)) if (!GRBL_SETTINGS.has(n)) out.push(`$${n} is not GRBL 1.1`)
  return out
}

/** A form's tips, the label each is shown under, and its choice/text fields (no unit). */
interface TipForm {
  name: string
  tips: Readonly<Record<string, HelpTip>>
  label: (key: string) => string
  unitless: readonly string[]
}

/** Every tip of `forms` keeps the copy rules, reaches its article and anchor and has More ›. */
function checkForms(forms: readonly TipForm[]): void {
  for (const form of forms) {
    const problems = Object.entries(form.tips).flatMap(([key, tip]) =>
      helpTipProblems(tip, form.label(key), form.unitless.includes(key)).map(
        (p) => `${form.name}.${key}: ${p}`,
      ),
    )
    expect(problems).toEqual([])
    expect(unresolved(form.tips), form.name).toEqual([])
    for (const [key, tip] of Object.entries(form.tips))
      expect(tip.more?.article, `${form.name}.${key} has More ›`).toBeDefined()
  }
}

describe('help tips (DF229)', () => {
  it('every GRBL tip keeps the copy rules', () => {
    const problems = Object.entries(grblHelp).flatMap(([n, tip]) => {
      const setting = GRBL_SETTINGS.get(Number(n))
      const unitless = setting?.unit === 'mask' || setting?.unit === 'boolean'
      return helpTipProblems(tip, setting?.name ?? '', unitless).map((p) => `$${n}: ${p}`)
    })
    expect(problems).toEqual([])
  })

  it('every GRBL 1.1 setting has a tip naming it, with its article', () => {
    for (const n of GRBL_SETTINGS.keys()) {
      const tip = grblHelp[n]
      expect(tip, `$${n}`).toBeDefined()
      expect(grblNumbers(tip!), `$${n}`).toContain(n)
      expect(tip!.more?.article).toBe(`grbl-${n}`)
    }
    expect(
      Object.keys(grblHelp)
        .map(Number)
        .toSorted((a, b) => a - b),
    ).toEqual([...GRBL_SETTINGS.keys()].toSorted((a, b) => a - b))
  })

  it('every setting a machine field maps has a tip (a new mapping without one fails)', () => {
    const mapped = [...GRBL_SETTINGS.keys()].filter(
      (n) => mappedSetting(machineValues(), n) !== undefined,
    )
    expect(mapped.length).toBeGreaterThanOrEqual(19)
    for (const n of mapped) expect(grblNumbers(grblHelp[n]!)).toContain(n)
  })

  it('every term link and More › of a tip reaches an article (HL1b)', () => {
    expect(unresolved(grblHelp)).toEqual([])
  })

  it('HL2: every machine field tip keeps the copy rules and reaches its article', () => {
    const labels = libraryMessages.machine as unknown as Record<string, unknown>
    const problems = Object.entries(machineTips).flatMap(([field, tip]) => {
      const key = field.split('.').at(-1)!
      const label = typeof labels[key] === 'string' ? (labels[key] as string) : key
      return helpTipProblems(tip, label, CHOICE_TIPS.has(field)).map((p) => `${field}: ${p}`)
    })
    expect(problems).toEqual([])
    expect(unresolved(machineTips)).toEqual([])
    for (const [field, tip] of Object.entries(machineTips))
      expect(tip.more?.article, `${field} has More ›`).toBeDefined()
  })

  it('DF1600: the minimum spindle speed says which machine needs it and what empty means', () => {
    const tip = machineTips['spindle.minSpeed']!
    expect(tip.why).toMatch(/trim router/)
    expect(tip.typical).toMatch(/^10,000 rpm \(trim router; some 16,000\)/)
    expect(tip.unset).toBe('no limit, no warning')
  })

  it('HL2: every GRBL-mapped machine field has a tip naming its $N', () => {
    const plain = machineValues()
    // $30/$31 map to the controller range when the machine sets one
    const ranged = {
      ...plain,
      spindle: {
        ...plain.spindle,
        controllerMinSpeed: rpm('1000'),
        controllerMaxSpeed: rpm('24000'),
      },
    } as typeof plain
    const fields: [number, string][] = []
    for (const machine of [plain, ranged])
      for (const n of GRBL_SETTINGS.keys()) {
        const field = mappedSetting(machine, n)?.field
        if (field !== undefined) fields.push([n, field])
      }
    expect(fields.length).toBeGreaterThanOrEqual(21)
    for (const [n, field] of fields)
      expect(grblNumbers(machineTips[field] ?? { what: '' }), `${field} names $${n}`).toContain(n)
  })

  it('HL3: every other Library tip keeps the copy rules and reaches its article', () => {
    const L = libraryMessages
    const tool = L.tool as unknown as Record<string, string>
    const wh = L.workholding as unknown as Record<string, string>
    const bed = L.machine.bed as unknown as Record<string, string>
    const stock = L.stock as unknown as Record<string, string>
    const forms: TipForm[] = [
      {
        name: 'tool',
        tips: L.tool.tips,
        label: (k) => tool[k] ?? k,
        unitless: ['type', 'toolMaterial', 'coating', 'fluteCount'],
      },
      {
        name: 'preset',
        tips: L.tool.presets.tips,
        label: (k) =>
          (L.tool.presets.short as Record<string, string>)[k] ??
          (L.tool.presets.columns as Record<string, string>)[k] ??
          k,
        unitless: ['materialClass', 'recommended'],
      },
      {
        name: 'holder',
        tips: L.machine.holder.tips,
        label: (k) =>
          (L.machine.holder.labels as Record<string, string>)[k] ?? L.machine.holder.choice,
        unitless: [],
      },
      {
        name: 'bed',
        tips: L.machine.bed.tips,
        label: (k) => bed[k] ?? L.machine.bed.title,
        unitless: ['firstX', 'firstY', 'omit', 'thread', 'inserts'],
      },
      {
        name: 'laser',
        tips: laserMessages.tips,
        label: (k) =>
          (laserMessages as unknown as Record<string, string>)[k] ?? laserMessages.title,
        unitless: ['wavelength', 'maxS', 'minS'],
      },
      {
        name: 'laser preset',
        tips: laserMessages.presets.tips,
        label: (k) => (laserMessages.presets.columns as Record<string, string>)[k] ?? k,
        unitless: ['passes', 'finish'],
      },
      {
        name: 'stock',
        tips: L.stock.tips,
        label: (k) => stock[k] ?? k,
        unitless: ['shape', 'materialName', 'materialClass'],
      },
      {
        name: 'workholding',
        tips: L.workholding.tips,
        label: (k) => wh[k] ?? k,
        unitless: ['stud', 'thread', 'soft', 'baseType', 'sacrificial', 'surfaceType'],
      },
      {
        name: 'workholding default',
        tips: Object.fromEntries(
          (['toeClamp', 'block', 'vise'] as const).map((t) => [t, L.workholding.defaultTip(t)]),
        ),
        label: (t) => L.workholding.defaultFor(t as 'toeClamp'),
        unitless: [],
      },
    ]
    checkForms(forms)
  })

  it('HL4: every Run section tip keeps the copy rules and reaches its article', () => {
    const problems = Object.entries(runTips).flatMap(([key, tip]) =>
      helpTipProblems(tip, key, true).map((p) => `${key}: ${p}`),
    )
    expect(problems).toEqual([])
    expect(unresolved(runTips)).toEqual([])
    for (const [key, tip] of Object.entries(runTips))
      expect(tip.more?.article, `${key} has More ›`).toBeDefined()
  })

  it('HL4: every Run topic (the More › of a state or reason (i)) reaches its article and heading', () => {
    const tips = Object.fromEntries(
      Object.entries(RUN_ARTICLES).map(([k, more]) => [k, { what: 'x.', more }]),
    )
    expect(unresolved(tips)).toEqual([])
    // every Run article is reachable from a Run (i)
    const used = new Set<string>(Object.values(RUN_ARTICLES).map((m) => m.article))
    const runArticles = helpLibrary()
      .index()
      .find((s) => s.section === 'Run')!
      .articles.map((a) => a.id)
    expect(runArticles.filter((id) => !used.has(id))).toEqual([])
  })

  it('HL4: Run control tooltips are a name and one short line, no full stop (HLQ3)', () => {
    // the longest real arguments: inch-free mm values with signs, a full slot
    const xy = ['−1250.000', '−1150.000', 'mm']
    const sample: Readonly<Record<string, readonly string[]>> = {
      slotEmpty: ['position'],
      slot: ['position', 'X −1200.000 Y −1100.000 Z −70.000', 'mm'],
      goToWorkZero: xy,
      undoZero: xy,
    }
    const lines = Object.entries(runMessages.controlTips).map(([key, v]) => {
      const text =
        typeof v === 'string' ? v : (v as (...a: string[]) => string)(...(sample[key] ?? ['X']))
      return [key, text] as const
    })
    expect(lines.length).toBeGreaterThan(20)
    expect(lines.filter(([, t]) => /[.!?]$/.test(t)).map(([k]) => k)).toEqual([])
    expect(lines.filter(([, t]) => t.length > 60).map(([k, t]) => `${k}: ${t.length}`)).toEqual([])
  })

  it('HL5: every Plan topic (the More › of a state or reason (i)) reaches its article and heading', async () => {
    // imported here, so the HL5 block keeps its own import lines
    const { PLAN_ARTICLES } = await import('./plan-help')
    const tips = Object.fromEntries(
      Object.entries(PLAN_ARTICLES).map(([k, more]) => [k, { what: 'x.', more }]),
    )
    expect(unresolved(tips)).toEqual([])
    // every Plan article is reachable from a Plan (i)
    const used = new Set<string>(Object.values(PLAN_ARTICLES).map((m) => m.article))
    const planArticles = helpLibrary()
      .index()
      .find((s) => s.section === 'Plan')!
      .articles.map((a) => a.id)
    expect(planArticles.filter((id) => !used.has(id))).toEqual([])
  })

  it('HL5 Plan: feeds, tool, passes, strategy, navigator and groups keep the copy rules', async () => {
    const { planMessages: P } = await import('./plan')
    const I = P.inspector
    const labels: Readonly<Record<string, string>> = {
      ...I.feeds,
      ...I.strategy.labels,
      chipLoad: I.chipLoadLabel,
      tool: I.tool,
      preset: I.preset,
      stickout: I.stickout,
      zFrom: P.toolChanges.zFrom,
      zSpotX: P.toolChanges.zSpotX,
      zSpotY: P.toolChanges.zSpotY,
      roughTool: P.workbench.roughTool,
      status: P.statusLabel,
      machine: P.machine.label,
    }
    const label = (k: string) => labels[k] ?? k
    const forms: TipForm[] = [
      { name: 'feeds', tips: I.tips, label, unitless: ['feedsGroup', 'tool', 'preset', 'zFrom'] },
      {
        name: 'strategy',
        tips: I.strategy.tips,
        label,
        unitless: ['direction', 'pattern', 'axis', 'entry', 'cycle', 'springPass'],
      },
      { name: 'workbench', tips: P.workbench.tips, label, unitless: ['roughTool'] },
      { name: 'navigator', tips: P.navTips, label, unitless: ['status', 'machine'] },
      {
        name: 'groups',
        tips: { planCopy: I.planCopy.tip, passOrder: P.passOrder.tip },
        label,
        unitless: ['planCopy', 'passOrder'],
      },
    ]
    checkForms(forms)
    // the five feed fields' Typical names values per material, with units
    for (const k of ['spindleSpeed', 'feedRate', 'plungeRate', 'stepdown', 'stepover'] as const)
      expect(I.tips[k].typical, k).toMatch(WITH_UNIT)
  })

  it('HL5: Plan control tooltips are a name and one short line, no full stop (HLQ3)', async () => {
    const { planMessages: P } = await import('./plan')
    const lines: [string, string][] = [
      ...Object.entries(P.workbench.controlTips),
      ['takeFromRun', P.placement.takeFromRunHint('−1250.000 mm', '−1150.000 mm')],
      ['clear', P.placement.clearHint],
      ['bedPick', P.bedPick.openHint],
      ['arrange', P.workholding.arrangeHint],
      ['copyFrom', P.workholding.copyFromHint],
      ['clearanceAuto', P.workholding.clearanceAutoHint],
      ['zeroResetDone', P.setup.zeroResetDone],
      ['pointAddNone', P.setup.pointAddNone],
      ['instance', P.operations.instanceTip('Bolt hole 2 · drill × 6')],
    ]
    expect(lines.filter(([, t]) => /[.!?]$/.test(t)).map(([k]) => k)).toEqual([])
    expect(lines.filter(([, t]) => t.length > 60).map(([k, t]) => `${k}: ${t.length}`)).toEqual([])
  })

  it('HL6: every Design topic (the More › of a state or reason (i)) reaches its article', () => {
    const tips = Object.fromEntries(
      Object.entries(DESIGN_ARTICLES).map(([k, more]) => [k, { what: 'x.', more }]),
    )
    expect(unresolved(tips)).toEqual([])
    // every Design article is reachable from a Design (i)
    const used = new Set<string>(Object.values(DESIGN_ARTICLES).map((m) => m.article))
    const designArticles = helpLibrary()
      .index()
      .find((s) => s.section === 'Design')!
      .articles.map((a) => a.id)
    expect(designArticles.filter((id) => !used.has(id))).toEqual([])
  })

  it('HL6 operations: stock, part, operation inspectors, tools and faces', () => {
    const D = designMessages
    const labelOf = (o: object, specials: Readonly<Record<string, string>> = {}) => {
      const r = o as Record<string, unknown>
      return (k: string) => specials[k] ?? (typeof r[k] === 'string' ? (r[k] as string) : k)
    }
    const forms: TipForm[] = [
      {
        name: 'operation',
        tips: D.inspector.tips,
        label: labelOf(D.inspector, {
          facingDepth: D.inspector.depth,
          markFill: D.inspector.mark.fill,
          drillDepth: D.inspector.depth,
          profileThrough: D.inspector.through,
          position: 'Position',
          centre: 'Centre',
          holeDiameter: D.inspector.diameter,
          mirror: D.inspector.picker.mirror,
          scale: D.inspector.picker.scale,
          rotation: D.inspector.picker.rotation,
          tabPosition: 'Tab',
        }),
        unitless: ['tabsCount', 'bottom', 'region', 'side'],
      },
      {
        name: 'chamfer',
        tips: chamferMessages.tips,
        label: labelOf(chamferMessages),
        unitless: [],
      },
      {
        name: 'corner reliefs',
        tips: cornerReliefMessages.tips,
        label: labelOf(cornerReliefMessages, { pattern: cornerReliefMessages.relief }),
        unitless: [],
      },
      {
        name: 'line',
        tips: lineMessages.tips,
        label: labelOf(lineMessages, {
          point: 'Start',
          arcThrough: 'Through',
          path: 'Path',
          pathPosition: 'Position',
          through: lineMessages.modes.through,
        }),
        unitless: [],
      },
      {
        name: 'stock',
        tips: D.stock.tips,
        label: labelOf(D.stock),
        unitless: ['materialName', 'materialClass'],
      },
      { name: 'tool', tips: D.tool.tips, label: () => D.tool.label, unitless: [] },
    ]
    checkForms(forms)
    // control tooltips: a name and one short line, no full stop (HLQ3)
    const lines = Object.values(D.stock.controlTips)
    expect(lines.filter((l) => /[.!?]$/.test(l) || l.length > 60)).toEqual([])
  })

  // (spacer: each HL6 area keeps its own block)

  it('HL6 features: bolt holes, patterns, engraved patterns, layer joints, clones', async () => {
    // imported here so each HL6 area's block stays its own
    const { designMessages } = await import('./design')
    const { engravingMessages: E } = await import('./engraving')
    const { textMessages: X } = await import('./text')
    const F = designMessages.features
    const labelOf =
      (labels: object) =>
      (key: string): string => {
        const v = (labels as Record<string, unknown>)[key]
        return typeof v === 'string' ? v : key
      }
    const forms: TipForm[] = [
      { name: 'joint', tips: F.joint.tips, label: labelOf(F.joint), unitless: ['side'] },
      {
        name: 'pattern',
        tips: F.pattern.tips,
        label: labelOf(F.pattern),
        unitless: ['sides', 'count', 'cell', 'lattice', 'spacing', 'fit'],
      },
      {
        name: 'heatsink',
        tips: F.heatsink.tips,
        label: (k) =>
          ({
            fin: F.pattern.fin,
            hubFin: F.pattern.hubFin,
            slot: F.pattern.slot,
            height: F.pattern.finHeight,
            wall: F.pattern.wall,
            pin: F.pattern.pinSize,
            channel: F.pattern.channel,
            hub: F.pattern.hub,
            outer: F.pattern.outer,
            count: F.pattern.radialCount,
            tool: F.pattern.slotTool,
          })[k] ?? k,
        unitless: [],
      },
      {
        name: 'hole',
        tips: F.hole.tips,
        label: (k) =>
          k === 'center'
            ? 'Centre'
            : k === 'defaults'
              ? F.hole.groups.defaults
              : labelOf(F.hole)(k === 'size' ? 'size' : k),
        unitless: ['size', 'type', 'purpose', 'bottom', 'csMethod'],
      },
      {
        name: 'clones',
        tips: F.clones.tips,
        label: (k) =>
          (({ ...F.clones.fields, rowCount: F.clones.fields.rows }) as Record<string, unknown>)[
            k
          ] === undefined
            ? labelOf(F.clones.mirror)(k)
            : labelOf({ ...F.clones.fields, rowCount: F.clones.fields.rows })(k),
        unitless: ['cols', 'rowCount', 'count', 'by'],
      },
      { name: 'engraving', tips: E.tips, label: labelOf(E), unitless: [] },
      { name: 'text', tips: X.tips, label: labelOf(X), unitless: ['lineSpacing'] },
    ]
    checkForms(forms)
    expect(forms.reduce((n, f) => n + Object.keys(f.tips).length, 0)).toBeGreaterThan(120)
  })

  // (spacer: each HL6 area keeps its own block)

  it('HL6 split and navigator: split parts, the operation list, import', async () => {
    // imported here, so each HL6 area's block stays its own (no shared import lines)
    const { designMessages: D } = await import('./design')
    const { importMessages: I } = await import('./import')
    const report = (await import('./shape')).shapeMessages.importReport as unknown as Record<
      string,
      unknown
    >
    const split = D.split as unknown as Record<string, unknown>
    const text = (v: unknown, k: string): string => {
      if (typeof v === 'string') return v
      if (typeof v !== 'function') return k
      try {
        return String(v('x'))
      } catch {
        return String(v(1, 'x'))
      }
    }
    const forms: TipForm[] = [
      {
        name: 'split',
        tips: D.split.tips,
        label: (k) => (k === 'group' ? D.split.title : text(split[k], k)),
        unitless: ['group', 'lineAlong', 'lineJoint', 'levelJoint', 'useStocks', 'lineAt'],
      },
      {
        name: 'import',
        tips: I.tips,
        label: (k) =>
          text(report[k] ?? (I.model as unknown as Record<string, unknown>)[k] ?? undefined, k),
        unitless: ['unit'],
      },
    ]
    checkForms(forms)
    // HLQ3: control tooltip lines are short, without a full stop
    const lines = Object.entries({ ...D.split.controlTips, ...D.navigator.controlTips })
    expect(lines.filter(([, t]) => /[.!?]$/.test(t)).map(([k]) => k)).toEqual([])
    expect(lines.filter(([, t]) => t.length > 60).map(([k, t]) => `${k}: ${t.length}`)).toEqual([])
  })

  // (spacer: each HL6 area keeps its own block)

  it('HL6 shapes and reference: shapes, the Shape Editor, reference model and tools', () => {
    const S = shapeMessages
    const R = referenceMessages
    const of =
      (labels: object) =>
      (k: string): string => {
        const v = (labels as Record<string, unknown>)[k]
        return typeof v === 'string' ? v : k
      }
    const forms: TipForm[] = [
      {
        name: 'shape item',
        tips: S.inspector.tips,
        label: of(S.inspector),
        unitless: ['sides', 'across', 'closed', 'direction', 'repeatCount'],
      },
      {
        name: 'segment',
        tips: S.segments.tips,
        label: of(S.segments),
        unitless: ['type', 'direction', 'large'],
      },
      { name: 'shape picker', tips: S.picker.tips, label: () => 'Shape', unitless: [] },
      {
        name: 'reference',
        tips: R.tips,
        label: (k) => of(R.inspector)(of(R.fit)(of(R.panel)(k))),
        unitless: ['scale', 'sourceUnit', 'height', 'choose'],
      },
      { name: 'reference tools', tips: R.tools.tips, label: of(R.tools), unitless: ['loops'] },
      { name: 'compare', tips: R.compare.tips, label: of(R.compare), unitless: [] },
    ]
    checkForms(forms)
    // control tooltip lines: one short line under the name, no full stop
    const lines = Object.entries(S.controlTips)
    expect(lines.filter(([, t]) => /[.!?]$/.test(t)).map(([k]) => k)).toEqual([])
    expect(lines.filter(([, t]) => t.length > 60).map(([k]) => k)).toEqual([])
  })

  it('the rules catch a bad tip', () => {
    expect(
      helpTipProblems(
        { what: 'Optional: pull-off distance', typical: '1–3', grbl: 99 },
        'Pull-off',
      ),
    ).toEqual([
      'bare "Optional"',
      'what ends without a full stop',
      'typical without a unit',
      '$99 is not GRBL 1.1',
    ])
    expect(helpTipProblems({ what: 'Pull-off backs off.' }, 'Pull-off')).toEqual([
      'what repeats the label',
    ])
  })
})
