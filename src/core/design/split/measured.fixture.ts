// Test-only: a part with one of everything that a split line crosses (rotated and mirrored
// shapes, Clones, a pattern, an engraving, cuts from the bottom), and its splits. Made on a
// block of its own size and as a smaller part in a larger block.
// Doc: docs/modes/split-parts.md#cases
import { PANEL_LINE, PANEL_STOCK, panelCommands } from './split.fixture'

/** The panel's block with 90 × 90 more: the 610 × 410 part lies in it. */
export const LARGE_STOCK = {
  ...PANEL_STOCK,
  name: 'Plywood 700 × 500 × 18',
  length: '700',
  width: '500',
}

/** The part's frame; without `at` it is centred: its corner at (45, 45). */
export const PANEL_FRAME = { size: ['610', '410'] }

/** An L, asymmetric in X and Y. */
const L_SHAPE = {
  kind: 'path',
  start: ['0', '0'],
  closed: true,
  segments: [
    { kind: 'line', to: ['50', '0'] },
    { kind: 'line', to: ['50', '14'] },
    { kind: 'line', to: ['20', '14'] },
    { kind: 'line', to: ['20', '30'] },
    { kind: 'line', to: ['0', '30'] },
  ],
}

/** The curve of a shape line, from the part's front edge to its back edge. */
const CURVE = {
  kind: 'path',
  start: ['330', '0'],
  closed: false,
  segments: [
    { kind: 'line', to: ['330', '150'] },
    { kind: 'arc', to: ['350', '170'], radius: '20', cw: true },
    { kind: 'arc', to: ['370', '190'], radius: '20', cw: false },
    { kind: 'line', to: ['370', '410'] },
  ],
}

export function measuredCommands(partId: string): [string, object][] {
  const all = panelCommands(partId)
  const outline = all.pop()!
  return [
    ...all, // drill1, drill2, pocket1
    ['design.shape.add', { partId, name: 'L', items: [L_SHAPE] }], // shape1
    [
      'design.pocket.add', // pocket2
      {
        partId,
        shape: { kind: 'named', shapeId: 'shape1', center: ['230', '320'], rotation: '30°' },
        depth: '4',
      },
    ],
    [
      'design.clones.add', // mirrored over the line, to X 380
      {
        partId,
        source: { operationIds: ['pocket2'] },
        rows: [{ kind: 'mirror', flip: 'u', at: '305' }],
      },
    ],
    [
      'design.pocket.add', // crosses the line, turned
      {
        partId,
        shape: {
          kind: 'rectangle',
          center: ['300', '250'],
          length: '70',
          width: '24',
          cornerRadius: '4',
          rotation: '20°',
        },
        depth: '5',
      },
    ],
    [
      'design.pocket.add', // from the bottom
      {
        partId,
        on: 'stock.bottom',
        shape: {
          kind: 'rectangle',
          center: ['450', '90'],
          length: '60',
          width: '30',
          cornerRadius: '4',
        },
        depth: '6',
      },
    ],
    [
      'design.drilling.add',
      {
        partId,
        on: 'stock.bottom',
        center: ['100', '320'],
        diameter: '6',
        bottom: 'flat',
        depth: '7',
      },
    ],
    [
      'design.shape.add', // shape2
      {
        partId,
        name: 'Zigzag',
        items: [
          {
            kind: 'path',
            closed: false,
            start: ['-60', '-8'],
            segments: [
              { kind: 'line', to: ['0', '8'] },
              { kind: 'line', to: ['60', '-8'] },
            ],
          },
        ],
      },
    ],
    [
      'design.line.add', // an engraved Line over the line
      { partId, paths: [{ shapeId: 'shape2', center: ['305', '60'] }], depth: '1' },
    ],
    ['design.shape.add', { partId, name: 'Curve', items: [CURVE] }], // shape3
    outline,
  ]
}

export const SPLITS: Readonly<Record<string, object>> = {
  butt: { lines: [PANEL_LINE] },
  cross: {
    lines: [PANEL_LINE, { axis: 'y', at: '205' }],
    levels: ['-9'],
    dowels: {},
  },
  puzzle: { lines: [PANEL_LINE], joint: 'puzzle' },
  finger: { lines: [PANEL_LINE], joint: 'finger' },
  halfLap: { lines: [{ axis: 'x', at: '405' }], joint: 'halfLap' },
  curve: { lines: [{ shape: 'shape3' }, { axis: 'y', at: '125' }] },
}
