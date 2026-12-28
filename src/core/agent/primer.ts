/**
 * What an agent is told about using DFYOM: the MCP `initialize` instructions (the primer), short
 * enough that no client cuts them, and the guide, topics an agent reads when a task needs them
 * (`api_search { guide }`, `dfyom://guide/{topic}`, `dfyom primer <topic>`). One text per listing
 * (`dfyom mcp --tools code|all`): written once, naming tools in the listing's form (`plan_get`
 * classic, `plan.get` in code mode).
 * Doc: docs/architecture/llm-api.md#primer-and-guide
 */
import { SEARCH_TYPES_BUDGET_CHARS, searchWords, stem } from './api-search'
import type { ToolsMode } from './code-tools'

const thousands = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/** What every client shows of the instructions; Claude Code cuts them here (its MCP docs, 2.1.296 on). */
export const PRIMER_MAX_CHARS = 4_096
/** Clients before that cut here, so what keeps material and machine safe stands before it. */
export const PRIMER_SAFE_CHARS = 2_048

/**
 * The code-mode primer's script example, run by a test against a real sandbox
 * (src/main/mcp/execute.test.ts) so it stays valid.
 */
export const PRIMER_SCRIPT_EXAMPLE =
  'const { parts } = await dfyom.design.part.list({}); const partId = parts[0].id; const ids = []; for (const x of ["10", "30", "50"]) ids.push((await dfyom.design.pocket.add({ partId, shape: { kind: "circle", center: [x, "20"], diameter: "6" }, depth: "2" })).operationId); return ids'

/** A part of the conventions, read when a task needs it. */
interface Topic {
  readonly id: string
  /** What it holds: one line of the index. */
  readonly title: string
  /** Words of a query it answers beside its title (`api_search` names it then). */
  readonly words: string
  readonly lines: (n: (name: string) => string, code: boolean) => readonly string[]
}

