# DXF and STEP import: the user's example job, libraries and a recognition spike

Status: draft (2026-11-30; research for [modes/import.md](../modes/import.md) and [plans/v0.6-import.md](../plans/v0.6-import.md)) · Base: [shapes.md § SVG import](../architecture/shapes.md#svg-import), [reference-model.md](../modes/reference-model.md), [reference-tools.md](../modes/reference-tools.md), [ADR 0007](../decisions/0007-layered-geometry-without-brep-kernel.md) · Terms: [glossary.md](../glossary.md)

The user asked for "support for referencing (importing) either DXF or STEP files" and gave a real job as the example: a folder `Mirror_S04_madera_v2/` (not in the repo; see [§ Fixtures](#fixtures-and-ownership)). This page records what the example holds, what DFYOM already has, the candidate libraries and a throwaway spike that read the example's STEP files and recognised their 2.5D features. The design is in [import.md](../modes/import.md).

## 1. The example job

A wooden jewellery box body ("joyero «Girasol» S04 – cuerpo de madera", drawn 2026-11-28 in FreeCAD), written for a carpenter in Spanish (`LEEME.txt`, a 9-sheet A3 PDF, the same sheets as PNGs, 7 DXFs, 5 STEPs). Summary of the readme and sheets in English:

- **What is made:** an oval box 310 × 219 × 76 mm (a superellipse at the front, a fuller curve at the back with a straight run in the middle of the back wall), from three layers of 30 mm laurel finger-jointed board, glued face to face, grain along the 310 mm:
  - **Layer 1** (bottom tray, 310 × 219 × 26): a 17 mm deep cavity from the top leaves a 9 mm floor; from the **bottom face** a 2 mm recess over almost the whole floor (for a brass sheet) and a 6 mm recess in the front half (for an iron sheet); at least 3 mm of wood must stay above the iron recess, and the thin floor needs a support when the other face is milled.
  - **Layer 2** (wall ring, 310 × 219 × 25): outline and a through opening, wall 6 mm.
  - **Layer 3** (rim ring, 310 × 219 × 25): as layer 2, plus the **outer top edge rounded R1.2** all round, and a **finger notch** at the front: 3 mm deep, 30 mm long at the top, cut with a 60° tapered ball end mill whose centre runs 25.4 mm along the outer face (tip radius not fixed, drawn R1).
  - **Dividers** (40 mm high, dry-fitted, glued by the customer): three 4 mm flat pieces (back 284.8, front 278, long 91.5, cut lying flat); the back and front ones have **bevelled ends** against the curved wall (22° and 30°: 284.8 on one face, 281.6 on the other); four solid **corner blocks** 40 high (two board pieces glued, cut to the DXF outline).
  - Not now: hinge on the straight back run, holes for hardware and magnets. No wooden lid.
- **Process notes:** measure the real board (drawings assume 30.0 mm); either cut the 76 mm glued stack's outline with an 80 mm flute tool, or cut each layer to size and align the three with two dowels in the blanks' waste corners; tolerances ±0.3 outline and height, ±0.5 inside, ±0.2 bottom recess depth; oil finish except inside floor and dividers.
- **Frames:** DXF and STEP share X/Y: origin at the oval's centre, X along 310, Y to the back (front at Y = −110, back wall at Y = +109). Each STEP part rests its bottom face on Z = 0; `conjunto_completo.step` is the assembly. Curves in the DXFs are closed polylines within 0.05 mm of the true curve. The authors note the files were re-read and compared to the model but **never opened in a CAM program**.

### DXF files (parsed with a stdlib throwaway script)

All are **R12 (`AC1009`)**, no `$INSUNITS` (R12 has none; the readme says mm), no blocks, no `INSERT`, no text, no `LWPOLYLINE`, `SPLINE`, `ARC` or `CIRCLE`: every curve is a closed 2D `POLYLINE`/`VERTEX` sequence without bulges, plus one `LINE`. Layer names carry the machining intent in Spanish, with depths written as `<n>_<decimals>`.

| File                       | Layers (closed polylines: vertices, size mm)                                                                                                                                                                               | Meaning (readme)                                                                                                         |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `capa1_cara_de_arriba.dxf` | `CONTORNO_EXTERIOR` (240 v, 310.00 × 219.00), `PROF_17_00` (260 v, 297.99 × 207.00)                                                                                                                                        | outline; pocket 17 mm from the top face                                                                                  |
| `capa1_cara_de_abajo.dxf`  | `CONTORNO_EXTERIOR`, `REBAJE_2_00` (281 v, 282 × 191), `REBAJE_6_00` (151 v, 265.94 × 88, Y −88…0)                                                                                                                         | recesses 2 and 6 mm measured from the **bottom** face; drawn as seen from above, symmetric in X                          |
| `capa2_media.dxf`          | `CONTORNO_EXTERIOR`, `PASANTE` (260 v)                                                                                                                                                                                     | through opening                                                                                                          |
| `capa3_superior.dxf`       | `CONTORNO_EXTERIOR`, `PASANTE`, `CARA_SUPERIOR` (278 v, 307.60 × 216.48), `MUESCA_EJE_FRESA_PROF_3_00` (one `LINE` X −12.69…12.69 at Y −110)                                                                               | notch tool-centre path, 3 deep; `CARA_SUPERIOR` = the flat top after the R1.2 round-over (information)                   |
| `divisiones_planas.dxf`    | `DIVISION_TRASERA_ESPESOR_4_00` (284.82 × 40), `DIVISION_DELANTERA_ESPESOR_4_00` (278.03 × 40), `DIVISION_LARGA_ESPESOR_4_00` (91.50 × 40), `BLOQUE_ESQUINA_ALTO_40_00` × 4 (32.32 × 38.20, 28.24 × 27.60, mirrored pairs) | the dividers lying flat (rectangles: the bevel is not in the flat view) and the blocks from above, laid out side by side |
| `divisiones_posicion.dxf`  | `REFERENCIA_FONDO` (the cavity), `DIVISION_EN_SU_LUGAR` × 7                                                                                                                                                                | where the dividers go (assembly view, not for cutting)                                                                   |
| `planta_conjunto.dxf`      | all of the above on `CAPA1_*`, `DIVISIONES_H49_00`, …                                                                                                                                                                      | plan of the assembly (not for cutting)                                                                                   |

Observations that drive the design:

1. **Polylines, not arcs:** 151–281 straight segments per loop. Imported as they are, every vertex is a sharp corner, so DFYOM's inside-corner checks would read radius 0 (the black-box test's problem, [reference-tools.md § Problem](../modes/reference-tools.md#problem)) and toolpaths would be G1 chatter. They need **arc fitting** of polylines (DFYOM has it: `fitClosedPolyline`, [reference-tools.md § Fitting](../modes/reference-tools.md#fitting)).
2. **First/last vertex distance** of each loop is 3–10 mm while the closed flag is set: the closing segment is implicit (R12 flag 70 bit 1). The importer must honour the flag, not the gap.
3. **Layers carry operation and depth** (`PROF_17_00`, `REBAJE_2_00`, `PASANTE`, `…_ESPESOR_4_00`, `…_ALTO_40_00`, `…_PROF_3_00`), the usual way shops send CAM intent in DXF. Words are language-specific; numbers are not.
4. **One file per face** (`cara_de_arriba` / `cara_de_abajo`) sharing the outline layer and the drawing origin: placements must keep the drawing's coordinates so the two faces line up.
5. **Several parts in one file** (`divisiones_planas`: 7 outlines on 4 layers, two thicknesses: 4 mm and 40 mm), and **assembly-only files** (`posicion`, `planta`) that must not become cuts.
6. **Open geometry** exists and matters: the notch is a single `LINE` (a tool-centre path).

### STEP files (parsed with a stdlib script, then read with occt-import-js)

All are **AP214** (`AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }`) written by FreeCAD / Open CASCADE 7.8, units `SI_UNIT(.MILLI.,.METRE.)`, one `PRODUCT` per file, no assembly structure (`NEXT_ASSEMBLY_USAGE_OCCURRENCE` 0): the assembly is one product holding 10 `MANIFOLD_SOLID_BREP`s.

| File                     | Solids | Faces | Surface types                                                                                                                              | Horizontal planar faces (z, facing) | Reading                                                                                                                         |
| ------------------------ | ------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `capa1_inferior.step`    | 1      | 13    | 6 planes, 4 linear extrusions of B-spline curves, 1 B-spline surface, 2 complex                                                            | 0 ↓, 2 ↓, 6 ↓, 9 ↑, 26 ↑            | outline 26 high; pocket floor at 9 (depth 17); bottom recesses 2 and 6                                                          |
| `capa2_media.step`       | 1      | 4     | 2 planes, 1 extrusion, 1 B-spline                                                                                                          | 0 ↓, 25 ↑                           | ring: outline + through opening                                                                                                 |
| `capa3_superior.step`    | 1      | 18    | 3 planes (one slanted, normal (0, −0.866, 0.5)), 9 B-spline surfaces, 1 cylinder r 1, 2 spheres r 1, 2 cones (30° half angle), 1 extrusion | 0 ↓, 25 ↑                           | ring + R1.2 round-over (B-splines) + notch (the swept 60° tapered ball: cones, spheres, a 30° flank plane)                      |
| `divisiones.step`        | 7      | 38    | 30 planes, 8 extrusions                                                                                                                    | 0 ↓ × 7, 40 ↑ × 7                   | the dividers **standing** (4 × 40 cross-section, the bevelled ends are curved vertical faces following the wall) and the blocks |
| `conjunto_completo.step` | 10     | 73    | all of the above                                                                                                                           | 0…76                                | assembly: layers at 0–26, 26–51, 51–76, dividers 9–49                                                                           |

So the box parts are **2.5D from one face or the other** (vertical walls of extruded curves, flat floors) except three details: the round-over (a fillet on a convex edge), the notch (a swept tapered ball) and the dividers' bevelled ends (walls not perpendicular to the 4 mm faces once a divider lies flat).

### What DFYOM must produce per part

| Part                  | From the top face                                                                                                                                | From the bottom face (flip)                     | Not 2.5D / not in DFYOM today                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Layer 1 (26 thick)    | Pocket 17 deep (298 × 207 loop, smooth curve), outline profile through                                                                           | Pocket 2 deep (282 × 191), pocket 6 deep (half) | Floor support while cutting the second face (workholding, exists as items)                         |
| Layer 2 (25)          | Profile inside through (opening), outline profile through                                                                                        | –                                               | Thin ring: tabs or a base (tabs exist)                                                             |
| Layer 3 (25)          | As layer 2; finger notch: a Line along the 25.4 mm centre path, 3 deep, tapered ball 60° ([tapered-ball-nose.md](../modes/tapered-ball-nose.md)) | –                                               | R1.2 round-over of the outer top edge (no round-over operation; a 45° edge chamfer is the nearest) |
| Dividers ×3 (4)       | Outline profile through (rectangles 284.82 / 278.03 / 91.5 × 40)                                                                                 | –                                               | Bevelled ends 22° / 30° through 4 mm (hand fit, as the drawing says "ajustar en seco")             |
| Corner blocks ×4 (40) | Outline profile through (curve + two straight sides)                                                                                             | –                                               | Stock of 2 × 30 glued, faced to 40 (facing exists)                                                 |

## 2. What DFYOM has

- **SVG import** into named shapes (`src/core/import/svg/`, no dependency, `design.shape.import { path }`, import report, Béziers to biarcs within 0.01 mm, fill and grouping, [shapes.md § SVG import](../architecture/shapes.md#svg-import)). The SVG is not stored; the shape keeps `source: { file, element }`.
- **STL reference model** (`design.reference.import`, copied into the project as an asset, placed and fitted, a ghost that never changes geometry, [reference-model.md](../modes/reference-model.md)); STEP was listed there as "later (e.g. `occt-import-js`, LGPL-2.1)".
- **Reference tools** on the mesh ([reference-tools.md](../modes/reference-tools.md)): `levels` (flat floors from both sides), `section` (fitted loops with corner radii), section → shape (`design.shape.import { from }`), `holes` with ready-to-send suggestions, and **compare** (missing / extra material). These are the building blocks of 2.5D recognition; what is missing is a pass that chains them into a set of operations.
- **Polyline arc fitting** (`fitClosedPolyline`, `src/core/geometry/2d/fit-polyline.ts`) built for mesh sections: exactly what dense DXF polylines need.
- **Geometry:** no B-rep kernel by design ([ADR 0007](../decisions/0007-layered-geometry-without-brep-kernel.md): "STEP import later requires a separate converter, e.g. OpenCascade run only at import time"); Manifold (3D), Clipper2 / CavalierContours (2D).
- **Operations** that cover the 2.5D parts above: profile (outside, inside, on, blind steps), pocket with islands, Line (grooves on paths, tapered ball), drilling and Bolt holes, edge chamfers, setups from face directions (bottom-face work with `mirror`), workholding items, several parts per project, several through profiles in one part (loose-piece checks, tabs).
- **No DXF code** anywhere in `src/` or the docs.

## 3. Libraries

### STEP

| Candidate                       | Licence                                                    | Size (npm, measured)                                        | Maintained                  | Output                                                                                                                 | Verdict                                                                                                                              |
| ------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **occt-import-js** 0.0.23       | LGPL-2.1 (wrapper) + OCCT LGPL-2.1 with the OCCT exception | 11.6 MB unpacked; `occt-import-js.wasm` 7.6 MB + 97 KB glue | 2024-12 (stable, small API) | Meshes per solid with `brep_faces` (triangle ranges per B-rep face), names, colours; unit conversion; STEP, IGES, BREP | **Use**, at import time only, in a short-lived worker                                                                                |
| opencascade.js 1.1.1 (2.0 beta) | LGPL-2.1-only                                              | 66.7 MB unpacked (full kernel ≈ 30–60 MB wasm)              | last release 2023-03        | Full OCCT API (face types, exact curves, booleans)                                                                     | Too large and stale for import; would only be needed for exact face types                                                            |
| replicad-opencascadejs 1.2.1    | LGPL-2.1-only                                              | 48.8 MB unpacked                                            | 2026-11                     | Trimmed OCCT build for replicad                                                                                        | Same as above; the fallback if exact B-rep access is ever needed                                                                     |
| Own STEP reader (TS)            | ours                                                       | –                                                           | –                           | Planes, lines, circles exact; B-spline surfaces/curves need NURBS evaluation, trimming, tessellation                   | Rejected for v1: AP203/214/242 entity breadth and tessellation are the hard part; the spike's 80-line reader only works for counting |

Licence check: LGPL-2.1 code may be distributed with a GPL-3.0-or-later program (LGPL-2.1 § 3 allows relicensing to GPL v2 "or later"; DFYOM keeps it as an unmodified, separately replaceable `.wasm` + glue, which also satisfies § 6 relinking). It goes into the [third-party notices](../conventions/packaging.md#third-party-notices) like Manifold; no GPL-2.0-only code is involved. Packaging: the `.wasm` is read with `fs` from the asar as Manifold's is; +7.7 MB to the app.

### DXF

| Candidate          | Licence | Size                     | Last release | Notes                                                                                                                        | Verdict                                                         |
| ------------------ | ------- | ------------------------ | ------------ | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| **Own parser**     | ours    | ≈ 1–2 K lines with tests | –            | ASCII group codes are simple; full control of exact arcs (bulges), units, blocks, limits, never-throw, like the SVG importer | **Use** (the SVG precedent: no dependency, `src/core` headless) |
| `dxf` 5.3.1        | MIT     | 535 KB                   | 2025-09      | Entities, blocks, splines interpolated to polylines (loses exactness), SVG output                                            | Fallback                                                        |
| `dxf-parser` 1.1.2 | MIT     | 193 KB                   | 2022-06      | Entity JSON, no geometry processing                                                                                          | Stale                                                           |
| `@dxfom/dxf` 0.2.0 | GPL-3.0 | 74 KB                    | 2023-04      | Small tokenizer                                                                                                              | Stale                                                           |

DWG (AutoCAD's binary format) is out: the format is closed (ODA libraries are proprietary, LibreDWG is GPL-3.0-or-later but large and partial). Users save as DXF.

## 4. Spike: STEP → mesh → levels and sections

Throwaway script in the session scratchpad (not committed): `occt-import-js` 0.0.23 and `manifold-3d` 3.5.4 in Node, the example's STEP files, linear deflection 0.01 mm absolute, angular 0.1 rad. Per mesh: each B-rep face's triangles classified by their normals (horizontal planar up / down, vertical planar, slanted planar, curved); Manifold built from the mesh (`merge()`), sliced between consecutive levels.

| File                     | Read + mesh | Triangles       | Faces classified                                               | Levels (z)      | Slices between levels (area mm², loops)                               |
| ------------------------ | ----------- | --------------- | -------------------------------------------------------------- | --------------- | --------------------------------------------------------------------- |
| `capa1_inferior.step`    | 673 ms      | 5 330           | 7 curved (vertical extrusions), 2 up, 3 down, 1 vertical plane | 0↓ 2↓ 6↓ 9↑ 26↑ | z 1: 11 624, 2 · z 4: 37 883, 2 · z 7.5: 57 859, 1 · z 17.5: 5 133, 2 |
| `capa2_media.step`       | 249 ms      | 2 972           | 2 curved, 1 up, 1 down                                         | 0↓ 25↑          | z 12.5: 5 133, 2 (outline + opening)                                  |
| `capa3_superior.step`    | 1 178 ms    | 11 554          | 15 curved, 1 slanted, 1 up, 1 down                             | 0↓ 25↑          | z 12.5: 5 131, 2                                                      |
| `divisiones.step`        | 414 ms      | 12–124 per body | per body 2–4 vertical planes, 1–2 curved, 1 up, 1 down         | 0↓ 40↑ per body | 1 loop per body                                                       |
| `conjunto_completo.step` | 2 190 ms    | 20 k            | 10 meshes, as the parts                                        | 0…76            | as the parts                                                          |

- WASM init 30 ms (both modules); peak RSS 360 MB for the assembly in Node (the whole run). Manifold accepted every mesh after `merge()` (closed, manifold); volumes as expected (layer 1: 435 612 mm³).
- The slices give exactly the recognition the box needs: layer 1's band z 9–26 has two loops (outline + cavity, so a pocket 17 deep from the top), the bands z 0–2 and 2–6 have two loops each (outline + the recesses, open from the bottom), z 6–9 is solid. Layer 2's band is a ring (outline + through opening).
- What the classification flags for a human: layer 3's 15 curved faces include the vertical walls (fine) and the round-over and notch (not vertical: the sections at the top and bottom of the band differ by 1.2 mm round the outline), and its slanted plane is the notch flank. The dividers stand on end in the file (40 high): laid on their largest planar face they are 4 mm plates whose end faces are not perpendicular – the bevels.
- B-rep face ids from `brep_faces` let the recognition say "face 7 is curved and not vertical" without exact surface types; exact radii come from the existing section fitting.

## Fixtures and ownership

The example belongs to the user's customer job (named product, customer notes); its licence is unknown. **Do not commit it.** Tests use our own small fixtures modelled on its traits:

- DXF: hand-written R12 files (closed `POLYLINE` with an implicit closing segment and a dense smooth curve, layer names with depths, an open `LINE`), an R2000 file (`LWPOLYLINE` with bulges, `$INSUNITS` = 1 inch, `CIRCLE`, `ARC`, `ELLIPSE`, `SPLINE`, nested `INSERT` with scale and rotation, `TEXT` skipped), a file with 0.005 mm gaps between `LINE`s, truncated and garbled files for the fuzz test.
- STEP: small parts generated by a committed FreeCAD macro (FreeCAD is on the developer machine; the macro is the source, the `.step` output committed, a few KB–100 KB each): a tray (rounded-rectangle outline, pocket, bottom recess, through hole, counterbore), a ring with a round-over, a plate with a 20° bevelled end, a two-body file. The user's files are used by hand for the exit check only.

## Conclusions

1. **DXF** goes the SVG way: an own parser in `src/core/import/dxf/` into the same shape pipeline, with polyline arc fitting, layers as the grouping and a layer → operation mapping suggested from layer names, confirmed by the user.
2. **STEP** goes the reference way: `occt-import-js` converts at import time to a mesh per body; the body becomes a reference model (and optionally its own part with stock sized to it), and a new `operations` kind of the reference finder chains levels, sections and holes into suggested operations, flagging what is not 2.5D.
3. Both keep a **link** to the source file and offer "Update from file"; nothing re-imports by itself.
