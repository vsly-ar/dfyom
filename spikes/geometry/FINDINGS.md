# Geometry spike: findings

Throwaway spike for [ADR 0007](../../docs/decisions/0007-layered-geometry-without-brep-kernel.md). Raw numbers: `out/results.json`. Reproduce: `npm run bench`, `npx tsx bench/smoke.ts`, `npm run viewer:build`.

**Verdict: ADR 0007 holds.** Clipper2 + Manifold build the whole test part in ~20 ms warm / ~55 ms cold in a Node worker; mesh `status()` NoError; volume +0.013 % vs. analytic at 0.01 mm tolerance; surface ids survive every boolean.

## Packages

| Package                | Version  | License        | Shipped payload                                              |
| ---------------------- | -------- | -------------- | ------------------------------------------------------------ |
| `manifold-3d`          | 3.5.4    | Apache-2.0     | `manifold.wasm` 541 KB (205 KB gz) + glue 82 KB (19 KB gz)   |
| `clipper2-ts`          | 2.0.1-19 | BSL-1.0        | pure TS, 123 KB min (34 KB gz)                               |
| `clipper2-wasm`        | 0.4.0    | BSL-1.0        | 214 KB WASM (81 KB gz) – compared only                       |
| `cavalier-contours-js` | 0.1.1    | MIT/Apache-2.0 | pure TS – checked only                                       |
| `three`                | 0.187.0  | MIT            | viewer only                                                  |

## Part spec

Stock 100 × 60 × 20 mm. Facing 0.5 mm; pocket 40 × 25 × 8 mm (from faced top), inside corner R4, floor fillet R2; 4 × Ø6 drills, 12 mm + 118° tip, on an 80 × 40 pattern; chamfer 1 × 45° on pocket top edge; profile around 90 × 50 R5, Ø6 tool outside, 4 tabs 8 × 3 mm at side midpoints. Every removal overshoots the stock by 1 mm.

## Timings (Apple M1 Pro, Node 26.7, tol 0.01, loft pocket; ms)

| Step              | Cold | Warm (median of 30) |
| ----------------- | ---- | ------------------- |
| WASM init         | 6–8  | –                   |
| Stock             | 1.9  | 0.03                |
| Facing            | 2.0  | 0.06                |
| Pocket (loft)     | 4.0  | 1.06                |
| Drilling          | 5.1  | 1.12                |
| Chamfer           | 1.2  | 0.51                |
| Profile with tabs | 13.4 | 3.04                |
| Final booleans    | 23.9 | 13.6                |
| Extraction        | 3.8  | 0.8                 |
| **Total**         | 55.4 | 20.3                |

Lazy vs. forced evaluation per op cost the same (20.1 vs 19.7 ms), so per-op caching is free.

## Output mesh

2 444 triangles, `status()` NoError, volume 79 415.94 mm³ vs. analytic 79 405.46 mm³ (+0.013 %; inscribed arcs → always slightly more material, the safe direction). 5 pieces (part + 4 corner offcuts). 22 zero-area and 8 tiny triangles; `simplify(0.001)` removes about half.

## Floor fillet approaches (warm; steps / triangles / pocket ms / total ms)

| tol (mm) | Loft                   | Minkowski               | Stairs                              | Loft volume error |
| -------- | ---------------------- | ----------------------- | ----------------------------------- | ----------------- |
| 0.1      | 3 / 788 / 0.4 / 9.8    | 12 / 884 / 1.6 / 10.7   | 17 / 2 028 / 12 / 24                | 0.093 %           |
| 0.01     | 8 / 2 444 / 1.1 / 20   | 32 / 2 914 / 6.8 / 30   | 158 / 34 524 / 443 / 552            | 0.013 %           |
| 0.001    | 25 / 12 132 / 7.5 / 80 | 100 / 15 432 / 87 / 200 | 1 572 / 935 420 / 42 494 / 45 198   | 0.0014 %          |

- **Loft** (own mesh: offset rings per fillet angle step, ruled bands, labelled at construction) wins on time, triangles and labels. Valid while contour radii ≥ fillet radius – the same rule a bull-nose tool imposes, so it doubles as a DFM check. The same loft builds the chamfer.
- **Minkowski** (Clipper2 inset prism ⊕ sphere) works below that limit; not timed on non-convex pockets.
- **Stairs** (slab per step) is a trap: first-order error, 45 s at 0.001 mm.

## Surface identity

Labelled meshes carry our surface index in `faceID` under an original id from `Manifold.reserveIDs`; primitives are relabelled through `getMesh`/`ofMesh`. After booleans, `runOriginalID` + `faceID` identify 31 surfaces. Checked against the analytic surfaces: all correct (e.g. floor 50/0, fillet 832/0, tab top 2/0, chamfer 108/0, drill tip 40/0); no "air" triangle survives; labels survive `simplify()`. Caveats: ids must be reserved explicitly (else −1), and auto face ids of unlabelled meshes collide, so always key by original id + face id.

## Clipper2 (offset 90 × 50 R5 by +6 minus original, 2 000×)

| Library                 | ms/op | Notes                                         |
| ----------------------- | ----- | --------------------------------------------- |
| `clipper2-ts`           | 0.089 | chosen: no init, no `.delete()`, any worker   |
| `clipper2-wasm`         | 0.065 | broken typings, `PathD.assign` throws, manual memory |
| Manifold `CrossSection` | 0.069 | no open-path offset, PolyTree or precision control |
| `cavalier-contours-js`  | 0.019 | offset only; exact area, 4 true arcs          |

Float (`*D`) functions silently default to 2 decimals (0.01 mm grid) – always pass a precision. Arcs must be flattened before every call.

## Problems and surprises

1. **Touching solids are not joined**: a union of face-touching solids stays two shells (a zero-thickness membrane sealed the stairs pocket, total volume still looked right). Removals must overlap or overshoot. Only `decompose()` revealed it.
2. **Shared boundaries make slivers**: extend adjoining removals into each other.
3. **JS mesh I/O is float32**: build labelled meshes near the origin, translate afterwards (~7.6e-6 mm error at 100 mm). The analytic model must stay the source of truth.
4. **Degenerate triangles** in output; downstream algorithms must tolerate them.
5. **WASM memory is manual**: needs an ownership/arena helper.
6. **Spec bug: the tabs hold nothing** – the 5 mm margin to the stock edge is smaller than the Ø6 tool, so the outer corners fall off; `decompose()` detects this for free.

## Open issues

Minkowski on non-convex pockets; CavalierContours in a real toolpath; memory growth in a long-lived worker; multithreaded WASM build.
