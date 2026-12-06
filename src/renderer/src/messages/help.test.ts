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
import { grblHelp } from './grbl'
import { libraryMessages } from './library'
import { RUN_ARTICLES, runMessages, runTips } from './run'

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
const WITH_UNIT = /\d\s*(mm\/min|mm\/s²|mm|µs|ms|rpm|steps\/mm|%|kW|W|°)/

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
    /** Each form's tips, the label each is shown under, and its choice/text fields (no unit). */
    const forms: {
      name: string
      tips: Readonly<Record<string, HelpTip>>
      label: (key: string) => string
      unitless: readonly string[]
    }[] = [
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
