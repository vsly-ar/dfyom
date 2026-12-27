// Test-only: the rows of the concept table: every operation and feature kind of Design as a small
// asymmetric example in a cell of 44 × 32 mm, 12 mm thick, placed anywhere by its corner.
// Doc: docs/architecture/concept-table.md#rows

/** The cell every example lies in (mm). */
export const CELL = { length: 44, width: 32, thickness: 12 } as const

export type Command = readonly [name: string, args: object]

/** Where an example goes: its cell's corner on the face `on` (absent: the top). */
export interface Place {
  readonly x: number
  readonly y: number
  readonly on?: string | undefined
}

export interface Feature {
  /** The kind in the registry it stands for (operation or feature). */
  readonly kind: string
  /** The design commands without `partId`. */
  readonly add: (at: Place) => readonly Command[]
  /** What Clones and their mirror take as the source. */
  readonly source: { readonly operationIds?: string[]; readonly featureIds?: string[] }
  /** Heights read by hand from the design: [x, y, z] in the cell; −12 is through. */
  readonly probes: readonly (readonly [number, number, number])[]
  /** It cuts the whole face it is on: beyond the cell too. */
  readonly whole?: true
  /** What the solid does not show: the area a finish covers, `depth` under the face. */
  readonly skin?: { readonly depth: number; readonly in: (x: number, y: number) => boolean }
  /** Distance (mm) from the lines the laser draws. */
  readonly drawn?: (x: number, y: number) => number
  /** It cuts out a part: the stock beyond its slot is waste, which stays. */
  readonly outline?: true
  /** The height of its tabs' tops. */
  readonly tabTop?: number
}

const s = (v: number) => String(Math.round(v * 1e6) / 1e6)
const at = (p: Place, x: number, y: number) => [s(p.x + x), s(p.y + y)]
const on = (p: Place) => (p.on === undefined ? {} : { on: p.on })
const rect = (p: Place, x: number, y: number, length: number, width: number, r = 4, turn = 0) => ({
  kind: 'rectangle',
  center: at(p, x, y),
  length: s(length),
  width: s(width),
  cornerRadius: s(r),
  ...(turn === 0 ? {} : { rotation: `${turn}°` }),
})
const circle = (p: Place, x: number, y: number, d: number) => ({
  kind: 'circle',
  center: at(p, x, y),
  diameter: s(d),
})
/** Distance from the outline of a box turned about its middle. */
export const fromOutline =
  (cx: number, cy: number, length: number, width: number, turn = 0) =>
  (x: number, y: number): number => {
    const a = (turn * Math.PI) / 180
    const [dx, dy] = [x - cx, y - cy]
    const u = Math.abs(dx * Math.cos(a) + dy * Math.sin(a)) - length / 2
    const v = Math.abs(dy * Math.cos(a) - dx * Math.sin(a)) - width / 2
    return u <= 0 && v <= 0 ? Math.min(-u, -v) : Math.hypot(Math.max(0, u), Math.max(0, v))
  }

/** A turned pocket: neither a mirror nor a half turn leaves it as it is. */
const pocket = (p: Place): Command => [
  'design.pocket.add',
  { ...on(p), shape: rect(p, 20, 14, 24, 12, 4, 20), depth: '4' },
]
/** The boundary the pattern and the engraving fill: a sharp box about the cell's middle. */
const boundary: Command = [
  'design.shape.add',
  {
    name: 'Area',
    items: [
      {
        kind: 'rectangle',
        op: 'add',
        center: ['0', '0'],
        length: '34',
        width: '20',
        cornerRadius: '0',
      },
    ],
  },
]
const inArea = (p: Place) => ({ boundary: { shapeId: 'shape1', center: at(p, 20, 14) } })

