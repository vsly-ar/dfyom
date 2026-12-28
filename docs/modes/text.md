# Text feature (single-line and outline fonts)

Status: implemented, TX1 and TX2 (2026-12-14); TX3 is later (accepted 2026-12-13: the user took every recommendation; drafted 2026-12-09, from the feature research of 2026-12-09, candidate 4; decisions [TXQ1–TXQ8](#open-questions) and [those made while building](#decided-while-building)) · Candidate: [features.md § Candidate features](features.md#candidate-features) row 8 · Feature model: [features.md](features.md) (A1–A6, owned operations and shapes) · Cuts with: [engraved-patterns.md § Line operation](engraved-patterns.md#line-operation), pockets and profiles ([design.md](design.md)) · Shapes: [shapes.md](../architecture/shapes.md) · Assets: [persistence.md](../architecture/persistence.md#assets-and-references-v02) · Terms: [glossary.md](../glossary.md)

Text on any face target: signs, box lids, labels, serial numbers. A **single-line** (stroke) font is engraved on its centreline. An **outline** font is pocketed (recessed letters) or traced on its outline. The text stays editable: change the string, the font or the size and the owned geometry follows.

## Summary

- A new feature kind **`text`** ([features.md](features.md#expansion-and-owned-operations)). It owns one shape, `<id>_glyphs` (as a pattern owns `<id>_cells`, [patterns.md](patterns.md#implementation-p1)), and one cutting operation: an owned **Line** for single-line fonts, an owned **pocket** or **Line** for outline fonts.
- **Fonts:** four built-in Hershey single-line fonts, and outline fonts (TrueType/OpenType) picked from the computer or a file and copied into the project as an **asset**.
- **Layout:** cap height, letter spacing, line spacing, alignment by ink, rotation by any angle, mirror. Text on a path comes later ([TXQ5](#open-questions)).
- **Reuse:** cnc-code's text module (the user's own project; copying allowed, D103) gives fonts, font-file reading and layout. DFYOM adds the feature, its geometry as lines and arcs, and the cutting.

## Parameters

| Field                                    | Kind / values                                                                                                                | Default                                                                                           |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `on`                                     | Face target, as a pocket ([design-v0.2.md § Face targets](design-v0.2.md#face-targets-generalised-on))                       | The floor seen at its centre, else as a hole's ([DF1594](design.md#where-a-new-item-goes-df1191)) |
| `text`                                   | String, 1–500 characters; line breaks start new lines                                                                        | –                                                                                                 |
| `font`                                   | `{ kind: 'builtin', id }` (Hershey) or `{ kind: 'asset', name, path }` (an outline font in the project; `path` is its asset) | `hershey-sans`                                                                                    |
| `height`                                 | Length: the **cap height** (a capital H), what one measures on a sign                                                        | 10 mm / 3/8″                                                                                      |
| `letterSpacing`                          | Length, may be negative; added between neighbouring characters on top of advance and kerning                                 | 0                                                                                                 |
| `lineSpacing`                            | Scalar × `height`, baseline to baseline, above 0, at most 10                                                                 | 1.6                                                                                               |
| `align`                                  | `left` \| `center` \| `right`, by ink, not by advances                                                                       | `center`                                                                                          |
| `center`, `anchor`, `rotation`, `mirror` | Placement on the face, as a pocket's named shape (any angle; `mirror` for text read from the other side)                     | centre of the face, 0°, off                                                                       |
| `cut`                                    | `engrave` (single-line fonts; outline fonts: trace the outline) \| `pocket` (outline fonts only)                             | `engrave`; outline fonts `pocket`                                                                 |
| `depth`                                  | Length                                                                                                                       | 0.5 mm engrave, 1.5 mm pocket                                                                     |
| `tool`                                   | The design tool field (D16); engrave: V-bit, tapered ball, ball or flat end mill; pocket: end mill                           | automatic, as the owned operation's ([tool for letters](#tool-for-letters))                       |

The default `center` is stored as two lengths (the middle of the part's face when the text is added, not of a larger stock's), as a new pocket's.

The stored text is cleaned: line breaks become `\n`, tabs become spaces, control and zero-width characters are dropped, and letters with accents are composed (Unicode NFC), so one look has one record.

## Layout

[`font.ts`](../../src/core/text/font.ts) `layoutText` (from cnc-code, whose `docs/text.md` § Layout these rules come from; this doc owns them for DFYOM):

- **Size:** `height` is the cap height, the height of a capital H. Descenders go below the baseline, accents above the cap height. A font's cap height comes from its `OS/2` table, else from its drawn "H", else 0.7 em.
- **Lines:** the text is split at line breaks; each next baseline is `lineSpacing × height` lower.
- **Letter spacing** is added between neighbouring characters, on top of the font's advance and kerning.
- **Alignment by ink:** a line reaches from the left edge of its first drawn stroke to the right edge of its last one, whatever the font's side bearings. `align` lines those extents up; the widest line gives the text its width.
- **Missing characters** take no space and are listed (`dfm.textMissingGlyphs`). Spaces are never missing.

## Placement

The box that `anchor` and `center` refer to is the ink's width by the height from the last baseline to the first line's cap height. Descenders and accents stick out of it, so typing a "g" later does not move the letters. `rotation` and `mirror` act about the box as on a pocket's named shape. Giving a new `anchor` alone keeps the letters where they are and moves `center` to the new anchor's point; with `center` in the same edit, that point is the new anchor's place.

## Geometry

- The owned shape `<id>_glyphs` holds a **text record** instead of items: the layout numbers and, once per character used, the glyph's commands in font units. It is small, and everything the geometry needs is in the project, so a project opens, cuts and exports on a computer without the font. [`resolve.ts`](../../src/core/design/text/resolve.ts) turns it into lines and arcs.
- **Single-line glyphs** (Hershey data: flat `[x, y, …]` strokes) become open paths, one per stroke, fitted to lines and arcs by `fitPolyline` ([`fit-polyline.ts`](../../src/core/geometry/2d/fit-polyline.ts)) within the chord tolerance; a turn above 35° stays a corner. So the program has arcs where the letter is round instead of hundreds of short `G1`s. A closed letter ("O") stays one path that ends where it starts. The shape resolves as `paths` ([shapes.md](../architecture/shapes.md)), which only a Line takes.
- **Outline glyphs** are quadratic or cubic Béziers. They are fitted to biarcs as SVG import does ([`fit.ts`](../../src/core/geometry/2d/fit.ts), [research S5](../research/s5-biarc-fitting.md)), not flattened as cnc-code does, and filled by the **non-zero** rule: overlapping strokes of a letter are solid. Counters ("O", "A") are holes of the region; pockets keep them as islands.
- The owned shape is regenerated whenever a text field changes (`followFeature`, as patterns). It is read-only in the Shape Editor.
- Determinism: the same font bytes and fields give the same shape (golden tests).

### Straight stems, round letters (DF1395)

The Hershey fonts draw a round letter with a few chords and a stem with one long chord. The fit was held at the ends of the chords only, so a stem beside a curve bent: up to 0.33 mm at 10 mm height in Hershey Serif ("Y"), 0.44 mm in Script ("t"). Now the [fit's promise](reference-tools.md#how-far-a-fit-may-run-df1392) holds for letters as well: within the tolerance all along, a facet's sagitta the only slack.

- **What a facet is** (`drawn` in `fit-polyline.ts`): the rule for sections needs five vertices on one circle, which these curves do not have; with it "O" and "S" became polygons. In a letter a chord is a curve's facet when the stroke turns the same way at both its ends and it is at most twice as long as the longer chord next to it. A stroke's first or last chord goes on the curve of a facet beside it when it is at most twice as long.
- **Everything else is straight:** stems, the arm and the stem of a "Y", the middle of an "S". A curve leaves a straight stroke in its direction.
- **Saved texts** store the font's strokes, not the fitted lines and arcs, so they are drawn with the new rule when the project is opened. Where a bent stem was the edge of a line, the ink's width changes by up to 0.03 × the height, and the letters, placed by it, move by as much at most. Toolpaths are not saved, so none of an older version is left. A detached text keeps the shape it was given; the pieces of a split part keep it until the part's next edit.

### Split pieces

A part split into pieces ([split-parts.md](split-parts.md)) gives each piece the letters, or parts of letters, on its side as a plain shape: a cut through a letter has no font any more.

### Detach

**Detach** (inspector; `design.text.detach`, not an agent tool) replaces the feature by a plain named shape with the same geometry and the same operation, tool and depth, in one undo step. The shape can then be edited in the Shape Editor. A single-line text gives one shape per stroke on ordinary Lines of at most 50 paths each; a text of more than 500 strokes, or one inside Clones, is refused with the reason. An id that the feature used is not given out again.

## Cutting

| Font        | `cut`     | Owned operation                                                                                                                |
| ----------- | --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Single-line | `engrave` | Line `<id>_line` on every glyph path, constant `depth` ([engraved-patterns.md § Toolpath](engraved-patterns.md#toolpath-plan)) |
| Outline     | `pocket`  | Pocket `<id>_pocket` of the glyph region (islands = counters), floor at `depth`; pocket passes as any pocket                   |
| Outline     | `engrave` | Line `<id>_line` on the glyph outlines (an outline trace, not a V-carve)                                                       |

- **V-carving** outline letters needs the V-carve operation of [engraved-patterns.md](engraved-patterns.md) E5 (medial axis, later); until then `cut: 'vcarve'` does not exist.
- **Raised letters** (pocket the area around the text) are a pocket with the glyph region as islands: later, [TXQ6](#open-questions).
- Plan: the owned operations take the usual passes (`engrave`, or pocket `clear` + `walls`, [proposal-plan-workbench.md § Pass types](../plans/proposal-plan-workbench.md#pass-types)). Labels read "Text 1 · engrave"; the operation's comment in the program adds the first line of the text: `(Text 1 - engrave: Oak & Ash)`.
- **The comment can never change the program** ([`commentText`](../../src/core/text/font.ts)): at most 24 characters, printable ASCII only; parentheses, semicolons, `%`, line breaks and the GRBL real-time characters (`!`, `~`, `?`, `$`) are left out, accents are dropped from their letters. A text with nothing left adds nothing.

### Tool for letters

A letter has sharp inside corners that no end mill cuts; they keep the tool's radius. So a text's pocket is the one pocket whose corners do not stop a tool from fitting and give no finding each. A tool fits when it leaves at most 10 % of the letters' area uncut, corners not counted (fit rule `letters`, [`tool-fit.ts`](../../src/core/geometry/tool-fit.ts)). The automatic choice takes the widest one that leaves nothing, else the widest that fits; `dfm.restMaterial` then says where strokes stay uncut.

## Checks (DFM)

| Rule                           | When                                                                                                                                                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dfm.textMissingGlyphs`        | Characters the font does not have (they take no space); the finding lists up to ten                                                                                                                                                         |
| `dfm.textFont`                 | An asset font that cannot be read; the feature keeps its last letters and the finding says why                                                                                                                                              |
| `dfm.textNarrow`               | Engrave: the groove at `depth` (a V-bit: 2 · depth · tan(θ/2)) is wider than the space between a letter's strokes, so the letter fills in. Letters and digits only; neighbouring letters are compared only when `letterSpacing` is negative |
| `dfm.toolUnfit`                | Pocket: the tool leaves more than 10 % of the letters uncut ([tool for letters](#tool-for-letters)); no finding per inside corner                                                                                                           |
| existing face and stock checks | As any pocket or Line (`on`, outside the face, depth past the stock)                                                                                                                                                                        |

`dfm.textNarrow` takes, per letter, the median distance to the nearer side: the strokes of any "A" meet at its top, so the smallest distance would warn about every text.

## Reading font files

A font file is untrusted input ([`sfnt.ts`](../../src/core/text/sfnt.ts), [`outline-font.ts`](../../src/core/text/outline-font.ts)).

- **Which files:** an agent's or the user's `{ file }` follows the rules of every importing command: an absolute path, ending in `.ttf`, `.otf`, `.ttc` or `.otc`. The picker's **Font file…** gives one through the native dialog. An installed font is named by the id the list gave (`installed:<family>/<style>`); the main process looks the id up and never takes a path for it. The list ([`fonts.ts`](../../src/main/fonts.ts)) holds regular files (no links) in the system's font folders only, read at most once a minute.
- **Where:** the import worker parses the file (`text.readFont`, 15 s at most, [workers.md](../architecture/workers.md)), never the main process. A file that is damaged, too large or no font is refused at the `font` field, and nothing changes.
- **Stored:** the face used is written as one `.ttf`/`.otf` asset, so a collection (`.ttc`) does not bring its other faces. Two texts in one font share it.
- **Later edits** read the project's own asset. When that fails, the feature keeps its last letters and says so (`dfm.textFont`); fields that need no new glyphs still work.

## Limits

500 characters a text; 64 MB a font file; 2,000 commands a glyph and 20,000 a text; 60,000 lines and arcs a shape. Past one of them the edit is refused at its field.

Typing stays live in a text of 500 characters. Measured on the development Mac for one more letter (2026-12-14): the command 50 ms in a single-line font, 60 ms in Arial and 130 ms in Georgia as a pocket; in the app about 150 ms from key to key, with the outline following. Only the latest text waits while one is being computed. Two things made that possible: the live outline is one line object, not one per stroke, and `dfm.lineMerge` buckets its samples under number keys.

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
| `src/core/text/sfnt.ts`              | Copied and hardened: faces of a collection, `withReadableCmap` (macOS fonts that opentype.js misreads), bounds checks on every offset                                                          |
| `src/main/fonts.ts`                  | Copy into `src/main`: the installed-font list (macOS and Linux folders), cached for a minute                                                                                                   |
| `src/core/text/source.ts`            | Not copied: tied to cnc-code's helpers; the feature's parameters replace it                                                                                                                    |
| Tests `font.test.ts`, `sfnt.test.ts` | Copy with the code                                                                                                                                                                             |

`src/core` stays headless: font bytes come in as an argument; reading system fonts stays in main.

## Agent API

- **`design.text.set`**: one folded tool, as `design.joint.set`: without `featureId` it adds (then `text` is required), with it it updates; parameters [above](#parameters). `font` takes a font id or `{ file, face? }`. Its listed schema is short (some args without a type) and the primer says what each takes, so that `tools/list` grows by 0.6 K at most; `dfyom://schema/design.text.set` and code mode's types have everything.
- **`design.text.fonts`** `{ query?, limit? }`: the built-in fonts, the project's, and on the app host the installed ones, each with the id `font` takes; read-only. Callable but not in `tools/list`; the primer names it.

## UI

**Add › Text** puts "Text" in the middle of the face and selects it. The inspector ([`TextInspector.tsx`](../../src/renderer/src/modes/design/TextInspector.tsx)):

- **Text box** (several lines). Every change is sent while typing and the 3D view follows; everything typed from focus to blur is one undo step; Escape puts back the text it was entered with. An empty box is not sent. A change from elsewhere (undo, an agent) shows at once.
- **Font** opens the picker: a search field and the groups Built-in, In this project and Installed, a Single-line badge, a sample in the font itself, and **Font file…**. The (i) says not to share a project that holds a commercial font.
- **Layout** (height, letter spacing, line spacing, align), **Placement** (as a pocket's; rotation and mirror under More), **Cut** (Engrave or Pocket, depth, tool). Pocket is disabled for a single-line font and says why on hover.
- The navigator's row shows the first line of the text.

## Decided while building

| Question                           | Decision and reason                                                                                                                    |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Glyphs as shape items, or a record | A record in the owned shape: 500 letters as items would be thousands of quantities, and typing would be slow                           |
| `add` and `update`, or one tool    | One `design.text.set`: two listed tools and the font list cost 2.6 K of `tools/list`, against the 0.6 K allowed                        |
| Box the anchor uses                | Cap height and baselines, not the ink, so letters stay put while typing                                                                |
| Corners of pocketed letters        | No finding per corner and no limit on the tool: nearly every font has sharp corners, so before this no tool was ever chosen for a text |
| An installed font                  | Copied into the project when picked, as a font file is; the file on the computer is not read again                                     |

## Testing

- [`src/core/text/`](../../src/core/text/): fonts, layout, the reader against 1,500 damaged files, the comment; [`src/core/design/text/`](../../src/core/design/text/): the commands, golden shapes, findings, Detach, split pieces, 500 characters.
- [`src/core/plan/text.test.ts`](../../src/core/plan/text.test.ts): reads the program's text alone. An engraving stays on the strokes at its depth, all of them; a pocket stays inside the letters and leaves the counters standing; hostile texts change no program line.
- [`text-fonts.test.ts`](../../src/main/host/text-fonts.test.ts): a project with a font opens and is edited on a host without it. [`fonts.test.ts`](../../src/main/fonts.test.ts): the installed list.
- [`TextInspector.test.tsx`](../../src/renderer/src/modes/design/TextInspector.test.tsx) and the e2e [`text.e2e.ts`](../../e2e/text.e2e.ts).
- Tests build their own outline font ([`font.fixture.ts`](../../src/core/text/font.fixture.ts)), so they need none installed.

## Builds on

- Feature framework and owned shapes: [`feature.ts`](../../src/core/design/feature.ts), [`feature-commands.ts`](../../src/core/design/feature-commands.ts), patterns' owned `<id>_cells`.
- Line operation and engraving: [`src/core/design/engraving/`](../../src/core/design/engraving/), `line` operations ([engraved-patterns.md](engraved-patterns.md)).
- Arc fitting: `fit-polyline.ts`, `geometry/2d/fit.ts`; assets: [persistence.md](../architecture/persistence.md#assets-and-references-v02).

## Slices and effort

Overall **M** (≈ 3 slices).

| Slice | Scope                                                                                                                             | Effort |
| ----- | --------------------------------------------------------------------------------------------------------------------------------- | ------ |
| TX1 ✓ | Copy cnc-code text core + Hershey data and notice; `text` feature with single-line fonts, engrave only; DFM; agent API; inspector | S–M    |
| TX2 ✓ | Outline fonts: installed list (main), import as asset, biarc glyphs, `pocket` and outline `engrave`                               | M      |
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
