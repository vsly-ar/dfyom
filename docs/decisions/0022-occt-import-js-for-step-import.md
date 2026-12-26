# 0022 – occt-import-js for STEP, at import time only

Status: accepted · Date: 2026-11-30 · Spec: [import.md § STEP import](../modes/import.md#step-import), [plans/v0.6-import.md](../plans/archive/v0.6-import.md) (IM0, IM6) · Decisions: IQ3, IQ4 of the v0.6 plan, accepted by the developer on 2026-11-30 · Research: [research/2026-11-30-dxf-step-import.md § Libraries](../research/2026-11-30-dxf-step-import.md#step)

## Context

The user gets parts as STEP (AP203/214/242 B-rep solids). DFYOM keeps no B-rep kernel ([ADR 0007](0007-layered-geometry-without-brep-kernel.md): "STEP import later requires a separate converter, e.g. OpenCascade run only at import time"); its reference tools work on triangle meshes ([reference-tools.md](../modes/reference-tools.md)). STEP needs NURBS evaluation, trimming and tessellation, which only a CAD kernel does well.

Options (measured in the research spike):

1. **`occt-import-js` 0.0.23**: OCCT compiled to WASM with a small API (`ReadStepFile` → meshes per solid with B-rep face ranges, names, unit conversion). LGPL-2.1 wrapper, OCCT LGPL-2.1 with the OCCT exception. 7.6 MB `.wasm` + 97 KB glue. Read every example file in 0.25–2.2 s.
2. **opencascade.js / replicad-opencascadejs**: the full kernel (exact face types, booleans), 48–67 MB, the former stale since 2023.
3. **Own STEP reader**: rejected; the entity breadth and the tessellation are the hard part.

## Decision

Option 1, with these rules:

- **Import time only.** A dedicated **`import` worker lane** ([workers.md](../architecture/workers.md#lanes-and-pool)) runs the task `step.import`: it loads the module with the bytes the host sends in `init`, reads the file, returns a mesh per body and the worker is **terminated as soon as its queue is empty**, so the WASM heap (hundreds of MB for a large file) goes back to the system. Nothing else in DFYOM touches OCCT; the project stores the STEP file and binary STL meshes derived from it, so every mesh reader keeps working unchanged and no project ever needs the library to open.
- **Unmodified and replaceable:** the npm package's `dist/occt-import-js.js` and `.wasm` ship as they are in the asar (`MAIN_EXTERNALS`, only `dist/` and the licence; [packaging.md](../conventions/packaging.md#what-goes-in)), read with `fs` like `manifold.wasm`; a user can swap the file (LGPL-2.1 § 6). The licence texts of the wrapper and of OCCT go into the [third-party notices](../conventions/packaging.md#third-party-notices); the package's bare `LGPL-2.1` is read as `LGPL-2.1-only`, which is compatible with GPL-3.0-or-later (LGPL-2.1 § 3) ([ADR 0014](0014-gpl-3-or-later-license.md)).
- **Limits:** file 200 MB, 2 M triangles per import, 120 s ([import.md § Conversion](../modes/import.md#conversion)).

## Consequences

- The packaged app grows by the measured size in [import.md § Conversion](../modes/import.md#conversion) (≈ 7.7 MB, the size of a second Manifold), accepted with IQ4. **Measured 2026-11-30** (`npm run package`, mac-arm64): 7.64 MB in `app.asar` (the `dist/` wasm 7.60 MB, glue, licences) plus a 0.13 MB lazy renderer chunk of the glue that the renderer bundle carries but never loads (the renderer imports the command module that names the task); the asar is 47.1 MB, the app 317 MB. The built worker chunk converts the tray (`node.test.ts`, production chunk).
- Exact face types (plane, cylinder, B-spline) are not available: recognition works on the mesh and the B-rep face ranges ([import.md § Recognition](../modes/import.md#recognition-from-a-model-to-operations)). If exact types are ever needed, replicad-opencascadejs is the fallback (a new decision).
- IGES and BREP files are readable by the same module; they stay untested until a user needs them.
