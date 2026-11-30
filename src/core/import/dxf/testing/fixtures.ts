/**
 * Our own DXF fixtures (IM0, docs/modes/import.md#testing), modelled on the traits of the user's
 * example job without its geometry (docs/research/2026-11-30-dxf-step-import.md#fixtures-and-ownership):
 * R12 files of dense closed polylines with an implicit closing segment and depths in the layer
 * names, an open `LINE` as a groove centre line, an R2000 file with bulges, loose `LINE`/`ARC`
 * entities, circles, an ellipse, a spline, a block insert, a mirrored (OCS −Z) arc and text, an
 * inch file, a file with small gaps and a branch, and a sheet of parts with thickness hints.
 * `fixtures.test.ts` checks the committed files equal this output (regenerate with
 * `DFYOM_WRITE_DXF_FIXTURES=1 npx vitest run src/core/import/dxf/fixtures.test.ts`).
 */
import {
  arcE,
  circleE,
  ellipseE,
  facetedCircle,
  insertE,
  lineE,
  lwpolylineE,
  polylineE,
  roundedRect,
  splineE,
  textE,
  writeDxf,
  type DxfFile,
} from './write'

/** Corner arcs of the trays are faceted with this many chords (≈ 1.5° per chord at R15). */
const PER_CORNER = 60

/** The tray's outline: 120 × 80, R15 corners, centred on the drawing origin. */
export const TRAY_OUTLINE = { w: 120, h: 80, r: 15 } as const
/** The tray's cavity from the top: 100 × 60, R8 corners, 17 mm deep. */
export const TRAY_CAVITY = { w: 100, h: 60, r: 8 } as const
/** The through opening: Ø 20 at (−35, 0) as 72 chords. */
export const TRAY_HOLE = { c: [-35, 0] as const, r: 10, n: 72 } as const
/** The groove centre line on the front edge (a tool-centre path, 3 deep). */
export const TRAY_GROOVE = { a: [-12.5, -40] as const, b: [12.5, -40] as const } as const

const outline = () =>
  polylineE(
    'CONTORNO_EXTERIOR',
    roundedRect([0, 0], TRAY_OUTLINE.w, TRAY_OUTLINE.h, TRAY_OUTLINE.r, PER_CORNER),
    true,
  )

/** The tray from the top face (as `capa1_cara_de_arriba.dxf` / `capa3_superior.dxf`). */
export const trayTop: DxfFile = {
  version: 'R12',
  layers: [
    { name: 'CONTORNO_EXTERIOR', color: 7 },
    { name: 'PROF_17_00', color: 1 },
    { name: 'PASANTE', color: 2 },
    { name: 'MUESCA_EJE_FRESA_PROF_3_00', color: 6 },
    { name: 'CARA_SUPERIOR', color: 3 },
  ],
  entities: [
    outline(),
    polylineE(
      'PROF_17_00',
      roundedRect([10, 0], TRAY_CAVITY.w - 20, TRAY_CAVITY.h, TRAY_CAVITY.r, PER_CORNER),
      true,
    ),
    polylineE('PASANTE', facetedCircle(TRAY_HOLE.c, TRAY_HOLE.r, TRAY_HOLE.n), true),
    lineE('MUESCA_EJE_FRESA_PROF_3_00', TRAY_GROOVE.a, TRAY_GROOVE.b),
    polylineE('CARA_SUPERIOR', roundedRect([0, 0], 117.6, 77.6, 13.8, PER_CORNER), true),
  ],
}

/** The tray from the bottom face (as `capa1_cara_de_abajo.dxf`), drawn as seen from the top. */
export const trayBottom: DxfFile = {
  version: 'R12',
  layers: [
    { name: 'CONTORNO_EXTERIOR', color: 7 },
    { name: 'REBAJE_2_00', color: 4 },
    { name: 'REBAJE_6_00', color: 5 },
  ],
  entities: [
    outline(),
    polylineE('REBAJE_2_00', roundedRect([0, 0], 104, 64, 10, PER_CORNER), true),
    // the front half only: rounded at the front, square along y = 0
    polylineE(
      'REBAJE_6_00',
      roundedRect([0, -14], 90, 28, 6, PER_CORNER, [true, false, false, true]),
      true,
    ),
  ],
}

