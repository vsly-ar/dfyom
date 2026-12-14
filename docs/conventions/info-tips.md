# Info (i): plain and active

Status: accepted by delegation (D101, 2026-12-05; the user may veto; hardening [DF228](../plans/hardening.md#intake-user-feedback-goes-here), user TG #672, #673, #677; [run-layout.md § Questions](../modes/run-layout.md#questions-for-the-user) OQ3 resolved (a), revised in RL6: a neutral glyph with a short accent underline); implemented in Run: the plain (i) in RL4, the active (i) and its first views in RL5 ([run-layout.md § Implementation (RL5)](../modes/run-layout.md#implementation-rl5)), its glyph, view fit and scope in RL6 ([§ Implementation (RL6)](../modes/run-layout.md#implementation-rl6)); other areas RL10 · Help tips (what an (i) says, term links, More ›): [§ Help tips](#help-tips-df229), from [proposal-help-tips.md](../plans/proposal-help-tips.md) (accepted 2026-12-06, DF229; the kit in HL1, the Help window in HL1b) · Rule it serves: [ui.md § Labels, not sentences](ui.md#labels-not-sentences-df228) · Field tips today: [inspector-layout.md § Info tips (DF105)](inspector-layout.md#info-tips-df105) · First use: [run-layout.md § 4](../modes/run-layout.md#4-labels-not-sentences) · Provenance: adopted from the author's cnc-code project (`docs/active-info.md`, `docs/ui-kit.md` § "Short on screen, full text behind (i)", `src/ui/Info.tsx`, `src/ui/infoSlot.tsx`, `src/ui/infoChoice.ts`, `src/ui/form.tsx` `FieldGroup`, `src/ui/explain/`, `src/cnc-ui/`)

The user's request (TG #677, 2026-12-05), verbatim: "and please take a look at the rich active tooltip system in the cnc-code project aimed to make learning cnc easier. Let's adopt it too, maybe even copy".

Panels show short labels; the explanation sits one hover away behind an (i). Some (i) are **active**: they also open something that makes the value easier to understand, such as a drawing from real data, a chart, a short animation, a calculator, presets, or a highlight in the 3D view. This is how DFYOM teaches CNC without sentences on screen ([principles.md §5](../principles.md#5-user-friendly-beginner-friendly-highly-graphical)).

## Plain (i)

- **Look:** the `info` icon, `--icon-md`, `--text-muted`, `--text` on hover; a 24 × 24 px hit area; no box. It sits after a section or group title, a read-out, a chip or a field label.
- **Behaviour:** hovering or focusing it shows its text in the shared `Tooltip` (inverted surface, at most 32 ch per line, side `top`). A click does nothing more. The text is one to three sentences: what the thing is, why you would change it, and an example with real numbers ("Plate 10 mm: Z0 is 10 mm below where the bit touches it").
- **Keyboard:** a section's or read-out's (i) is a Tab stop (`role="button"`, named "About Homing"). Its text is reachable no other way, as in cnc-code. A **field's** plain (i) keeps DF105: not a Tab stop, its text in the field's `aria-describedby`, shown when the field gets keyboard focus. Tab still goes field to field (DF9).
- **Screen readers:** the text is the (i)'s accessible description. Where it matters for safety or explains a disabled control, it is also the control's description (a hidden span), so it is read without reaching the (i) ([run-layout.md § 4.3](../modes/run-layout.md#43-blocking-reasons-and-errors)).
- **Column headings and terms:** a wide table's heading and a `Term` show the same tooltip on hover or focus, without an icon (cnc-code's `ColumnHeading`; DFYOM's `Term` already does this).

## Active (i)

- **Look:** the same neutral glyph as the plain (i) (grey at rest, `--text` on hover, [ui.md § Icons](ui.md#icons)) with one sparse accent: a short `--accent-icon` underline under its ring, so clickable (i) are told apart at a glance. While its view is open or its `show` is on, the underline widens and the glyph sits on a neutral `--bg-active` plate. Never amber-filled and no amber "i": next to a chip it read as a "!" warning (RL6, revising OQ3 (a)). An (i) with several views has a tiny neutral mark in its corner.
- **Behaviour:** hover and focus show the text, as on a plain (i). A **click**, `Enter` or `Space` opens its default view; again closes it. `Escape` closes it with the focus on the (i) or in the view, and the focus returns to the (i). While a job streams, Escape stays feed hold ([ui.md decision 11](ui.md#decisions)): the view's Escape handler stops the event only when a view is open and no job streams. Otherwise the view closes and feed hold acts.
- **Inline views** open in the nearest **`InfoSlot`**, a full-width space at the top of the section, group or field row the (i) belongs to, pushing the rows below down. A section's (i) opens under its title; a field's opens above its row; a panel row's (i) that is not a form field (a label line, a slider row) opens under its row, so the (i) stays under the pointer; an (i) outside these (a read-out, a chip) opens a card under the icon. Several views may be open at once. Open views are not saved; they close when the selection or mode changes or the dialog closes (the selection is the `InfoScope` around them: Run's plan and setup). A view in a short scrolling panel (the dock) scales its drawing to the panel's height, down to 80 px; below that the panel scrolls.
- **Several views:** right-click, `Shift+F10` or the Menu key on the (i) lists them (DFYOM's `ContextMenu`); the one picked opens and becomes that (i)'s default. Defaults are remembered app-wide by the (i)'s `id` in the settings (`infoChoices`, [ui.md § Settings](ui.md#settings)); a remembered view that no longer exists falls back to the first (`resolveView`); choosing the first forgets the entry (`chooseView`). An open view's header has its label, a `…` for the other views, and Close.
- **Field (i) (v0.7 PW16):** a form field's (i) with views (`Field`'s `views`, Plan's pass fields) is a button and a Tab stop, unlike DF105's plain field (i); the control stays named by its label alone (`aria-labelledby`) and the views open in the field's own slot above its row. A field group's (i) with views (`InspectorGroup`'s `views`) opens under the group's title ([proposal-plan-workbench.md § Implementation (PW16)](../plans/proposal-plan-workbench.md#implementation-pw16)).
- **Messages never move controls (DF34):** a view opens only on the user's click, and that click is the only thing that pushes rows down.

### View kinds

| Kind        | Shows                                                                                                            | Opens       |
| ----------- | ---------------------------------------------------------------------------------------------------------------- | ----------- |
| `diagram`   | a fixed schematic with the dimension highlighted                                                                 | inline      |
| `sketch`    | a drawing from the **current value and real project data** (tool, stock, machine), redrawn as the value changes  | inline      |
| `chart`     | real data with the current value marked and the recommended band                                                 | inline      |
| `anim`      | a short loop of a motion (homing cycle, probe cycle, ramp)                                                       | inline      |
| `compare`   | one small picture per option, the current one highlighted; a click picks it                                      | inline      |
| `calc`      | works the value out from other inputs; "Use" writes it back                                                      | dialog      |
| `presets`   | named presets for one value or a group                                                                           | dialog      |
| `show`      | toggles a highlight in the **3D view** (the homing corner, the touch-off spot, the tool setter, the safe height) | viewport    |
| `reference` | opens the Help window at an article (a Plan pass type's, PW16)                                                   | Help window |

A new kind goes into this table first, never as a one-off. The `reference` card of the first drafts (a longer text in a popover) is replaced by the [Help window](ui.md#help-window-df229): a help tip's **More ›** and its term links open the article there ([§ Help tips](#help-tips-df229)).

- **Real data only:** sketches and charts call the same core functions that make the toolpaths and the gCode (`src/core`), never a copy of a formula, so a picture cannot disagree with the program. A formula that exists only in a doc gets a tested core function first.
- **`show`** only where the 3D view is visible (side panels, the dock; not under a modal dialog). One highlight at a time per window; the (i) reads `aria-pressed`. It draws through the mode's scene (`RunScene`, `PlanScene`), not a DOM overlay. **Planned (v0.7 PW9/PW16):** in Plan's operation workbench `show` targets **the mode's canvas**, so it may also highlight on the 2D drawing (SVG) when that is the shown view ([proposal-plan-workbench.md § Learning layer](../plans/proposal-plan-workbench.md#learning-layer)).
- Inline SVG for drawings, charts and animations; no chart or animation library.
- **Group (i):** fields that one preset fills together are wrapped in a `FieldGroup`: a thin amber bracket on their left and the group's active (i) at its first row, opening the group's `presets` (cnc-code's `FieldGroup`). Each field keeps its own (i).

### Accessibility

- An active (i) is a real `button`, named like the plain one, with `aria-expanded` (inline view) or `aria-pressed` (`show`), `aria-haspopup="menu"` with several views, and its hover text as its description.
- An inline view is a `group` labelled by the view's label ("Homing cycle"), described by the (i)'s text. **Every drawing, chart and animation has a text alternative with the numbers it draws** ("Pull-off 1 mm; seek 500 mm/min; feed 25 mm/min").
- Animations play three loops, then stop on their last frame with a play button. Under reduced motion (OS or app setting, `useReducedMotion`) they start stopped on a still frame.
- axe in each view's renderer test; the keyboard path (open, menu, pick, Escape) tested per (i) kind.

### Motion

An inline view folds open (`--motion-base`, `--ease-emphasized`, height and fade) and folds closed (`--motion-fast`, `--ease-exit`), as `InspectorGroup`'s accordion does. A `show` highlight pulses once (`--motion-emphasis`) when it turns on. Reduced motion: instant.

## Help tips (DF229)

What an (i) **says** (the mechanics above stay): a compact tip in standard terms with links into the [Help window](ui.md#help-window-df229), which holds the plain-language explanation. From [proposal-help-tips.md § 2](../plans/proposal-help-tips.md#2-the-new-system-one-help-tip-model-for-the-whole-app) (accepted 2026-12-06; the user decided HLQ1, HLQ2 and HLQ4). Areas convert one by one ([slices](../plans/proposal-help-tips.md#4-slices)); a plain string stays a valid `info` meanwhile.

### Three kinds of help

| Kind                   | On                                                  | Says                                                                                                                                                                                                                                                                                                                |
| ---------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Control tooltip**    | buttons, icon buttons, toggles, chips               | name and shortcut ("Home all · ⌘H"), one short line only where the action is not obvious (`Tooltip`'s `line`, under the name, no full stop, DF229 HL4), a disabled control's short reason; never a native `title` on a button (`native-title.test.ts`) ([ui.md § Copy and terminology](ui.md#copy-and-terminology)) |
| **Help tip (the (i))** | fields, groups, read-outs, status chips             | compact: what it does in DFYOM, what changes, typical values with units, the GRBL `$N`, **More ›**                                                                                                                                                                                                                  |
| **Help article**       | the Help window only (tips, term links, `F1`, menu) | the plain-language explanation: what it is, how it works on a hobby machine, how to choose it, pitfalls                                                                                                                                                                                                             |

### Anatomy

A help tip is structured data (`HelpTip`, `src/renderer/src/ui/info/help-tip.ts`), not a free string, so every tip is laid out and checked alike:

| Part      | Holds                                                                                                                               | Shown as                          |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `what`    | one compact sentence: what it does in DFYOM; never starts with the label's words                                                    | first paragraph                   |
| `why`     | optional short clause: what changes when it changes                                                                                 | same paragraph, after `what`      |
| `drawing` | optional small line drawing with captions, only where a picture says it shorter (a dogbone beside a T-bone; `TipDrawing.tsx`)       | under the text                    |
| `typical` | usual values with units from hobby machines (a 3020-class and a Shapeoko-class router): "1500–3000 mm/min (3020) · 5000 (Shapeoko)" | muted line "Typical"              |
| `unset`   | what empty means, with the value it takes ("1 mm, GRBL's default"); replaces every "Optional: …"                                    | muted line "Unset"                |
| `grbl`    | the GRBL setting numbers it mirrors                                                                                                 | muted line "GRBL" with `$N` chips |
| `more`    | the field's own help article (and anchor)                                                                                           | **More ›**, opens the Help window |

- **Width:** a tip with `typical`, `unset` or `grbl` is **rich**, at most 44 ch per line; a one-line tip stays 32 ch (HLQ6).
- **Hoverable:** a help tip stays open while the pointer moves onto it, so its term links and More › can be clicked; Escape closes it without moving focus (WCAG 2.2 1.4.13).
- **Accessible text:** the field's `aria-describedby` reads the tip as one text, "what why. Typical …. Unset …. GRBL setting 110."; a `$N` chip is `aria-hidden` and spelled for speech in a visually hidden label; term links read as their text.
- **Where the texts live:** each catalogue's `tips` groups beside the labels (`libraryMessages.machine.tips.travel`, hidden text for the copy check); the GRBL tips once, in `messages/grbl.ts` (`grblHelp`, one per GRBL 1.1 setting, each `more` → `grbl-<N>`); core's `settings-catalog.ts` keeps its technical one-liners for agents (HLQ5).

### Term links

- **`[[target|text]]`** in a tip's text is its one markup: `[[g0|G0]]`, `[[feed-rate|feed]]`, `[[homing]]`, `[[homing#pull-off|pull-off]]`. The target is an article id or alias; the text is shown (the target when there is none). It renders as a term link and reads as its plain text in `aria-describedby`.
- **`Term`** is the term link in labels and running text: `<Term id="doc">DOC</Term>`. Dotted underline; hover or focus shows the article's first sentence and More ›; a **click opens the Help window at its article**. In a label, the rest of the label still focuses the field (HLQ13).
- **`$N` chip:** a field that mirrors a GRBL setting shows its code as a small code chip after the label ("Pull-off `$27`"), at most one per label (a group heading takes the range, "Max rate `$110–$112`"); it links to the setting's `grbl-<N>` article like a term link.
- **Which words link:** standard CNC and GRBL terms and abbreviations (DOC, WOC, RPM, PWM, chip load, stepover, `$N`, `G0`, `G53`, `M0`, VFD, ER collet), the first occurrence in a tip only, never plain English. Every target must resolve to an article or alias (a test fails otherwise).
- **Keyboard:** term links in a tip are not Tab stops in forms (DF9, DF105); `F1` on a focused field opens its tip's `more` article, which links the same terms; in the Help window every link is focusable.

### Copy rules

- **Standard term first, compact.** Labels and tips use the industry-standard CNC and GRBL terms and abbreviations, never simplified replacements ([principles.md §5](../principles.md#5-user-friendly-beginner-friendly-highly-graphical)); the plain explanation is the linked article.
- **Link, don't define.** A term the reader may not know is a term link, not a definition squeezed into the tip.
- **Never repeat the label**, never only "Optional": the empty meaning goes to `unset` with its value.
- **Numbers with units and a real example**, as ranges from the two hobby references; "measure yours" where the range is wide.
- **Short enough to read on hover:** `what` + `why` ≤ 160 characters, the whole tip ≤ 280; anything longer belongs in the article.
- British spelling, sentence case, full stops inside tips (hidden text); a control tooltip has no full stop.
- **Checked** by `messages/help.test.ts`: the rules above per `HelpTip`, a unit in `typical`, `grbl` numbers GRBL 1.1 defines, every GRBL 1.1 setting has a `grblHelp` tip; every `[[…]]` and `more` resolves to an article (from HL1b).

## What is ported and what is rewritten

cnc-code is the author's own project; its code is copied into this GPL-3.0-or-later repository with the author's permission. cnc-code itself carries no licence file or licence field (checked in RL5), so this permission, not a licence, is what allows the copy; if cnc-code is ever published under a licence, check that it is GPL-3.0-compatible. Each copied file's header says "Adopted from cnc-code `<path>`".

| cnc-code                                                                                                                              | In DFYOM                                | How                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/ui/infoChoice.ts` (`resolveView`, `chooseView`, `viewKey`)                                                                       | `ui/info/infoChoice.ts`                 | **As-is**, with its tests                                                                                                                                                                                                                          |
| `src/ui/infoSlot.tsx` (`InfoSlot`, `useInfoSlotHost`, `InfoChoicesProvider`, `useInfoChoice`)                                         | `ui/info/infoSlot.tsx`                  | **As-is API**; the slot's class becomes a CSS module; the provider is fed from DFYOM's settings (`useSettings`, `infoChoices`)                                                                                                                     |
| `src/ui/Info.tsx` (`Info`, `ActiveInfo`, `ActiveView`, `ColumnHeading`, `Term`)                                                       | `ui/info/Info.tsx`                      | **Rewrite** on DFYOM's parts: the hover popover becomes the shared `Tooltip` (Radix), the menu `ContextMenu`/`Menu`, Close an `IconButton`, the glyph DFYOM's `info` icon; the behaviour and the `ActiveView` type kept. `Term` stays DFYOM's own. |
| `src/ui/form.tsx` `FieldGroup`                                                                                                        | `ui/info/FieldGroup.tsx`                | **Rewrite** in DFYOM's `InspectorGroup`/`Field` layout, tokens for the bracket                                                                                                                                                                     |
| `src/ui/explain/scale.ts` (`spreadLabels`, `bandHeights`, `niceTicks`, `linearScale`, `fmtNum`)                                       | `ui/explain/scale.ts`                   | **As-is**, with `scale.test.ts`                                                                                                                                                                                                                    |
| `src/ui/explain/Diagram.tsx` (`Diagram`, `DimArrow`, `DimChain`, `Label`, `usePx`)                                                    | `ui/explain/Diagram.tsx`                | **Port**: geometry and label rules as-is; colours and type from tokens (`--text`, `--accent-icon`, `--text-xs`); the width from the slot instead of a fixed 356 px                                                                                 |
| `Chart.tsx`, `Anim.tsx`, `Compare.tsx`                                                                                                | `ui/explain/`                           | **Port**: structure as-is; `Anim` uses DFYOM's `useReducedMotion` (OS and app setting); styles from tokens                                                                                                                                         |
| `CalcDialog.tsx`, `PresetPicker.tsx`, `ReferenceCard.tsx`                                                                             | `ui/explain/`                           | **Rewrite** on DFYOM's `Dialog` and `Popover`; `ReferenceCard` not ported: the Help window replaces it (DF229)                                                                                                                                     |
| `src/cnc-ui/shapes.ts` (`toolOutline`, `fitBox`, `svgPath`), `draw.tsx` (`ToolSilhouette`, `StockSection`, `PassStack`, `Toolpath2D`) | `explain/shapes.ts`, `explain/draw.tsx` | **Port and adapt** to DFYOM's tool model (flat, bull nose, ball, drill, chamfer mill, tapered ball nose), with tests                                                                                                                               |
| `src/cnc-ui/overlay.ts` (2D preview overlays)                                                                                         | the mode scenes                         | **Rewrite**: `show` highlights are scene data in DFYOM's 3D viewport                                                                                                                                                                               |
| `src/cnc-ui/sketches.tsx`, `charts.tsx`, `anims.tsx` (helper views)                                                                   | `explain/` as needed                    | **Per view**: rewritten against DFYOM's core when an audit picks it ([§ Adoption](#adoption)); ramps, tabs, chip load and RPM charts are the first candidates for Design and Plan                                                                  |
| Global CSS (`ui-info`, `ui-infoview`, …)                                                                                              | CSS modules                             | **Not copied**: DFYOM's tokens and modules                                                                                                                                                                                                         |

**Layers** (as in cnc-code; ESLint `layers/no-import-from` and `explain/layers.test.ts` check the imports): `src/renderer/src/ui/info/` and `ui/explain/` are React only, with no CNC knowledge and no `src/core` imports. `src/renderer/src/explain/` holds the CNC-aware views and may import `src/core` and `ui/`, never a mode, the stores or the viewport. A mode passes the data and `show` callbacks in.

## Adoption

| Step | Where                                 | What                                                                                                                                                 | Slice                                                   |
| ---- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| a    | Run                                   | Plain (i), `InfoSlot`, the reason chip and the labels-not-sentences pass ([run-layout.md § 4.2](../modes/run-layout.md#42-run-inventory))            | [RL4](../modes/run-layout.md#slices)                    |
| b    | Run                                   | The active (i) framework (`ActiveInfo`, view menu, `infoChoices`, the `explain` layers, `show` through `RunScene`) and the first CNC views below     | [RL5](../modes/run-layout.md#implementation-rl5) (done) |
| c    | Design, Plan, Library, the status bar | An audit of every (i) and every on-screen sentence: which become active and with what view, recorded per area doc; the field tips of DF105 revisited | [RL10](../modes/run-layout.md#slices)                   |

**First active views in Run (step b):**

| (i)                                                                                                                     | Views                                                                                                             | Data                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Homing                                                                                                                  | `anim` homing cycle (Z up, X/Y to the corner, pull-off); `show` the homing corner and the travel box              | the controller's `$23` direction, `$27` pull-off, `$24`/`$25` rates; the machine's travel                             |
| Probe Z (Probing tab)                                                                                                   | `sketch` the bit over the plate, Z0 at the stock top; `anim` the probe cycle (seek, retract, slow probe)          | the plate thickness of the machine profile, the probing feeds and retract ([run-probing.md](../modes/run-probing.md)) |
| Tool setter (the Probing tab's Tool setter row; RL5 placed it there, not in Machine settings, which the Library shares) | `sketch` the setter height against work Z; `show` the setter spot                                                 | [run-tool-setter-outline.md](../modes/run-tool-setter-outline.md) settings                                            |
| Overrides › Feed, Spindle                                                                                               | `chart` programmed vs actual over 10–200 %, the machine's max feed and spindle speed marked (the "Max 133 %" cap) | the machine profile, the running program's feeds                                                                      |
| Go to work zero                                                                                                         | `show` the path: up to the safe height, then over the work zero                                                   | the clearance height, the stored work zero (DF167)                                                                    |

**Plan (step c, RL10):** the Tiling (i) opens a `sketch` of the tiles over the stock (window, push and overlap from the core's `tileLayout`). The rest of Plan's audit is in [run-layout.md § Implementation (RL10, Plan)](../modes/run-layout.md#implementation-rl10-plan).

**Plan operation workbench (v0.7 PW16):** the pass fields' sketches (stepover and scallop, ramp, helix, pecks, leads) and the shown pass's `anim`, `sketch` and `reference` ([proposal-plan-workbench.md § Implementation (PW16)](../plans/proposal-plan-workbench.md#implementation-pw16)).

**Library window and status bar (step c, RL10):** plain (i)s only; the audit (the presets' chip-load calculator, the homing corner, the touch plate, …) is in [run-layout.md § Implementation (RL10, Library window and status bar)](../modes/run-layout.md#implementation-rl10-library-window-and-status-bar).

Each (i) is decided one by one; a view that does not really help is left out.

## Open questions

The active (i)'s look is [run-layout.md OQ3](../modes/run-layout.md#questions-for-the-user), revised in RL6 (a neutral glyph with an accent underline).
