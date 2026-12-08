// The CNC views of the active (i) (src/renderer/src/explain/, hardening DF228 RL5): view labels
// (the views menu and the open view's header), the words drawn in them (short labels) and their
// text alternatives (sentences with the numbers each drawing shows, read by screen readers only).
// Doc: docs/conventions/info-tips.md#adoption
const n = (v: number, digits = 3): string => String(Number(v.toFixed(digits)))

export type Corner = 'backLeft' | 'backRight' | 'frontLeft' | 'frontRight'

const CORNER: Record<Corner, string> = {
  backLeft: 'back left',
  backRight: 'back right',
  frontLeft: 'front left',
  frontRight: 'front right',
}

export const explainMessages = {
  /** View labels: the menu entries and the open view's header. */
  views: {
    homingCycle: 'Homing cycle',
    homingCorner: 'Homing corner',
    plate: 'Plate and Z0',
    probeCycle: 'Probe cycle',
    setterHeight: 'Setter height',
    setterSpot: 'Setter spot',
    overrideChart: 'Programmed vs actual',
    workZeroPath: 'Path to work zero',
    /** RL10 (Plan): the Tiling (i)'s sketch. */
    tiles: 'Tiles over the stock',
    /** AC6 (Plan): the Optimal load (i)'s views. */
    optimalLoad: 'Optimal load',
    chipThinning: 'Chip thinning',
    /** v0.7 PW16 (Plan): the pass fields' sketches and the pass (i)'s views. */
    scallop: 'Stepover and scallop',
    ramp: 'Ramp',
    helix: 'Helix',
    pecks: 'Peck schedule',
    leads: 'Leads',
    passMotion: 'Pass motion',
    passLevels: 'Pass levels',
    passArticle: 'Article',
  },
  /** v0.7 PW16: the pass (i)'s views (explain/PassViews.tsx). */
  pass: {
    levelsShort: (k: number, depth: string) => `${k} × · ${depth}`,
    motionAlt: (p: { levels: number; length: string; unit: string; targets: number }): string =>
      `Top view of the pass: the tool follows its moves in machining order, ${p.length} ${p.unit} of cut` +
      (p.levels > 1 ? ` over ${p.levels} levels` : '') +
      (p.targets > 1
        ? `; the pass also cuts ${p.targets - 1} other ${p.targets - 1 === 1 ? 'operation' : 'operations'}, drawn faint.`
        : '.'),
    levelsAlt: (p: {
      levels: number
      steps: readonly string[]
      depth: string
      d: string
      unit: string
    }): string =>
      `Section of the pass: ${p.levels} ${p.levels === 1 ? 'level' : 'levels'} down to ${p.depth} ${p.unit}` +
      (p.levels > 1 ? `, steps of ${p.steps.join(', ')} ${p.unit}` : '') +
      `, with the Ø${p.d} ${p.unit} tool at the lowest.`,
  },
  /** v0.7 PW16: the param sketches (explain/ParamSketches.tsx). */
  param: {
    material: 'Material',
    floor: 'Floor',
    wall: 'Wall',
    stockTop: 'Z0',
    s: (v: string) => `s ${v}`,
    h: (v: string) => `h ${v}`,
    overlap: (v: string) => `Overlap ${v}`,
    angle: (deg: number) => `${n(deg, 1)}°`,
    run: (v: string) => v,
    drop: (v: string) => v,
    perTurn: (v: string) => `${v} / turn`,
    turns: (k: number) => `${k} ${k === 1 ? 'turn' : 'turns'}`,
    d: (v: string) => `Ø${v}`,
    r: (v: string) => `R${v}`,
    leadIn: 'Lead-in',
    leadOut: 'Lead-out',
    noLeads: 'No leads',
    scallopAlt: (p: {
      tool: string
      d: string
      s: string
      share: number
      h: string | undefined
      overlap: string
      unit: string
    }): string =>
      `Section across four cuts of the Ø${p.d} ${p.unit} ${p.tool}, ${p.s} ${p.unit} apart (${p.share} % of the diameter): neighbouring cuts overlap ${p.overlap} ${p.unit}` +
      (p.h === undefined
        ? ', the floor between them is flat.'
        : ` and leave a ridge (scallop) ${p.h} ${p.unit} high between them.`),
    rampAlt: (p: { angle: number; drop: string; run: string; unit: string }): string =>
      `Side view of a ramp at ${n(p.angle, 1)}°: to descend one ${p.drop} ${p.unit} step the tool travels ${p.run} ${p.unit} sideways while it cuts down.`,
    helixAlt: (p: {
      angle: number
      d: string
      perTurn: string
      turns: number
      drop: string
      unit: string
    }): string =>
      `Side view of a helix of Ø${p.d} ${p.unit} (the tool centre's circle) at ${n(p.angle, 1)}°: it descends ${p.perTurn} ${p.unit} per turn and takes ${p.turns} ${p.turns === 1 ? 'turn' : 'turns'} for a ${p.drop} ${p.unit} step.`,
    pecksAlt: (p: { pecks: readonly string[]; depth: string; unit: string }): string =>
      `Section of the hole: ${p.pecks.length} ${p.pecks.length === 1 ? 'peck' : 'pecks'} of ${p.pecks.join(', ')} ${p.unit} to ${p.depth} ${p.unit}, the drill retracting to clear chips after each.`,
    leadsAlt: (p: { kind: 'arc' | 'line' | 'none'; r: string; d: string; unit: string }): string =>
      p.kind === 'arc'
        ? `Top view of the finishing pass along the wall: the Ø${p.d} ${p.unit} tool arrives and leaves on quarter arcs of R${p.r} ${p.unit}, tangent to the wall, so it leaves no mark where it starts.`
        : p.kind === 'line'
          ? `Top view of the finishing pass along the wall: the Ø${p.d} ${p.unit} tool arrives and leaves on straight lines ${p.r} ${p.unit} long, square to the wall.`
          : `Top view of the finishing pass along the wall: the Ø${p.d} ${p.unit} tool goes down on the pass and lifts off it, without leads.`,
  },
  homing: {
    /** Drawn labels. */
    top: 'Top view',
    z: 'Z',
    switchLabel: 'Switch',
    zFirst: 'Z up first',
    corner: (c: Corner) => `Home ${CORNER[c]}`,
    pullOff: (mm: string, unit: string) => `Pull-off ${mm} ${unit}`,
    /** Text alternative. */
    alt: (p: {
      corner: Corner
      pullOff: string
      unit: string
      seek: string | undefined
      feed: string | undefined
      feedUnit: string
    }): string =>
      `Homing cycle: Z rises to its switch first, then X and Y move together to the ${CORNER[p.corner]} corner, touch their switches and pull off ${p.pullOff} ${p.unit}.` +
      (p.seek === undefined || p.feed === undefined
        ? ''
        : ` Seek ${p.seek} ${p.feedUnit}, then locate ${p.feed} ${p.feedUnit}.`),
    rates: (seek: string, feed: string, unit: string) => `Seek ${seek} · locate ${feed} ${unit}`,
  },
  probe: {
    plate: (t: string, unit: string) => `Plate ${t} ${unit}`,
    retract: (r: string, unit: string) => `Retract ${r} ${unit}`,
    z0: 'Z0',
    stock: 'Stock',
    bit: 'Bit',
    sketchAlt: (t: string, r: string, unit: string): string =>
      `The ${t} ${unit} plate lies on the stock top. The bit touches the plate, so Z0 is set ${t} ${unit} below that point, on the stock top; then the bit lifts ${r} ${unit}.`,
    seek: (f: string, unit: string) => `Seek ${f} ${unit}`,
    backOff: (d: string, unit: string) => `Back off ${d} ${unit}`,
    slow: (f: string, unit: string) => `Probe ${f} ${unit}`,
    cycleAlt: (p: {
      seek: string
      backOff: string
      slow: string
      retract: string
      unit: string
      feedUnit: string
    }): string =>
      `Probe cycle: the bit moves down at ${p.seek} ${p.feedUnit} until it touches the plate, backs off ${p.backOff} ${p.unit}, touches again slowly at ${p.slow} ${p.feedUnit} for the measurement, then lifts ${p.retract} ${p.unit}.`,
  },
  setter: {
    setter: 'Setter',
    bed: 'Bed',
    below: (d: string, unit: string) => `${d} ${unit} below Z0`,
    above: (d: string, unit: string) => `${d} ${unit} above Z0`,
    notMeasured: 'Not measured',
    alt: (p: { height: string | undefined; above: boolean; unit: string }): string =>
      p.height === undefined
        ? 'The tool setter on the bed, its height against the stock top not measured yet: measure it once with a bit zeroed on the stock.'
        : `The tool setter's top is ${p.height} ${p.unit} ${p.above ? 'above' : 'below'} Z0 on the stock top. A new bit touched on it gets Z0 back from this height.`,
  },
  /** RL10 (Plan): the Tiling sketch's drawn labels and its text alternative. */
  tiles: {
    stock: (axis: string) => `Stock along ${axis}`,
    tile: (k: number) => `Tile ${k}`,
    push: (d: string, unit: string) => `Push ${d} ${unit}`,
    overlap: (d: string, unit: string) => `Overlap ${d} ${unit}`,
    alt: (p: {
      length: string
      axis: string
      count: number
      window: string
      push: string
      overlap: string
      unit: string
    }): string =>
      p.count < 2
        ? `The stock is ${p.length} ${p.unit} along ${p.axis}; one window of ${p.window} ${p.unit} reaches it.`
        : `The stock is ${p.length} ${p.unit} along ${p.axis}, cut in ${p.count} tiles of ${p.window} ${p.unit}: the stock is pushed ${p.push} ${p.unit} between tiles, and neighbouring tiles share ${p.overlap} ${p.unit}.`,
  },
  /** AC6: an adaptive pass's optimal load sketch and chip thinning chart. */
  adaptive: {
    material: 'Material',
    feed: 'Feed',
    ae: (v: string) => `aₑ ${v}`,
    d: (v: string) => `Ø${v}`,
    phi: (deg: number) => `φ ${deg}°`,
    loadAlt: (p: { ae: string; share: number; phi: number; d: string; unit: string }): string =>
      `The Ø${p.d} ${p.unit} tool, seen from the top, moves along the wall the pass before it left ${p.ae} ${p.unit} (${p.share} % of the diameter) inside its edge: it cuts only that crescent, so the edge is in the material over ${p.phi}° of its turn.`,
    angleAxis: 'Angle from the wall',
    chipAxis: 'Chip',
    chipLoad: (v: string, unit: string) => `Chip load ${v} ${unit}`,
    slotLine: (v: string, unit: string) => `Slot at ${v} ${unit} per tooth: thickest at 90°`,
    adaptiveLine: (v: string, unit: string, k: number) =>
      `This pass at ${v} ${unit} per tooth (× ${n(k, 2)}): thickest at φ, the slot's chip`,
    phiMarker: 'φ',
    slotKey: 'Slot',
    adaptiveKey: (k: number) => `Adaptive × ${n(k, 2)}`,
    chipAlt: (k: number): string =>
      `Chip thickness along the engaged angle. A light cut makes a thin chip at the programmed chip load, so the feed is raised ${n(k, 2)} × until its thickest chip equals the slot's`,
  },
  overrides: {
    feedAxis: 'Override',
    actual: 'Actual',
    now: 'Now',
    max: 'Max',
    min: 'Min',
    allowed: 'Allowed',
    overMax: 'Over machine max',
    feedLine: 'Actual feed',
    spindleLine: 'Actual speed',
    programmed: (v: string, unit: string) => `Programmed ${v} ${unit}`,
    alt: (p: {
      which: 'feed' | 'spindle'
      programmed: string | undefined
      unit: string
      min: number
      max: number
      now: number | undefined
      machineMax: string | undefined
    }): string =>
      [
        p.which === 'feed' ? 'Feed override' : 'Spindle override',
        `, ${p.min}–${p.max} %`,
        p.programmed === undefined
          ? '; no program running, so only the controller limits it'
          : `; programmed ${p.programmed} ${p.unit}, at 100 % that is what the machine does`,
        p.machineMax === undefined ? '' : `; the machine's maximum is ${p.machineMax} ${p.unit}`,
        p.now === undefined ? '' : `; now ${p.now} %`,
      ].join(''),
  },
  units: {
    mm: 'mm',
    inch: 'in',
    feed: { mm: 'mm/min', inch: 'in/min' },
    rpm: 'rpm',
  },
  /** A length or feed in the display unit, at most 3 (mm 2) decimals, no trailing zeros. */
  num: n,
} as const