/** R2000 with units and every entity the importer reads (and some it skips). */
export const entities: DxfFile = {
  version: 'R2000',
  header: { $INSUNITS: [[70, 4]], $MEASUREMENT: [[70, 1]] },
  layers: [
    { name: 'OUTLINE', color: 7 },
    { name: 'HOLES', color: 1 },
    { name: 'SLOT_DEPTH_4_50', color: 2 },
    { name: 'ENGRAVE', color: 3 },
    { name: 'CURVES', color: 4 },
    { name: 'NOTES', color: 8 },
    { name: 'HIDDEN', color: 9, off: true },
  ],
  blocks: [{ name: 'BORE', base: [0, 0], entities: [circleE('HOLES', [0, 0], 2)] }],
  entities: [
    // 80 × 50 with R5 corners as exact bulges (tan(90°/4))
    lwpolylineE(
      'OUTLINE',
      [
        [-35, -25],
        [35, -25],
        [40, -20],
        [40, 20],
        [35, 25],
        [-35, 25],
        [-40, 20],
        [-40, -20],
      ],
      true,
      [
        0,
        Math.tan(Math.PI / 8),
        0,
        Math.tan(Math.PI / 8),
        0,
        Math.tan(Math.PI / 8),
        0,
        Math.tan(Math.PI / 8),
      ],
    ),
    circleE('HOLES', [30, 15], 3),
    // a mirrored circle (OCS −Z): drawn at x = 30, lands at x = −30
    circleE('HOLES', [30, -15], 3, true),
    insertE('HOLES', 'BORE', [0, 15], [1.5, 1.5], 30),
    // an obround slot from loose entities, drawn out of order and reversed
    lineE('SLOT_DEPTH_4_50', [-10, -5], [10, -5]),
    lineE('SLOT_DEPTH_4_50', [-10, 5], [10, 5]),
    arcE('SLOT_DEPTH_4_50', [10, 0], 5, -90, 90),
    // drawn mirrored: centre x 10 in the OCS is −10 in the world, the half circle on the left
    arcE('SLOT_DEPTH_4_50', [10, 0], 5, -90, 90, true),
    lwpolylineE(
      'ENGRAVE',
      [
        [-30, -18],
        [-20, -18],
        [-15, -13],
      ],
      false,
      [0, 0.2],
    ),
    ellipseE('CURVES', [20, -12], [6, 0], 0.5, 0, 2 * Math.PI),
    splineE('CURVES', 3, [
      [-35, 8],
      [-30, 18],
      [-22, 2],
      [-15, 14],
      [-12, 8],
    ]),
    textE('NOTES', [0, -30], 'TRAY 80X50 MDF'),
    lineE('HIDDEN', [-40, -30], [40, -30]),
  ],
}

/** An inch drawing: a 2 × 1 in rectangle. */
export const inch: DxfFile = {
  version: 'R2000',
  header: { $INSUNITS: [[70, 1]] },
  layers: [{ name: 'PLATE', color: 7 }],
  entities: [
    lwpolylineE(
      'PLATE',
      [
        [0, 0],
        [2, 0],
        [2, 1],
        [0, 1],
      ],
      true,
    ),
  ],
}

/** Loose lines with 0.005 mm gaps (welded), a T branch, and a nearly closed path. */
export const gaps: DxfFile = {
  version: 'R12',
  layers: [
    { name: 'FRAME', color: 7 },
    { name: 'TEE', color: 1 },
    { name: 'NEARLY', color: 2 },
  ],
  entities: [
    lineE('FRAME', [0, 0], [50, 0]),
    lineE('FRAME', [50.005, 0], [50, 30]),
    lineE('FRAME', [50, 30.005], [0, 30]),
    lineE('FRAME', [0, 30], [0, 0.005]),
    lineE('TEE', [70, 0], [90, 0]),
    lineE('TEE', [90, 0], [110, 0]),
    lineE('TEE', [90, 0], [90, 20]),
    polylineE(
      'NEARLY',
      [
        [0, 50],
        [40, 50],
        [40, 70],
        [0, 70],
        [0, 50.05],
      ],
      false,
    ),
  ],
}

/** A sheet of parts (as `divisiones_planas.dxf`): two 4 mm plates and two 40 mm blocks. */
export const parts: DxfFile = {
  version: 'R12',
  layers: [
    { name: 'DIVISION_TRASERA_ESPESOR_4_00', color: 1 },
    { name: 'DIVISION_LARGA_ESPESOR_4_00', color: 2 },
    { name: 'BLOQUE_ESQUINA_ALTO_40_00', color: 3 },
  ],
  entities: [
    polylineE(
      'DIVISION_TRASERA_ESPESOR_4_00',
      roundedRect([0, 0], 180, 40, 0.001, 1, [false, false, false, false]),
      true,
    ),
    polylineE(
      'DIVISION_LARGA_ESPESOR_4_00',
      roundedRect([0, 60], 90, 40, 0.001, 1, [false, false, false, false]),
      true,
    ),
    polylineE(
      'BLOQUE_ESQUINA_ALTO_40_00',
      roundedRect([120, 0], 30, 30, 10, 20, [false, true, false, false]),
      true,
    ),
    polylineE(
      'BLOQUE_ESQUINA_ALTO_40_00',
      roundedRect([120, 60], 30, 30, 10, 20, [false, false, true, false]),
      true,
    ),
  ],
}

/** The fixture files by name (`__fixtures__/<name>.dxf`). */
export const DXF_FIXTURES: Readonly<Record<string, string>> = {
  'tray-top': writeDxf(trayTop),
  'tray-bottom': writeDxf(trayBottom),
  entities: writeDxf(entities),
  inch: writeDxf(inch),
  gaps: writeDxf(gaps),
  parts: writeDxf(parts),
}
