# Adaptive clearing: how CAM tools bound tool engagement, and what a hobby machine needs

Status: draft (research, 2026-12-07) · For: [proposal-adaptive-clearing.md](../plans/proposal-adaptive-clearing.md) · Builds on: [feeds-speeds.md](../architecture/feeds-speeds.md) (F3 chip thinning, [rigidity presets](../architecture/feeds-speeds.md#machine-rigidity-presets)), [spike S4](s4-offset-clearing.md), [CAM operation survey](2026-12-06-cam-operation-config.md), [ADR 0019](../decisions/0019-2d-geometry-library.md)

The user asked (Telegram 2026-12-07, after an aluminium cut) for "a cleaning strategy based on the chip load instead of the feed rate … it's called adaptive". This note collects primary sources on adaptive clearing (constant or bounded radial engagement): commercial and open-source implementations, the polygon libraries they use and their licences, academic methods, the formulas, and hobby-machine guidance. Facts that could not be confirmed on a page that was read are marked **unverified**. Pages blocked to automated reading were read through mirrors or the source code, as noted.

## 1. Commercial CAM

**Autodesk Fusion 2D Adaptive Clearing** ([2D Adaptive reference](https://help.autodesk.com/cloudhelp/ENU/Fusion-CAM/files/GUIDA73542E9-ED9C-4BD9-A87D-3A0ECA8BEB41.htm)):

| Tab               | Parameters                                                                                                                                                                                                                                                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Geometry          | Rest machining                                                                                                                                                                                                                                                                                                                                           |
| Passes            | Tolerance; **Optimal Load** ("maximum tool engagement"); Both Ways (with Optimal Load Other Way, Other Way Feedrate); **Minimum Cutting Radius**; Use Slot Clearing / Slot Clearing Width; Direction; Multiple Depths, Maximum Stepdown, Even Stepdowns; Order by Depth/Area; Stock to Leave; **Smoothing** / Smoothing Tolerance; **Feed Optimization** |
| Feed optimization | Maximum Directional Change, Reduced Feed Radius, Reduced Feed Distance, Reduced Feedrate, Only Inner Corners                                                                                                                                                                                                                                             |
| Linking           | Max/Min Stay-Down Distance; **Stay-Down Level** (0–100 %); Lift Height; No-Engagement Feedrate; Ramp Type (incl. helix), Ramping Angle, Ramp Taper Angle, Max Ramp Stepdown, Helical Ramp Diameter, Minimum Ramp Diameter                                                                                                                                |

- The page documents almost no defaults.
- **Optimal load guidance:** "Typically this value might be between 10% and 40% of the tool diameter, depending on the material type, tool size and rigidity of the setup" ([3D Adaptive steps](https://help.autodesk.com/cloudhelp/ENU/Fusion-CAM/files/3D-ADAPTIVE-STEPS.htm)).
- **3D Adaptive** ([reference](https://help.autodesk.com/cloudhelp/ENU/Fusion-CAM/files/GUID09E44604-DAD8-47D6-ADC6-C100869DE724.htm)): Minimum Cutting Radius 0 gives sharp corners and a larger value leaves corner stock for rest machining; raise the Stay-Down Level on machines with slow retracts, at a cost in calculation time; Fine Stepdown, Flat Area Detection and Machine Shallow Areas are 3D-only options.
- **Inventor HSM 2015 help**, per material ([page](https://help.autodesk.com/cloudhelp/2015/ENU/Inventor-HSM/files/GUID-970298C7-2F2E-47E6-AD54-454DEC0BBD7C.htm)): steel depth up to the flute length, sideways step up to 20 % D; hardened steel 5 % D; aluminium depth 1.5–2 D (up to the flute length), step 30 % D, "up to 50 %" in some cases; multi-flute cutters half that or less. These are industrial-machine figures.
- **History:** Autodesk acquired HSMWorks' assets on 1 October 2012 ([Autodesk](https://investors.autodesk.com/node/16696)). That HSMWorks introduced Adaptive Clearing around 2008 is **unverified**.

**Others**, one line each:

| Product                    | Adaptive / constant engagement                                                                                                                                                                                                   |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mastercam Dynamic Motion   | "maintain a constant chip load", included with every licence ([Mastercam](https://www.mastercam.com/dynamic))                                                                                                                    |
| SolidCAM iMachining        | Patented, variable cutting angle, a technology wizard sets the feeds ([SolidCAM](https://solidcam.com/cam-modules/imachining-overview/))                                                                                         |
| Vectric VCarve / Aspire    | Pocketing is offset or raster; no official statement on adaptive found (**unverified**); users ask for it ([forum](https://forum.easel.com/t/adaptive-clearing-toolpath/20174))                                                  |
| Carbide Create (incl. Pro) | Staff, 2023-05-21: "Carbide Create does not have adaptive/trochoidal toolpaths" ([forum](https://community.carbide3d.com/t/adaptive-toolpaths/63704)); the Pro page lists none ([Pro](https://carbide3d.com/carbidecreate/pro/)) |
| Estlcam                    | Trochoidal milling according to users ([forum](https://community.carbide3d.com/t/trochoidal-milling-is-amazing/6063)); official docs **unverified**                                                                              |

So among hobby CAM tools, adaptive is found only in Fusion and FreeCAD. This is a gap DFYOM can fill for its users.

## 2. FreeCAD CAM Adaptive

- **Author and licence:** `src/Mod/CAM/libarea/Adaptive.cpp`, "Copyright (c) 2018 Kresimir Tusek", `SPDX-License-Identifier: LGPL-2.1-or-later` ([source](https://raw.githubusercontent.com/FreeCAD/FreeCAD/main/src/Mod/CAM/libarea/Adaptive.cpp)). The operation's Python (`Path/Op/Adaptive.py`) is also LGPL-2.1-or-later ([source](https://raw.githubusercontent.com/FreeCAD/FreeCAD/main/src/Mod/CAM/Path/Op/Adaptive.py)). LGPL-2.1-or-later code may be used in a GPL-3.0-or-later program (by the "or later" clause and LGPL § 3, the licence may be converted to the GPL), so **reuse is licence-compatible** with DFYOM ([project licence](../../LICENSE)). The original add-on ([kreso-t/FreeCAD_Mod_Adaptive_Path](https://github.com/kreso-t/FreeCAD_Mod_Adaptive_Path), now merged into FreeCAD, obsolete) used pyclipper and states no licence.
- **Wiki** ([mirror of CAM_Adaptive](https://reqrefusion.github.io/FreeCAD-Documentation-html/wiki/CAM_Adaptive.html); the wiki itself blocks automated reading): Force Inside-Out, Helix Angle, Helix Cone Angle, Helix Diameter Limit, Keep Tool Down Ratio, Lift Distance, Operation Type, Side, Step Over (% of D), Stock to Leave, Tolerance, Use Helix Arcs. Forum thread [t=30127](https://forum.freecad.org/viewtopic.php?f=15&t=30127) (its 2018 date **unverified**).
- **Current defaults** (`Adaptive.py`): Side Inside, OperationType Clearing, Tolerance 0.1, **StepOverPercent 20**, LiftDistance 0, **KeepToolDownRatio 3.0**, StockToLeave 0, ForceInsideOut false, FinishingProfile true, UseOutline false, UseRestMachining false, HelixMaxRampAngle 5°, HelixConeAngle 0, HelixMaxDiameterPercent 100, HelixMinDiameterPercent 10.
- **Algorithm** (from reading `Adaptive.cpp`):
  1. Integer (Clipper) coordinates, scaled from the tolerance (clamped to 0.01–1.0).
  2. `CalcCutArea`: the area inside the new tool circle, outside the previous tool circle and outside the cleared polygons, by vertical strips; it also tracks the conventional side to detect conventional cutting.
  3. Each step searches the heading within ±45°, interpolating between samples that bracket the target area per distance (`optimalCutAreaPD`, clamped 0.2–0.8); a step is accepted when the area error is below `AREA_ERROR_FACTOR` × target and the cut is not conventional (cutoff 0.51).
  4. Step length shrinks with the turn angle, within [MIN_STEP, min(R/4, 8·MIN_STEP)].
  5. The cleared polygon is expanded when the heading turns by more than 45° and at the end of each pass.
  6. Entry: a helix at the inward-offset centroid, its radius binary-searched between min and max (up to 10 tries).
  7. Linking (`ResolveLinkPath`): stays down through cleared area when the link is at most `keepToolDownRatio` × the direct distance, else a rapid at clearance height.
  8. Optional finishing profile at the end.
- **What it means for DFYOM:** the engagement it controls is an **area per step distance**, a proxy for the engagement angle; the cleared area is a growing polygon set (Clipper unions). DFYOM's proposal keeps the structure (heading search, step control, keep-down ratio, helix, finishing loop) and measures the angle directly ([proposal § Algorithm](../plans/proposal-adaptive-clearing.md#algorithm)).

## 3. Polygon libraries and licences

DFYOM's 2D library is CavalierContours 0.9.0 (MIT OR Apache-2.0) as WASM ([ADR 0019](../decisions/0019-2d-geometry-library.md)); Clipper2 was measured there (as `clipper2-ts`) and not adopted.

| Library                    | What                                         | Licence                    | Source                                                                          |
| -------------------------- | -------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------- |
| Clipper2 (C++, C#, Delphi) | Polygon booleans and offsets, integer coords | Boost Software License 1.0 | [AngusJohnson/Clipper2](https://github.com/AngusJohnson/Clipper2)               |
| `clipper2-ts`              | TypeScript port, with `inflatePaths`         | BSL-1.0                    | [countertype/clipper2-ts](https://github.com/countertype/clipper2-ts)           |
| `clipper2-wasm`            | WASM build                                   | BSL-1.0                    | [ErikSom/Clipper2-WASM](https://github.com/ErikSom/Clipper2-WASM)               |
| `clipper2-js` 1.2.4        | Port of the C# version                       | Boost                      | [README](https://cdn.jsdelivr.net/npm/clipper2-js@1.2.4/README.md)              |
| `clipper-lib` 6.4.2        | Clipper 1 in JS                              | BSL-1.0 (bigint part BSD)  | [README](https://cdn.jsdelivr.net/npm/clipper-lib@6.4.2/README.md)              |
| `js-angusj-clipper`        | Clipper 1 as WASM/asm.js                     | MIT                        | [xaviergonz/js-angusj-clipper](https://github.com/xaviergonz/js-angusj-clipper) |
| `polygon-clipping`         | Booleans only, no offsets                    | MIT                        | [mfogel/polygon-clipping](https://github.com/mfogel/polygon-clipping)           |

All are compatible with GPL-3.0-or-later. The `clipper2-ts` page says its upstream moved to a new organisation in 2026 (not checked).

## 4. Academic work

| Paper                                                                                                                                                                                                                                                                      | Idea                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Stori & Wright, "Constant engagement tool path generation for convex geometries", J. Manuf. Systems 19(3):172–184, 2000 ([doi](<https://doi.org/10.1016/S0278-6125(00)80010-2>)); earlier ASME IMECE 1998 ([doi](https://doi.org/10.1115/imece1998-1061))                  | A constant-engagement offset for convex pockets, the first formal treatment                                     |
| Elber, Cohen & Drake, "MATHSM: medial axis transform toward high speed machining of pockets", CAD 37(2):241–250, 2005 ([doi](https://doi.org/10.1016/j.cad.2004.05.008), [preprint](https://gershon.cs.technion.ac.il/papers/hsm.pdf))                                     | Spiral/trochoidal paths built on the medial axis; smooth, but tied to the medial axis's robustness              |
| Pateloup, Duc & Ray, "Corner optimization for pocket machining", IJMTM 44(12–13):1343–1353, 2004 ([doi](https://doi.org/10.1016/j.ijmachtools.2004.04.011))                                                                                                                | Rounding corners of offset paths and cleaning the residual by extra loops; the "corner peeling" in the proposal |
| Uddin, Ibaraki et al., "Constant Engagement Tool Path Generation to Enhance Machining Accuracy in End Milling", JSME Int. J. C 49(1):43–49, 2006 ([doi](https://doi.org/10.1299/jsmec.49.43)); J. Manuf. Sci. Eng. 129(6), 2007 ([doi](https://doi.org/10.1115/1.2752526)) | Constant engagement in corners to cut deflection error; the hobby case (deflection, not power)                  |
| Jacso, Matyasi & Szalay, "The fast constant engagement offsetting method for generating milling tool paths", IJAMT 103:4293–4305, 2019 ([doi](https://doi.org/10.1007/s00170-019-03834-8))                                                                                 | Engagement computed on a discretised (pixel) material model for speed: the raster approach                      |
| Ibaraki et al., Voronoi-based trochoidal paths, ICAM 2003 ([pdf](https://mecdes.hiroshima-u.ac.jp/~ibaraki.h0523/pubs/papers/icam03_ibaraki.pdf))                                                                                                                          | Trochoids along a Voronoi diagram                                                                               |

## 5. Formulas

- **Engagement angle** of a straight cut at width a_e: φ = arccos(1 − 2·a_e/D) (Machinery's Handbook 31st ed., [scan](https://online.flippingbook.com/view/954192180/1380/); the OCR is garbled, notation to check). 0.1 D → 36.9°, 0.2 D → 53.1°, 0.5 D → 90°, slot 180°.
- **Radial chip thinning:** below a_e = D/2 the maximum chip is h_ex = fz·√(1 − (1 − 2a_e/D)²) = 2fz·√(k(1 − k)) (k = a_e/D), so the programmed feed per tooth is fz / (2√(k(1 − k))) for the same chip: DFYOM's F3 ([feeds-speeds.md](../architecture/feeds-speeds.md#formulas), its sources [MD], [S1]). Harvey Performance confirms the threshold ("Once the RDOC falls below 50% of the cutter diameter, the maximum chip thickness decreases", [In the Loupe](https://www.harveyperformance.com/in-the-loupe/combat-chip-thinning/)); no maker page found stating the formula in text (MachiningDoctor's calculator, [page](https://www.machiningdoctor.com/calculators/chip-thinning-calculator/), was read from a search snippet only).
- **In a corner** the engagement of a path at constant stepover rises: the arc of the tool circle on material grows as the path wraps the corner. Constant-engagement methods (Stori & Wright, Uddin/Ibaraki) bound exactly this.

## 6. Hobby-machine guidance

| Source                                                                                                                            | Setup                                                         | Optimal load                | Depth                 | Notes                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------- | --------------------- | --------------------------------------------------------------------------------------------------- |
| [Shapeoko CNC A to Z, cutting metal](https://shapeokoenthusiasts.gitbook.io/shapeoko-cnc-a-to-z/cutting-metal)                    | 2017-T6, 1/8″ 2-flute, 10 000 rpm                             | 0.012″ (≈ 10 % D)           | 0.16″ (≈ 1.3 D)       | Chip load 0.001″ raised to 0.0017″ for thinning, 34 ipm, 13 ipm helical plunge                      |
| [Carbide 3D forum, 2020](https://community.carbide3d.com/t/shapeoko-vs-aluminum-round-2-why-dont-hsm-best-practices-work/23386)   | 6061, Shapeoko                                                | raise if chips are feathery | ≈ 0.125″ on a stock Z | Keep the thinned chip ≥ 0.001″; chatter left with shallow, wide cuts; single flute, stickout < 1.5″ |
| [Inventables forum](https://discuss.inventables.com/t/my-adventures-in-aluminum-milling/66269) (search snippet, not read in full) | 5083, 6 mm 2-flute, 24 000 rpm, 1500 mm/min, stock Shapeoko 3 | 1.2 mm (20 % D)             | 2 mm (0.33 D)         | "optimal load has way more impact than DOC"                                                         |

**Takeaway:** hobby routers in aluminium run adaptive at **≈ 10–20 % D** optimal load and **≈ 0.3–1.3 D** depth, well under the industrial "up to 2 D, 30 % D" of the HSM help; the thinned chip is kept at or above ≈ 0.025 mm (0.001″) to avoid rubbing, which matches DFYOM's DF131 hobby chip range. In wood and plastics the depth is limited by the flute length.

## 7. Patents

A search surfaced US 7,451,013 "Engagement milling" ([Google Patents](https://patents.google.com/patent/US7451013)) and US 8,694,149 "Engagement milling using circularly shaped tool passes" ([Google Patents](https://patents.google.com/patent/US8694149)); SolidCAM states iMachining is patented. Assignees, claims and expiry were **not read** (unverified). Open-source tools (FreeCAD since 2018) ship engagement-limited clearing. Before shipping, the claims and expiry of these two should be read (proposal [ACQ10](../plans/proposal-adaptive-clearing.md#questions-for-the-user)); this note is not legal advice.

## Recommendations

1. Build adaptive as an engagement-tracking generator over a cleared-area model, FreeCAD's structure, measured as an engagement **angle**; write it in TypeScript rather than porting the C++ (licence would allow it).
2. Prefer a raster cleared-area model (Jacso et al.'s approach) over Clipper polygons, decided by a spike.
3. Defaults for hobby frames in metals ≈ 8–12 % D optimal load, depth from an equal-force rule (≈ 0.4–0.5 D on the user's 3020), wood and plastics higher load and flute-length depth.
4. Keep a corner feed reduction (Fusion's Feed Optimization does the same: reduced feed at inner corners) and stay-down linking with a keep-down ratio of 3 (FreeCAD's default).
