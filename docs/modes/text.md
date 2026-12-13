# Text feature (single-line and outline fonts)

Status: accepted (2026-12-13: the user took every recommendation; drafted 2026-12-09, from the feature research of 2026-12-09, candidate 4; not built yet; decisions [TXQ1–TXQ8](#open-questions)) · Candidate: [features.md § Candidate features](features.md#candidate-features) row 8 · Feature model: [features.md](features.md) (A1–A6, owned operations and shapes) · Cuts with: [engraved-patterns.md § Line operation](engraved-patterns.md#line-operation), pockets and profiles ([design.md](design.md)) · Shapes: [shapes.md](../architecture/shapes.md) · Assets: [persistence.md](../architecture/persistence.md#assets-and-references-v02) · Terms: [glossary.md](../glossary.md)

Text on any face target: signs, box lids, labels, serial numbers. A **single-line** (stroke) font is engraved on its centreline. An **outline** font is pocketed (recessed letters) or traced on its outline. The text stays editable: change the string, the font or the size and the owned geometry follows.

## Summary

- A new feature kind **`text`** ([features.md](features.md#expansion-and-owned-operations)). It owns one shape, `<id>_glyphs` (as a pattern owns `<id>_cells`, [patterns.md](patterns.md#implementation-p1)), and one cutting operation: an owned **Line** for single-line fonts, an owned **pocket** or **Line** for outline fonts.
- **Fonts:** four built-in Hershey single-line fonts, and outline fonts (TrueType/OpenType) picked from the computer or a file and copied into the project as an **asset**.
- **Layout:** cap height, letter spacing, line spacing, alignment by ink, rotation by any angle, mirror. Text on a path comes later ([TXQ5](#open-questions)).
- **Reuse:** cnc-code's text module (the user's own project; copying allowed, D103) gives fonts, font-file reading and layout. DFYOM adds the feature, its geometry as lines and arcs, and the cutting.

## Parameters

| Field                                    | Kind / values                                                                                            | Default                                              |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `on`                                     | Face target, as a pocket ([design-v0.2.md § Face targets](design-v0.2.md#face-targets-generalised-on))   | `stock.top`                                          |
| `text`                                   | String, 1–500 characters; line breaks start new lines                                                    | –                                                    |
| `font`                                   | `{ kind: 'builtin', id }` (Hershey) or `{ kind: 'asset', name }` (an outline font in the project)        | `hershey-sans`                                       |
| `height`                                 | Length: the **cap height** (a capital H), what one measures on a sign                                    | 10 mm / 3/8″                                         |
| `letterSpacing`                          | Length, may be negative; added between neighbouring characters on top of advance and kerning             | 0                                                    |
| `lineSpacing`                            | Scalar × `height`, baseline to baseline                                                                  | 1.6                                                  |
| `align`                                  | `left` \| `center` \| `right`, by ink, not by advances                                                   | `center`                                             |
| `center`, `anchor`, `rotation`, `mirror` | Placement on the face, as a pocket's named shape (any angle; `mirror` for text read from the other side) | centre of the face, 0°, off                          |
| `cut`                                    | `engrave` (single-line fonts; outline fonts: trace the outline) \| `pocket` (outline fonts only)         | `engrave`; outline fonts `pocket`                    |
| `depth`                                  | Length                                                                                                   | 0.5 mm engrave, 1.5 mm pocket                        |
| `tool`                                   | The design tool field (D16); engrave: V-bit, tapered ball, ball or flat end mill; pocket: end mill       | V-bit for engrave, else the narrowest flat that fits |

Layout rules (size by cap height, lines, letter spacing, alignment by ink, missing characters) are cnc-code's, adopted as they are: cnc-code's `docs/text.md` § Layout is the source until the copy lands; then this doc owns them.

## Geometry

- **Single-line glyphs** are open polylines in font units (Hershey data: flat `[x, y, …]` strokes). They become **open path items** of `<id>_glyphs`, fitted to lines and arcs by `fitPolyline` ([`src/core/geometry/2d/fit-polyline.ts`](../../src/core/geometry/2d/fit-polyline.ts)) within the chord tolerance, so the program has arcs where the letter is round instead of hundreds of short `G1`s. A closed letter ("O") stays one path that ends where it starts.
- **Outline glyphs** are quadratic or cubic Béziers. They are fitted to biarcs as SVG import does ([`src/core/geometry/2d/fit.ts`](../../src/core/geometry/2d/fit.ts), [research S5](../research/s5-biarc-fitting.md)), not flattened as cnc-code does, and filled by the **non-zero** rule (an overlapping stroke of a letter is still solid). Counters ("O", "A") are holes of the region; pockets keep them as islands.
- The owned shape is regenerated whenever a text field changes (`followFeature`, as patterns). It is read-only in the Shape Editor; **Detach** turns it into a plain named shape the user may edit ([split-parts.md](split-parts.md#implementation-4d) has the pattern).
- Determinism: the same font bytes and fields give the same shape (golden tests).

## Cutting

| Font        | `cut`     | Owned operation                                                                                                                |
| ----------- | --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Single-line | `engrave` | Line `<id>_line` on every glyph path, constant `depth` ([engraved-patterns.md § Toolpath](engraved-patterns.md#toolpath-plan)) |
| Outline     | `pocket`  | Pocket `<id>_pocket` of the glyph region (islands = counters), floor at `depth`; pocket passes as any pocket                   |
| Outline     | `engrave` | Line `<id>_line` on the glyph outlines (an outline trace, not a V-carve)                                                       |

- **V-carving** outline letters needs the V-carve operation of [engraved-patterns.md](engraved-patterns.md) E5 (medial axis, later); until then `cut: 'vcarve'` does not exist.
- **Raised letters** (pocket the area around the text) are a pocket with the glyph region as islands: later, [TXQ6](#open-questions).
- Plan: the owned operations take the usual passes (`engrave`, or pocket `clear` + `walls`, [proposal-plan-workbench.md § Pass types](../plans/proposal-plan-workbench.md#pass-types)). Labels read "Text 1 · engrave"; gCode comments carry the first line of the text, ASCII only, at most 24 characters (cnc-code's `firstLine`).

## Checks (DFM)

| Rule                                    | When                                                                                                                                    |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `dfm.textMissingGlyphs`                 | Characters the font does not have (they take no space); the finding lists them                                                          |
| `dfm.textFont`                          | An asset font that cannot be read; the feature keeps its last shape and the finding says why                                            |
| `dfm.textNarrow`                        | Engrave: the groove width at `depth` (a V-bit: 2 · depth · tan(θ/2)) is wider than the smallest gap between strokes, so letters fill in |
| existing `dfm.toolUnfit`, corner checks | Pocket: a counter or a stroke narrower than the tool                                                                                    |
| existing face and stock checks          | As any pocket or Line (`on`, outside the face, depth past the stock)                                                                    |

## Fonts and licences

The project is GPL-3.0-or-later ([LICENSE](../../LICENSE)).

| Source                                                                                          | Licence                                                                                                     | Compatible | Condition                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hershey font data (`fonts.json`)                                                                | Hershey distribution notice (Dr. A. V. Hershey, NBS 1967; format by James Hurt): any use, commercial or not | yes        | The acknowledgement travels with the data (the JSON `notice` field, kept on regeneration) and goes into `THIRD_PARTY_NOTICES.txt` ([packaging.md](../conventions/packaging.md#third-party-notices)); the data may not be redistributed in the NTIS format (we never do) |
| `hersheytext` 2.0.0 (SVG source, build script input)                                            | MIT (JSON data public domain)                                                                               | yes        | Dev dependency only; the generated JSON ships                                                                                                                                                                                                                           |
| `opentype.js` 2.0.0 (outline parser)                                                            | MIT                                                                                                         | yes        | Runtime dependency; listed in the notices automatically                                                                                                                                                                                                                 |
| cnc-code `src/core/text/{font,sfnt}.ts`, `scripts/build-hershey-fonts.mjs`, `src/main/fonts.ts` | The user's own project; copying allowed (D103)                                                              | yes        | Each copied file's header names its cnc-code origin                                                                                                                                                                                                                     |
| User fonts (system or file)                                                                     | The font's own licence                                                                                      | n/a        | Copied into the project for the owner's use, like a document embedding a font; the font picker says not to share a project that holds a commercial font                                                                                                                 |

Only Dr. Hershey's own designs ship (Sans, Sans Bold, Serif, Script); the newer EMS fonts in `hersheytext` stay out (their licences differ). Bundling an outline font (SIL OFL, compatible as a separate work) is [TXQ3](#open-questions).

## Reuse from cnc-code

Location: the sibling repository `cnc-code` (next to this one; D103). Its rules: `docs/text.md`.

| cnc-code file                        | Use in DFYOM                                                                                                                                                                                   |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/text/hershey/fonts.json`   | Copy as is (≈ 300 KB, four fonts, `notice`)                                                                                                                                                    |
| `scripts/build-hershey-fonts.mjs`    | Copy; `hersheytext` as a dev dependency                                                                                                                                                        |
| `src/core/text/font.ts`              | Copy and adapt: `FontRef`, `loadFont`, `layoutText`; swap its geometry types and `ProjectAsset` for DFYOM's; return Béziers for outline fonts (DFYOM fits arcs) instead of flattened polylines |
| `src/core/text/sfnt.ts`              | Copy as is: faces of a collection, `withReadableCmap` (macOS fonts that opentype.js misreads)                                                                                                  |
| `src/main/fonts.ts`                  | Copy into `src/main`: the installed-font list (macOS and Linux folders), cached per run                                                                                                        |
| `src/core/text/source.ts`            | Not copied: tied to cnc-code's helpers; the feature's parameters replace it                                                                                                                    |
| Tests `font.test.ts`, `sfnt.test.ts` | Copy with the code                                                                                                                                                                             |

`src/core` stays headless: font bytes come in as an argument; reading system fonts stays in main.

## Agent API

`design.text.add` / `design.text.update` (parameters above, sketches as other features), `design.text.fonts` (read: built-in and project fonts; on the app host also installed families). An agent imports a font file by path into the project (`design.text.add { font: { file } }` copies it as an asset). Budget ≤ 0.6 K of `tools/list`.

## UI (sketch)

Add menu › Text. Inspector: the text box (multi-line), font picker (built-in first, then project fonts, then installed; a single-line badge), height, spacing, align segmented control, placement, Cut (Engrave | Pocket; Pocket disabled for single-line fonts with its reason in the tooltip), depth, tool. The viewport previews the glyphs on the face while typing.

## Builds on

- Feature framework and owned shapes: [`feature.ts`](../../src/core/design/feature.ts), [`feature-commands.ts`](../../src/core/design/feature-commands.ts), patterns' owned `<id>_cells`.
- Line operation and engraving: [`src/core/design/engraving/`](../../src/core/design/engraving/), `line` operations ([engraved-patterns.md](engraved-patterns.md)).
- Arc fitting: `fit-polyline.ts`, `geometry/2d/fit.ts`; assets: [persistence.md](../architecture/persistence.md#assets-and-references-v02).

## Slices and effort

Overall **M** (≈ 3 slices).

| Slice | Scope                                                                                                                             | Effort |
| ----- | --------------------------------------------------------------------------------------------------------------------------------- | ------ |
| TX1   | Copy cnc-code text core + Hershey data and notice; `text` feature with single-line fonts, engrave only; DFM; agent API; inspector | S–M    |
| TX2   | Outline fonts: installed list (main), import as asset, biarc glyphs, `pocket` and outline `engrave`                               | M      |
| TX3   | Later: text on a path (arc or shape), raised letters, V-carve once E5 exists                                                      | M      |

## Open questions

Answered 2026-12-13: the user took the recommendation of every row.

| Id   | Question                                                 | Options                                                                                | Recommendation                                                                                  |
| ---- | -------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| TXQ1 | A feature that owns operations, or a Line/pocket option? | (a) `text` feature; (b) a "text" geometry source on Line and pocket                    | **(a):** one object to edit (string, font, size), the same model as patterns and holes          |
| TXQ2 | Which built-in fonts                                     | (a) the four Hershey designs; (b) also the EMS single-line fonts                       | **(a):** clear licence; EMS later after a licence check per font                                |
| TXQ3 | Bundle an outline font?                                  | (a) none, system fonts only; (b) one SIL OFL font (e.g. a sans)                        | **(a) for TX2**, (b) if the user wants projects that open the same everywhere without the asset |
| TXQ4 | Engrave depth model                                      | (a) constant depth; (b) levels per glyph (engraved-patterns' levels)                   | **(a):** levels add nothing for letters                                                         |
| TXQ5 | Text on a path                                           | (a) later (TX3); (b) in TX1 on arcs only                                               | **(a):** straight lines cover signs and labels                                                  |
| TXQ6 | Raised letters                                           | (a) later; (b) in TX2 as `cut: 'raised'` (pocket a margin around the text)             | **(a)**, then (b) when the user asks                                                            |
| TXQ7 | Serial numbers on Clones (text per instance, "#1…#n")    | (a) later; (b) a `{n}` token in the string expanded per clone                          | **(a):** needs per-instance owned shapes; note it for Clones v2                                 |
| TXQ8 | Glyph geometry precision                                 | (a) arcs fitted within the 0.01 mm chord tolerance; (b) cnc-code's flattened polylines | **(a):** fewer lines in the program, same as SVG import                                         |