const TOPICS: readonly Topic[] = [
  {
    id: 'scripts',
    title: 'How execute scripts run, their limits, what they may not call',
    words: 'script execute code sandbox limits timeout confirm',
    lines: (n, code) => [
      ...(code
        ? [
            `- Code mode: api_search finds functions of the typed dfyom API. Search with a query first (detail: names, the default, or summaries), then ask for the types of the few you will call by exact names (detail: types, the default for names: the TypeScript of each, every arg and result field described; at most ${thousands(SEARCH_TYPES_BUDGET_CHARS)} chars per search; dfyom://api/index.d.ts has all). execute runs a JavaScript or TypeScript script against it, execute_read one that only reads (clients may approve it without asking). The other listed tools are confirm and the classic core: project setup, undo, jobs and the run tools. Names below are API names: dfyom.<name> in a script, the listed tool with _ for . (project.open → project_open).`,
            `- A script is the body of an async function: await each dfyom call, return what you need. Only the returned value and console.log lines come back (32,000 chars of text, else an outline), so read big results (${n('plan.get')} { detail: "full" }) and loop in the script, not in turns. A failed call throws DfyomError { code, message, issues, retryable, call } (try/catch works). All its edits are one undo step (one history.undo); nothing is rolled back on a throw: the result lists the committed calls. Limits: 60 s (timeoutSeconds up to 300), 2,000 calls; no timers, files or network; nothing persists between scripts but the project. Example: ${PRIMER_SCRIPT_EXAMPLE}`,
            '- Not from scripts (permission.denied): machine and run commands except the run reads (run.status.get, run.job.check, run.settings.check, run.console.check, run.scratchOutline.check, run.ports.scan), job.resume, and any call with confirm: true. Make those as the listed classic tools, the name with _ (run_connection_open); a call with confirm: true, once the user agreed, with the confirm tool { name: "plan.export", args } (adds confirm: true). Calls on one session run in order: a second script waits for the first.',
          ]
        : [
            '- Functions this guide calls "callable, not listed", and any other that api_search finds, are called from a script. execute runs a JavaScript or TypeScript script against the typed dfyom API (await dfyom.design.pocket.add({ … }); many calls in one turn, one undo step, failed calls throw DfyomError; types: api_search { names }, dfyom://api/index.d.ts). confirm makes one call with confirm: true, once the user agreed. Machine and run commands stay classic tools.',
          ]),
    ],
  },
  {
    id: 'results',
    title: 'Ids, reserved args, summaries, pending edits, jobs',
    words: 'ids expectedRevision apply pending detail summary job wait conflict undo result',
    lines: (n, code) => {
      const summarized = `${n('plan.get')}, ${n('plan.operation.list')}, ${n('plan.toolpath.get')}, ${n('plan.warning.list')}, ${n('design.operation.list')} and ${n('design.clones.preview')}`
      return [
        `- Open or create a project first (${n('project.open')}, ${n('project.create')}, or ${n('project.bind')} with a key from ${n('project.list')}); project ${code ? 'functions' : 'tools'} act on the bound project. Library and feeds-and-speeds ${code ? 'functions' : 'tools'} work without one.`,
        '- Quantities are strings as entered, with units: "6 mm", "1/4\\"", "0.5" (project units; library tools: their units arg, default mm), a tolerance ("6 ±0.05") or, in design parameters, a formula over earlier surfaces ("facing1.floor.z - 2", "stock.side[1].x - 10"; shape items: stock faces only). Results give a quantity as a plain number (mm, deg, mm/min, rpm, W) when it was entered as one, else as { source, value }; in an inch project lengths and feeds always as { source, value }. Send a returned quantity back as it is, or its new value as text.',
        code
          ? '- Ids (partId, planId, featureId, shapeId, operationId, the library ids) come from results; name is a display label; an operation id names its surfaces (pocket1.floor).'
          : '- Ids (partId, planId, featureId, shapeId, operationId, the library ids) come from results; name is a display label; an operation id names its surfaces (pocket1.floor). An arg described "As <tool> <arg>" takes what that tool\'s arg takes; its schema is listed there in full; a tool described "Args as <tool>" takes its same-named args as that tool does and leaves their descriptions to it (dfyom://schema/{name} has every tool\'s schema in full).',
        `- Reserved args, ${code ? 'typed in the API (listed tools: not in their schemas)' : 'not listed in the tool schemas'}: every project ${code ? 'function' : 'tool'} that changes something accepts expectedRevision; edit ${code ? 'functions' : 'tools'} described as "Undoable." also accept apply; ${summarized} accept detail: "full" (${n('plan.toolpath.get')} also from and count, a range of its moves), ${n('design.shape.get')} detail: "summary".`,
        code
          ? `- Results are compact: those six reads return a summary unless detail: "full" (${n('plan.warning.list')} groups findings across plan operations; ${n('design.operation.list')} lists Clones instances that only move as { n, offset }); in a script an edit lists the part's DFM warnings in full, ${n('design.warning.list')} lists them all.`
          : `- Results are compact: those six reads return a summary unless detail: "full" (${n('plan.warning.list')} groups findings across plan operations; ${n('design.operation.list')} lists Clones instances that only move as { n, offset }); an edit lists only the DFM warnings that changed since you last received the part's (count, added, changed, removed), ${n('design.warning.list')} lists all. The text content repeats a small result and outlines a large one; structuredContent has all of it.`,
        '- Query before editing, or pass expectedRevision (integer, the revision of your last result): a change by someone else in between fails with command.conflict; re-query and retry.',
        `- Edits apply automatically: the follow-up work (tool choice, draft plans, toolpaths) runs after each edit${code ? '' : ' and comes back as applied in the result'}. Pass apply: false (boolean) to batch several edits, then ${n('project.apply')} once; ${n('project.pending.get')} lists what is not applied. One ${n('history.undo')} takes back an edit together with its automatic apply${code ? ' (a script: all its edits)' : ''}.`,
        code
          ? `- Job functions return { jobId }; in a script await dfyom.job.wait({ jobId }) until its state is finished (or call the job_wait tool: it reports progress), stop with job_abort. A script's jobs keep running when it ends. job_wait on a run also returns when it waits for the operator (tool change, M0 pause, next setup): waiting says what and gives the next call.`
          : '- Job tools return { jobId }; wait with job_wait (it reports progress), stop with job_abort. job_wait on a run also returns when it waits for the operator (tool change, M0 pause, next setup): waiting says what and gives the next call.',
        `- An unknown argument error suggests the closest valid name. ${n('project.close')} without key closes the bound project.`,
        `- A ${code ? 'tool or script' : ''}${code ? ' ' : ''}result may end with a line about what the user or other agents did since your last call; ${n('project.log.list')} has the details, ${n('history.list')} shows whose step ${n('history.undo')} would undo.`,
      ]
    },
  },
  {
    id: 'frames',
    title: 'Coordinates: part, face, shape and setup frames, work zero, alignment',
    words: 'coordinates frame origin zero axis position alignment laser wcs g54',
    lines: (n) => [
      `- Frames (mm): the part frame has part zero at the top face's front-left stock corner, X along the length, Y to the back, Z up; the stock spans 0..L, 0..W, -T..0. A part may have a frame (${n('design.part.update')} { frame: { size, at } }, at from the stock's front-left corner): part zero is then the frame's front-left corner, every position and .x/.y reference is from it, part.side[0..3].x|y (front, right, back, left) and part.center.x|y read the frame; Plan and export see stock coordinates. ${n('design.part.add')} { onStockOf } puts a part on another part's stock (shared, each in its own frame; findings partsOverlap, cutsOtherPart). Positions ([u, v], center) are in the face frame of the operation's on face: seen from outside, u right, v up, origin at that face's lower-left stock corner (on stock.bottom X stays X, v points to the front); depths go into the stock from on. A named shape keeps its own frame (y up; SVG imports are flipped); its placed bounding box's anchor point sits at center. Operation add/update results give placed: the outline bounds in that face frame and the removed box in the part frame. Each setup's frame has its origin at the lower-left corner of the (turned) up face; its work zero (G54) is that corner unless ${n('plan.setup.update')} { zero } moves it (X/Y anywhere, negative work X/Y valid; WCS = setup frame minus the zero), Z0 on the up stock face. ${n('plan.alignment.set')} lists points a later setup checks with the spindle as a pointer; ${n('plan.aid.set')} adds witness marks or registration holes (setup frame, mm in ${n('plan.get')}) an earlier setup cuts for it; { head: 'laser' } marks with the machine's laser head instead of a V-bit (pass laserMark: laserPreset, or power and speed; last in its setup; head changes switch GRBL's laser mode). Passes laserLine (a line or profile outline, instead of its cut) and laserFill (hatches a pocket floor or facing; with clear off, instead of its cut) take the same params.`,
    ],
  },
  {
    id: 'operations',
    title: 'The args every design operation shares: on, shape, tool, tolerance; edges, measuring',
    words:
      'on face shape center anchor rotation tool tolerance pocket hole profile facing edge chamfer measure depth construction',
    lines: (n, code) => [
      `- Operation args (design add/update ${code ? 'functions' : 'tools'}, ${n('plan.design.operation.update')}): on is the face it starts from, a stock face (stock.top, stock.bottom, stock.side[0..3]) or an earlier floor / tab top (pocket1.floor), default the last top facing floor, else stock.top; shape { kind: rectangle | circle | named (a shapeId; a mark's moreShapeIds: up to 999 more drawn as one with it, an update without center keeps the others in place), center } puts its anchor point (the placed box's, anchor { u, v }, default centre; an update keeps the feature in place) at center, mirror flips x, then rotation turns it CCW about that point (default 0°); a rectangle's (also a shape item's or pattern cell's) cornerRadius "round" (or round: true) is half the narrowest side and follows size edits, and a radius above that turns it on (reported in the result's adjusted) unless round: false; generalTolerance { length, angle } is the ± of untoleranced values (null clears one); tool is { kind: "generalized", type, diameter, cornerRadius (bull nose, < DC/2), angle (chamferMill, included) } or { kind: "specific", toolLibraryItemId } and locks the tool field.`,
      `- A surface a later cut removes still resolves at its level (a construction surface); stand on it freely. ${n('design.warning.list')} and the ${n('design.part.evaluate')} outcome list them (construction: surface, consumedBy, referencedBy).`,
      `- ${n('design.edge.list')} { partId, on, form?, angle? } (${code ? '' : 'callable, not listed; '}read-only) gives the edges the part has on a face as targets for ${n('design.edgeBreak.add')}, and why others are left out.`,
      `- ${n('design.measure')} snaps and measures as the viewport does: near: [x, y, z] lists vertices, stock corners, part zero, hole and face centres and the nearest edge (with refs); points: 2 or 3 points (or refs) give a distance with deltas or an angle.`,
    ],
  },
  {
    id: 'shapes',
    title: 'Paths, curves, smooth corners, repeats of a named shape',
    words: 'path curve bezier spline smooth repeat mirror polygon shape sketch',
    lines: (n) => [
      `- Shape paths (${n('design.shape.add')}, docs/modes/shape-curves.md): segment { kind: "bezier", c1, c2, to } is a cubic from the previous point via control points c1, c2, fitted to arcs within 0.01 mm; smooth 0–1 on an arc or tangentArc, a fillet or a rectangle's/polygon's cornerSmooth makes a curvature-continuous corner (clothoid transitions): fillets keep their radius (smoothing lowered to fit), arcs keep their ends. An SVG import keeps Béziers as bezier segments (keepCurves: false fits them).`,
      `- Shape repeat (docs/modes/design-v0.3.md#repeat-and-mirror-fr8): a closed item's repeat { kind: "linear", count, step: [x, y] } | { kind: "polar", count, center, angle? (between copies, default 360°/count; copies turn) } | { kind: "mirror", center, angle (the mirror line through center, CCW from x) } makes copies (count 2–200, the item included; mirror: the item and its image); they are joined, then the item's op applies once (subtract cuts every copy). To repeat several items, draw them as a shape and repeat an offset item of it with distance 0. ${n('design.shape.item.update')} { repeat: null } removes it.`,
    ],
  },
  {
    id: 'planes',
    title: 'Tilted planes and sloped floors (3+2)',
    words: 'plane tilted slope sloped angle 3+2 fixture',
    lines: (n) => [
      `- 3+2: ${n('design.plane.set')} adds a plane (a stock face tilted about one of its edges; it falls toward \`toward\`, the hinge's opposite, as does a pocket's or facing's floor with slope: its id, whose depth may be negative: the slope then runs out in the surface); a facing, pocket or drilling with on: its id stands on it (positions in its frame, u and v as on the base face). The plan puts its operations in a tilted setup of their own: ${n('plan.setup.update')} fixture (sineVise | anglePlate | wedge) and fixtureHeight say what holds it.`,
    ],
  },
  {
    id: 'import',
    title: 'SVG, DXF, STL and STEP files, a reference model and comparing with it',
    words: 'svg dxf stl step import reference model compare deviation file drawing',
    lines: (n, code) => [
      `- Import (docs/modes/import.md): a drawing (SVG, DXF) with ${n('design.shape.import')} { path } (a DXF result lists layers[] with a ready suggest per layer), a model (STL, STEP) with ${n('design.reference.import')} (preview: true lists the bodies; STEP: orientation, asParts, asGroup keeps a layout; sizeStock sizes the stock to the model) then ${n('design.reference.find')} { kind: "operations" } (rows in cut order with suggest, findings that are not 2.5D; a row with overcut would cut that volume, mm³, out of the model: leave it out or change it). Send the suggestions you agree with (suggest.from and suggest.plane first, then suggest with $from, $placeAt, $plane, $op:n filled), then ${n('design.reference.compare')} to see what is left. ${n('design.source.list')} shows which source files changed; the import ${code ? 'functions' : 'tools'} take update to re-read one.`,
      `- Reference: ${n('design.reference.find')} (levels; section with corner radii; holes grouped with ready hole/drilling (+ clones) args to send) → ${n('design.shape.import')} { from } makes the section a shape (roundInside rounds sharp inside corners); results are in the stock face frame. Check the design with ${n('design.reference.compare')} { source: { kind: "part" } } → ${n('job.wait')}: missing/extra regions over the threshold with their surfaces and operations (docs/modes/reference-tools.md); the programs with { kind: "plan", planId }: |dev| p95/p99 and regions with causes (docs/modes/deviation.md).`,
    ],
  },
  {
    id: 'decor',
    title: 'Text, engraved patterns, heatsinks, layer joints, surface finishes',
    words:
      'text font engraving engrave motif pattern heatsink fins joint ridge finish perlage brushed lettering logo',
    lines: (n, code) => [
      `- Heatsinks with ${n('design.pattern.add')}: fins: rectangle cell (length = face, width = slot, rotation 90°), square lattice, gap = fin, margin [wall, 0]; pins: pin cell (square/circle), square or staggered lattice, gap = channel, margin 0, invert; radial fins: slot cell, radial, radius = mid-slot.`,
      `- ${n('design.engraving.add')} places a Line-cut motif on a face (one owned Line): motif.preset is one of waves, chevrons, crosshatch, scales, seigaiha, basket-weave, greek-key, wood-grain (tiles: on the preset's lattice, clipped at the boundary less the margin; seams cut once), vine, rosette, sunburst, ripples, mandala (round: fitted to the boundary less the margin), or motif.shapeIds (named shapes, depth from their levels); depth { min, max } maps the motif's levels.`,
      `- ${n('design.text.set')} puts a text on a face (text.md): text with line breaks (max 500 characters); font is an id of ${n('design.text.fonts')} { query } (${code ? '' : 'callable, not listed; '}built-in single-line fonts hershey-sans, the default, hershey-sans-bold, hershey-serif, hershey-script, engraved; project and installed outline fonts) or { file: absolute .ttf/.otf/.ttc path, face }, copied into the project; height is the cap height (default 10 mm), letterSpacing a length added between letters (may be negative), lineSpacing a factor of height (default 1.6), align left | center | right; center, anchor { u, v } and rotation place it as a shape, mirror flips it (the back of a sheet); cut engrave (a Line; depth 0.5 mm) or pocket (outline fonts only, their default; depth 1.5 mm).`,
      `- ${n('design.joint.set')} joins glued layers (layer-joints.md): side ridge (two steps + bevels meeting at the apex, on the outline's face) or groove (a V-bit Line of the angle, on the opposite face, clearance deeper); every loop is an offset of outline (the wall's outer face op, default the cut-out profile); inner (the inner face op) only checks the wall. Defaults width 4 mm, angle 90°, flat 1 mm, clearance 0.2 mm.`,
      `- ${n('design.surfaceFinish.add')} / ${n('design.surfaceFinish.update')} { partId, on?, shape? (null: the whole face), finish? { kind: perlage | brushed, angle? (the grain, from the face X) }, operationId (update) } (${code ? '' : 'callable, not listed; '}surface-finish.md) gives a flat face a look and leaves it where it is. Its one pass has the tool: perlee an end mill (spotMotion swirl | touch, spot or dwell, pitch, depthMax), brush a library tool of type brush (press, spacing, pattern, testStrip), dragged with the spindle off unless spindleSpeed is set.`,
    ],
  },
  {
    id: 'plan',
    title: 'Passes and their values, shared passes, cutting presets, optimizing',
    words:
      'pass passes params feeds override preset optimize roughing finishing stepdown stepover ramp entry plan',
    lines: (n, code) => [
      `- A plan's values live in each setup's passes (rough, walls, profile, drill, chamfer, engrave, mark; ${n('plan.get')} setups[].passes, each with its targets): ${n('plan.operation.update')} passes: [{ type or id, params, feeds, override, enabled, separate, join, remove }] edits the passes that cut an operation; ${n('plan.pass.types')} lists each type's params.`,
      `- A shared pass (one pass, several targets) changes for every target: override sets this operation's own value of an overridable key; separate gives it its own pass again. ${n('plan.setup.update')} passOrder reorders a setup by its passes.`,
      `- Cutting presets (one pass's feeds as ratios of the tool Ø): ${n('plan.operation.feeds.get')} ranks them for the cutting pass (built-ins, ${code ? 'library.cuttingPreset.list' : 'library_cuttingPreset_list'}, the tool's own); apply with ${n('plan.operation.update')} passes [{ id, feeds: { preset } }] (copied into the pass, scaled to its tool and machine).`,
      `- ${n('plan.operation.optimize')} { planId, planOperationId, trials? } (${code ? '' : 'callable, not listed; '}a job, minutes for a large pocket) searches quicker values for a pocket and returns apply, the args for ${n('plan.operation.update')}; ${n('job.abort')} keeps the best so far.`,
    ],
  },
  {
    id: 'library',
    title: 'Tools, stock, machines, workholding devices',
    words: 'library tool stock machine clamp vise workholding snapshot',
    lines: (n, code) => [
      `- Library add ${code ? 'functions' : 'tools'} take values or fromSnapshot (an open project's snapshotId: copy that item); a library item's name also goes in gCode comments. Update and remove take the revision you read (stale: command.conflict); remove omits it only for an item file that does not load.`,
      `- Workholding devices (clamps, vises, screws) live in the library: ${code ? 'library.workholding.*' : 'library_workholding_*'} lists the built-ins too (read-only; add a copy to change one; units picks their value set); default: true makes a device its type's default; place one with ${n('plan.workholding.set')} items { kind, libraryItemId, …placement }.`,
    ],
  },
  {
    id: 'run',
    title: 'The virtual machine, runs, tool changes, console',
    words: 'run virtual machine simulate job tool change console scratch outline',
    lines: (n, code) => [
      `- Run mode: open the virtual machine with run_connection_open { target: "virtual", planId } before other run tools; continue tool changes and pauses with run_job_continue (default: the wait the run is at; pass the next.args of job_wait, which name it and its line, to be safe on a retry). run.scratchOutline.check { planId } (${code ? '' : 'callable, not listed; '}read-only) gives a scratch outline's program (a 0.1 mm witness groove around the stock or part) with travel findings; the user cuts it in Run. run_console_send { line } sends one gCode or $ line to the idle virtual machine; run.console.check { line } says what it would do.`,
    ],
  },
]