export const FEATURES: Readonly<Record<string, Feature>> = {
  facing: {
    kind: 'facing',
    add: (p) => [['design.facing.add', { ...on(p), depth: '1' }]],
    source: { operationIds: ['facing1'] },
    probes: [
      [1, 1, -1],
      [43, 31, -1],
    ],
    whole: true,
  },
  'facing of an area': {
    kind: 'facing',
    add: (p) => [
      [
        'design.facing.add',
        { ...on(p), depth: '1', region: { shape: rect(p, 18, 12, 24, 14, 4) } },
      ],
    ],
    source: { operationIds: ['facing1'] },
    probes: [
      [18, 12, -1],
      [40, 28, 0],
    ],
  },
  pocket: {
    kind: 'pocket',
    add: (p) => [pocket(p)],
    source: { operationIds: ['pocket1'] },
    probes: [
      [20, 14, -4],
      [30, 17.6, -4],
      [30, 10, 0],
    ],
  },
  drilling: {
    kind: 'drilling',
    add: (p) => [
      [
        'design.drilling.add',
        { ...on(p), center: at(p, 12, 10), diameter: '6', bottom: 'through' },
      ],
      [
        'design.drilling.add',
        {
          ...on(p),
          center: at(p, 28, 20),
          diameter: '6',
          bottom: 'drillPoint',
          pointAngle: '118',
          depth: '5',
        },
      ],
    ],
    source: { operationIds: ['drill1', 'drill2'] },
    probes: [
      [12, 10, -12],
      [28, 20, -6.8],
      [12, 20, 0],
    ],
  },
  'outside profile': {
    kind: 'profile',
    add: (p) => [
      [
        'design.profile.add',
        {
          ...on(p),
          shape: rect(p, 21, 15, 28, 16, 4),
          side: 'outside',
          slotWidth: '6',
          tabs: { count: '2', width: '5', thickness: '3' },
        },
      ],
    ],
    source: { operationIds: ['profile1'] },
    outline: true,
    tabTop: -9,
    probes: [
      [21, 15, 0],
      [10, 4, -12],
    ],
  },
  'outside profile without tabs': {
    kind: 'profile',
    add: (p) => [
      [
        'design.profile.add',
        {
          ...on(p),
          shape: rect(p, 21, 15, 28, 16, 4),
          side: 'outside',
          slotWidth: '6',
          tabs: { count: '0', width: '5', thickness: '3' },
        },
      ],
    ],
    source: { operationIds: ['profile1'] },
    outline: true,
    probes: [
      [21, 15, 0],
      [10, 4, -12],
    ],
  },
  'inside profile': {
    kind: 'profile',
    add: (p) => [
      [
        'design.profile.add',
        {
          ...on(p),
          shape: rect(p, 20, 14, 26, 18, 4, 10),
          side: 'inside',
          slotWidth: '6',
          depth: '3',
        },
      ],
    ],
    source: { operationIds: ['profile1'] },
    probes: [
      [20, 14, 0],
      [20, 7.5, -3],
    ],
  },
  chamfer: {
    kind: 'chamfer',
    add: (p) => [pocket(p), ['design.chamfer.add', { edgeOf: 'pocket1', width: '1', angle: '90' }]],
    source: { operationIds: ['pocket1', 'chamfer1'] },
    probes: [
      [20, 14, -4],
      [40, 28, 0],
    ],
  },
  line: {
    kind: 'line',
    add: (p) => [
      [
        'design.line.add',
        { ...on(p), paths: [{ segment: { start: at(p, 8, 8), end: at(p, 34, 20) } }], depth: '1' },
      ],
    ],
    source: { operationIds: ['line1'] },
    probes: [
      [21, 14, -1],
      [21, 20, 0],
    ],
  },
  'line cut with an end mill': {
    kind: 'line',
    add: (p) => [
      [
        'design.line.add',
        {
          ...on(p),
          paths: [{ segment: { start: at(p, 8, 8), end: at(p, 34, 20) } }],
          depth: '2',
          cut: true,
        },
      ],
      [
        'design.operation.tool.set',
        { operationId: 'line1', tool: { kind: 'generalized', type: 'flatEndMill', diameter: '4' } },
      ],
    ],
    source: { operationIds: ['line1'] },
    probes: [
      [21, 14, -2],
      [21, 20, 0],
    ],
  },
  mark: {
    kind: 'mark',
    add: (p) => [['design.mark.add', { ...on(p), shape: rect(p, 20, 14, 16, 8, 0, 20) }]],
    source: { operationIds: ['mark1'] },
    drawn: fromOutline(20, 14, 16, 8, 20),
    probes: [[20, 14, 0]],
  },
  'surface finish': {
    kind: 'surfaceFinish',
    add: (p) => [['design.surfaceFinish.add', { ...on(p), shape: rect(p, 20, 14, 24, 12, 0) }]],
    source: { operationIds: ['finish1'] },
    skin: { depth: 0.05, in: (x, y) => Math.abs(x - 20) < 12 && Math.abs(y - 14) < 6 },
    probes: [[20, 14, 0]],
  },
  hole: {
    kind: 'hole',
    add: (p) => [
      ['design.hole.add', { ...on(p), center: at(p, 16, 12), fastener: 'M5', type: 'counterbore' }],
    ],
    source: { featureIds: ['hole1'] },
    probes: [
      [16, 12, -12],
      [30, 12, 0],
    ],
  },
  clones: {
    kind: 'clones',
    add: (p) => [
      ['design.pocket.add', { ...on(p), shape: circle(p, 9, 8, 9), depth: '3' }],
      [
        'design.clones.add',
        {
          source: { operationIds: ['pocket1'] },
          rows: [{ kind: 'offset', count: 2, du: '12', dv: '4' }],
        },
      ],
    ],
    source: { featureIds: ['clones1'] },
    probes: [
      [9, 8, -3],
      [33, 16, -3],
      [9, 16, 0],
    ],
  },
  pattern: {
    kind: 'pattern',
    add: (p) => [
      boundary,
      [
        'design.pattern.add',
        {
          ...on(p),
          ...inArea(p),
          cell: { kind: 'circle', diameter: '7' },
          lattice: 'staggered',
          spacing: { gap: '2' },
          origin: at(p, 9, 9),
          margin: '0',
          depth: '2',
          chamfer: null,
        },
      ],
    ],
    source: { featureIds: ['pattern1'] },
    probes: [
      [9, 9, -2],
      [18, 9, -2],
      [40, 28, 0],
    ],
  },
  engraving: {
    kind: 'engraving',
    add: (p) => [
      boundary,
      ['design.engraving.add', { ...on(p), ...inArea(p), margin: '1', depth: '0.6' }],
    ],
    source: { featureIds: ['engraving1'] },
    probes: [[42, 30, 0]],
  },
  joint: {
    kind: 'joint',
    add: (p) => [
      [
        'design.shape.add',
        {
          name: 'Outline',
          items: [{ kind: 'obround', op: 'add', center: ['0', '0'], length: '26', width: '14' }],
        },
      ],
      [
        'design.profile.add',
        {
          ...on(p),
          side: 'outside',
          shape: { kind: 'named', shapeId: 'shape1', center: at(p, 21, 15) },
          slotWidth: '6',
          tabs: { count: '2', width: '5', thickness: '3' },
        },
      ],
      ['design.joint.set', { outline: 'profile1' }],
    ],
    source: { operationIds: ['profile1'], featureIds: ['joint1'] },
    outline: true,
    tabTop: -9,
    probes: [],
  },
  'edge break': {
    kind: 'edgeBreak',
    add: (p) => [
      pocket(p),
      ['design.edgeBreak.add', { width: '1', targets: [{ edgeOf: 'pocket1' }] }],
    ],
    source: { operationIds: ['pocket1'], featureIds: ['edgeBreak1'] },
    probes: [
      [20, 14, -4],
      [40, 28, 0],
    ],
  },
  text: {
    kind: 'text',
    add: (p) => [
      [
        'design.text.set',
        { ...on(p), text: 'R4', height: '14', center: at(p, 20, 14), depth: '0.6' },
      ],
    ],
    source: { featureIds: ['text1'] },
    probes: [[42, 30, 0]],
  },
}
