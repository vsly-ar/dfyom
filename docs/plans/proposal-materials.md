# Materials: built-in presets that set up a good first cut (DF701)

Status: stub (2026-12-13). What the user asked for; nothing is designed or built. It comes after the current stages, and the user does not expect it before the end of the year ([next.md](next.md), stage 8). A design with questions comes first.

## What the user asked for

Telegram #977, 2026-12-13:

- **304 stainless steel** for the laser and for cutting, with hints and optimisations of its own.
- Generalised into a **materials engine**: more information about the stock's material and more built-in presets for widely available materials (copper, 304, kinds of wood, plastics, acrylic).
- A material can give **priority overrides** for cutting, and maybe for how toolpaths are made: many materials need their own approach, not only their own feeds and speeds.
- A preset can also hold the material's **checks, recommendations, calculations, hints and tool suggestions**.
- **Beginner-friendly:** defaults from best practice that work as a starting point. They may not be optimal, and the goal is not to automate every cutting parameter.
- Presets are **built in**; users don't add their own.
- **Flexible first:** some duplicated code between materials is fine at the start and is cleaned up once it works.

## What exists today

- A stock has a material class, and the calculator's data is per class ([feeds-speeds.md](../architecture/feeds-speeds.md)).
- The `steel` class covers carbon and low-alloy steels only. Stainless has much lower chip loads, so its numbers must not be used for 304. Copper has no class: only `other`, which has no data.
- The [laser proposal](proposal-laser.md) plans presets of its own (`LaserPreset`, with a material class and a free "finish" text such as "stainless"). Stage 4 comes first, so its presets should be easy to move under a material later.

## To settle in the design

- What a material is next to today's classes, and what existing projects keep.
- What a material may override, in which order against the tool's presets and the user's own values, and how the screen shows where a value comes from.
- Which materials come first, and a trusted source for each number.
- What a small hobby router can really cut in 304 and copper, and what the app says when it can't.