/** A tool as the listing names it: `plan.get` (code mode) or `plan_get` (classic). */
const namer = (mode: ToolsMode) => (name: string) =>
  mode === 'code' ? name : name.replaceAll('.', '_')

/** The topics of the guide, in reading order. */
export const GUIDE_TOPICS: readonly { readonly id: string; readonly title: string }[] = TOPICS

/** One topic's text in a listing's names; undefined: no such topic. */
export function guideText(topic: string, mode: ToolsMode): string | undefined {
  return TOPICS.find((t) => t.id === topic)
    ?.lines(namer(mode), mode === 'code')
    .join('\n')
}

/** Every topic (the tests; `dfyom primer all`). */
export function guideAll(mode: ToolsMode): string {
  return TOPICS.map((t) => `# ${t.id}: ${t.title}\n${guideText(t.id, mode)}`).join('\n\n')
}

/** The topics whose title or words a query names, best first. */
export function guideTopicsFor(query: string): string[] {
  const asked = new Set(searchWords(query).map(stem))
  return TOPICS.map((t) => {
    const own = new Set(searchWords(`${t.id} ${t.words}`).map(stem))
    return { id: t.id, n: [...asked].filter((w) => own.has(w)).length }
  })
    .filter((t) => t.n > 0)
    .sort((a, b) => b.n - a.n)
    .slice(0, 2)
    .map((t) => t.id)
}

/**
 * The instructions: the rules every task needs, those that keep material and machine safe first
 * (`PRIMER_SAFE_CHARS`), then the order of a task, then what the topics hold.
 */
function lines(mode: ToolsMode): string[] {
  const code = mode === 'code'
  const n = namer(mode)
  return [
    "DFYOM designs, plans and runs parts on the user's CNC machine. Its programs cut real material.",
    '- Do not guess the stock size, the material, the tools in the spindle or the clamps: look in the library, else ask the user. What the setup does not declare counts as air: the cutter can run into an undeclared clamp.',
    `- Quantities are text with a unit: "6 mm", "1/4\\"", "30°"; a bare "6" is in the project's unit (mm, or inches in an inch project). A returned quantity may be sent back as it is; write new values as text.`,
    "- Coordinates: part zero is the front-left corner of the stock's top face; X right, Y to the back, Z up, the stock below Z 0. A shape's center is its middle; depth is positive, down into the face named by on.",
    `- Read the warnings of every edit and of ${n('plan.export')}. An error stops the export; do not work around it. Hand a program over with its work zero, its tools in order, its warnings and what is not declared.`,
    `- confirm: true and acceptOvercut: true say that the user agreed to that very step: ask first. ${code ? 'Scripts refuse them: use the confirm tool { name, args } (confirm) or the classic tool plan_export (acceptOvercut).' : ''} A real machine is connected and started by the user in the app, never by you.`,
    `- Find functions with api_search { query } in ordinary words ("bevel", "holding tabs"); { names } gives their args. { guide } gives the rules of a topic (list below). Read guide "operations" before you design and "plan" before you change a pass.`,
    code
      ? `- Call them in execute { code }, the body of an async function; return what you need. Example: ${PRIMER_SCRIPT_EXAMPLE}`
      : '- Functions that are not listed as tools: call them in execute { code }, the body of an async function: return await dfyom.design.edge.list({ partId }).',
    `- A task: ${n('project.create')} or ${n('project.open')}; ${n('design.part.add')} (the stock); design operations; ${n('design.warning.list')}; ${n('library.machine.list')}, ${n('library.tool.list')}; ${n('plan.create')} { partId, machineLibraryItemId }; ${n('plan.workholding.set')}; ${n('plan.toolpath.generate')}; ${n('plan.warning.list')}; ${n('plan.export')} per setup; ${n('project.save')}.`,
    `- Jobs return { jobId }: wait with ${n('job.wait')} until state is finished, then read outcome: it may be an error.`,
    `- Ids come from results. An operation id names its surfaces (pocket1.floor).`,
    `- Edits apply at once (tools, plans, toolpaths follow) and are one ${n('history.undo')} each${code ? '; a script is one, and keeps its edits when it throws' : ''}. Others may edit too: pass expectedRevision; on command.conflict read again.`,
    `- Guide topics: ${TOPICS.map((t) => `${t.id} (${t.title})`).join('; ')}.`,
    '- CNC terms and GRBL $ settings: dfyom://help/index.',
  ]
}

/** The primer of a listing (`initialize` instructions). */
export function primerFor(mode: ToolsMode): string {
  return lines(mode).join('\n')
}

/** The classic listing's primer (`--tools all`). */
export const PRIMER = primerFor('all')

/** Code mode's primer (the default listing). */
export const CODE_PRIMER = primerFor('code')
