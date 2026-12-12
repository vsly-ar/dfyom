/**
 * The MCP `initialize` instructions: a short primer for agents, from this one file. One text per
 * listing (`dfyom mcp --tools code|all`): the conventions (quantities, ids, frames, operation
 * args, reserved args, results, jobs) are written once and name tools in the listing's form
 * (`plan_get` classic, `plan.get` in code mode); code mode adds its scripts and an example.
 * Doc: docs/architecture/llm-api.md#annotations-and-server-instructions,
 * docs/architecture/llm-api.md#primer-code-mode
 */
import { SEARCH_TYPES_BUDGET_CHARS } from './api'
import type { ToolsMode } from './code-tools'

const thousands = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/**
 * The code-mode primer's script example, run by a test against a real sandbox
 * (src/main/mcp/execute.test.ts) so it stays valid.
 */
export const PRIMER_SCRIPT_EXAMPLE =
  'const { parts } = await dfyom.design.part.list({}); const partId = parts[0].id; const ids = []; for (const x of ["10", "30", "50"]) ids.push((await dfyom.design.pocket.add({ partId, shape: { kind: "circle", center: [x, "20"], diameter: "6" }, depth: "2" })).operationId); return ids'

function lines(mode: ToolsMode): string[] {
  const code = mode === 'code'
  /** A tool as the listing names it: `plan_get` (classic) or `plan.get` (code mode). */
  const n = (name: string) => (code ? name : name.replaceAll('.', '_'))
  const summarized = `${n('plan.get')}, ${n('plan.toolpath.get')}, ${n('plan.warning.list')}, ${n('design.operation.list')} and ${n('design.clones.preview')}`
  return [
    'DFYOM designs, plans and runs parts on CNC machines (docs/architecture/llm-api.md).',
    ...(code
      ? [
          `- Code mode: api_search finds functions of the typed dfyom API. Search with a query first (detail: names, the default, or summaries), then ask for the types of the few you will call by exact names (detail: types, the default for names: the TypeScript of each, every arg and result field described; at most ${thousands(SEARCH_TYPES_BUDGET_CHARS)} chars per search; dfyom://api/index.d.ts has all). execute runs a JavaScript or TypeScript script against it, execute_read one that only reads (clients may approve it without asking). The other listed tools are confirm and the classic core: project setup, undo, jobs and the run tools. Names below are API names: dfyom.<name> in a script, the listed tool with _ for . (project.open → project_open).`,
          `- A script is the body of an async function: await each dfyom call, return what you need. Only the returned value and console.log lines come back (32,000 chars of text, else an outline), so read big results (${n('plan.get')} { detail: "full" }) and loop in the script, not in turns. A failed call throws DfyomError { code, message, issues, retryable, call } (try/catch works). All its edits are one undo step (one history.undo); nothing is rolled back on a throw: the result lists the committed calls. Limits: 60 s (timeoutSeconds up to 300), 2,000 calls; no timers, files or network; nothing persists between scripts but the project. Example: ${PRIMER_SCRIPT_EXAMPLE}`,
          '- Not from scripts (permission.denied): machine and run commands except the run reads (run.status.get, run.job.check, run.settings.check, run.scratchOutline.check, run.ports.scan), job.resume, and any call with confirm: true. Make those as the listed classic tools, the name with _ (run_connection_open); a call with confirm: true, once the user agreed, with the confirm tool { name: "plan.export", args } (adds confirm: true). Calls on one session run in order: a second script waits for the first.',
        ]
      : []),
    `- Open or create a project first (${n('project.open')}, ${n('project.create')}, or ${n('project.bind')} with a key from ${n('project.list')}); project ${code ? 'functions' : 'tools'} act on the bound project. Library and feeds-and-speeds ${code ? 'functions' : 'tools'} work without one.`,
    '- Quantities are strings as entered, with units: "6 mm", "1/4\\"", "0.5" (project units; library tools: their units arg, default mm), a tolerance ("6 ±0.05") or, in design parameters, a formula over earlier surfaces ("facing1.floor.z - 2", "stock.side[1].x - 10"; shape items: stock faces only). Results give a quantity as a plain number (mm, deg, mm/min, rpm, W) when it was entered as one, else as { source, value }.',
    code
      ? '- Ids (partId, planId, featureId, shapeId, operationId, the library ids) come from results; name is a display label; an operation id names its surfaces (pocket1.floor).'
      : '- Ids (partId, planId, featureId, shapeId, operationId, the library ids) come from results; name is a display label; an operation id names its surfaces (pocket1.floor). An arg described "As <tool> <arg>" takes what that tool\'s arg takes; its schema is listed there in full; a tool described "Args as <tool>" takes its same-named args as that tool does and leaves their descriptions to it (dfyom://schema/{name} has every tool\'s schema in full).',
    `- Reserved args, ${code ? 'typed in the API (listed tools: not in their schemas)' : 'not listed in the tool schemas'}: every project ${code ? 'function' : 'tool'} that changes something accepts expectedRevision; edit ${code ? 'functions' : 'tools'} described as "Undoable." also accept apply; ${summarized} accept detail: "full" (${n('plan.toolpath.get')} also from and count, a range of its moves), ${n('design.shape.get')} detail: "summary".`,
    code
      ? `- Results are compact: those five reads return a summary unless detail: "full" (${n('plan.warning.list')} groups findings across plan operations; ${n('design.operation.list')} lists Clones instances that only move as { n, offset }); in a script an edit lists the part's DFM warnings in full, ${n('design.warning.list')} lists them all.`
      : `- Results are compact: those five reads return a summary unless detail: "full" (${n('plan.warning.list')} groups findings across plan operations; ${n('design.operation.list')} lists Clones instances that only move as { n, offset }); an edit lists only the DFM warnings that changed since you last received the part's (count, added, changed, removed), ${n('design.warning.list')} lists all. The text content repeats a small result and outlines a large one; structuredContent has all of it.`,
    `- Frames (mm): the part frame has part zero at the top face's front-left stock corner, X along the length, Y to the back, Z up; the stock spans 0..L, 0..W, -T..0. Positions ([u, v], center) are in the face frame of the operation's on face: seen from outside, u right, v up, origin at that face's lower-left stock corner (on stock.bottom X stays X, v points to the front); depths go into the stock from on. A named shape keeps its own frame (y up; SVG imports are flipped); its placed bounding box's anchor point sits at center. Operation add/update results give placed: the outline bounds in that face frame and the removed box in the part frame. Each setup's frame has its origin at the lower-left corner of the (turned) up face; its work zero (G54) is that corner unless ${n('plan.setup.update')} { zero } moves it (X/Y anywhere, negative work X/Y valid; WCS = setup frame minus the zero), Z0 on the up stock face. ${n('plan.alignment.set')} lists points a later setup checks with the spindle as a pointer; ${n('plan.aid.set')} adds witness marks or registration holes (setup frame, mm in ${n('plan.get')}) an earlier setup cuts for it.`,
    `- Operation args (design add/update ${code ? 'functions' : 'tools'}, ${n('plan.design.operation.update')}): on is the face it starts from, a stock face (stock.top, stock.bottom, stock.side[0..3]) or an earlier floor / tab top (pocket1.floor), default the last top facing floor, else stock.top; shape { kind: rectangle | circle | named (a shapeId), center } puts its anchor point (the placed box's, anchor { u, v }, default centre; an update keeps the feature in place) at center, mirror flips x, then rotation turns it CCW about that point (default 0°); a rectangle's (also a shape item's or pattern cell's) cornerRadius "round" (or round: true) is half the narrowest side and follows size edits, and a radius above that turns it on (reported in the result's adjusted) unless round: false; generalTolerance { length, angle } is the ± of untoleranced values (null clears one); tool is { kind: "generalized", type, diameter, cornerRadius (bull nose, < DC/2), angle (chamferMill, included) } or { kind: "specific", toolLibraryItemId } and locks the tool field.`,
    `- Shape paths (${n('design.shape.add')}, docs/modes/shape-curves.md): segment { kind: "bezier", c1, c2, to } is a cubic from the previous point via control points c1, c2, fitted to arcs within 0.01 mm; smooth 0–1 on an arc or tangentArc, a fillet or a rectangle's/polygon's cornerSmooth makes a curvature-continuous corner (clothoid transitions): fillets keep their radius (smoothing lowered to fit), arcs keep their ends. An SVG import keeps Béziers as bezier segments (keepCurves: false fits them).`,
    `- 3+2: ${n('design.plane.set')} adds a plane (a stock face tilted about one of its edges); a facing, pocket or drilling with on: its id stands on it (positions in its frame, u and v as on the base face). The plan puts its operations in a tilted setup of their own: ${n('plan.setup.update')} fixture (sineVise | anglePlate | wedge) and fixtureHeight say what holds it.`,
    `- A surface a later cut removes still resolves at its level (a construction surface); stand on it freely. ${n('design.warning.list')} and the ${n('design.part.evaluate')} outcome list them (construction: surface, consumedBy, referencedBy).`,
    `- ${n('design.measure')} snaps and measures as the viewport does: near: [x, y, z] lists vertices, stock corners, part zero, hole and face centres and the nearest edge (with refs); points: 2 or 3 points (or refs) give a distance with deltas or an angle.`,
    `- Reference: ${n('design.reference.find')} (levels; section with corner radii; holes grouped with ready hole/drilling (+ clones) args to send) → ${n('design.shape.import')} { from } makes the section a shape (roundInside rounds sharp inside corners); results are in the stock face frame. Check the design with ${n('design.reference.compare')} { source: { kind: "part" } } → ${n('job.wait')}: missing/extra regions over the threshold with their surfaces and operations (docs/modes/reference-tools.md); the programs with { kind: "plan", planId }: |dev| p95/p99 and regions with causes (docs/modes/deviation.md).`,
    `- Import (docs/modes/import.md): a drawing (SVG, DXF) with ${n('design.shape.import')} { path } (a DXF result lists layers[] with a ready suggest per layer), a model (STL, STEP) with ${n('design.reference.import')} (preview: true lists the bodies; STEP: orientation, asParts; sizeStock sizes the stock to the model) then ${n('design.reference.find')} { kind: "operations" } (rows in cut order with suggest, findings that are not 2.5D). Send the suggestions you agree with (suggest.from first, then suggest with $from, $placeAt, $op:n filled), then ${n('design.reference.compare')} to see what is left. ${n('design.source.list')} shows which source files changed; the import ${code ? 'functions' : 'tools'} take update to re-read one.`,
    '- Query before editing, or pass expectedRevision (integer, the revision of your last result): a change by someone else in between fails with command.conflict; re-query and retry.',
    `- Edits apply automatically: the follow-up work (tool choice, draft plans, toolpaths) runs after each edit${code ? '' : ' and comes back as applied in the result'}. Pass apply: false (boolean) to batch several edits, then ${n('project.apply')} once; ${n('project.pending.get')} lists what is not applied. One ${n('history.undo')} takes back an edit together with its automatic apply${code ? ' (a script: all its edits)' : ''}.`,
    code
      ? `- Job functions return { jobId }; in a script await dfyom.job.wait({ jobId }) until its state is finished (or call the job_wait tool: it reports progress), stop with job_abort. A script's jobs keep running when it ends. job_wait on a run also returns when it waits for the operator (tool change, M0 pause, next setup): waiting says what and gives the next call.`
      : '- Job tools return { jobId }; wait with job_wait (it reports progress), stop with job_abort. job_wait on a run also returns when it waits for the operator (tool change, M0 pause, next setup): waiting says what and gives the next call.',
    `- An unknown argument error suggests the closest valid name. ${n('project.close')} without key closes the bound project.`,
    `- Library add ${code ? 'functions' : 'tools'} take values or fromSnapshot (an open project's snapshotId: copy that item); a library item's name also goes in gCode comments. Update and remove take the revision you read (stale: command.conflict); remove omits it only for an item file that does not load.`,
    `- Workholding devices (clamps, vises, screws) live in the library: ${code ? 'library.workholding.*' : 'library_workholding_*'} lists the built-ins too (read-only; add a copy to change one; units picks their value set); default: true makes a device its type's default; place one with ${n('plan.workholding.set')} items { kind, libraryItemId, …placement }.`,
    `- Cutting presets (one pass's feeds as ratios of the tool Ø): ${n('plan.operation.feeds.get')} ranks them for the cutting pass (built-ins, ${code ? 'library.cuttingPreset.list' : 'library_cuttingPreset_list'}, the tool's own); apply with ${n('plan.operation.update')} passes [{ id, feeds: { preset } }] (copied into the pass, scaled to its tool and machine).`,
    '- confirm: true asserts that the user agreed to a destructive step (replace a file, discard changes).',
    '- Help articles explain CNC terms, GRBL $ settings and the app as the user sees it: dfyom://help/index lists them, dfyom://help/{id} reads one as Markdown (an id or alias: pull-off, $27).',
    `- Run mode: open the virtual machine with run_connection_open { target: "virtual", planId } before other run tools; continue tool changes and pauses with run_job_continue (default: the wait the run is at; pass the next.args of job_wait, which name it and its line, to be safe on a retry).`,
    `- ${n('design.engraving.add')} places a Line-cut motif on a face (one owned Line): motif.preset is one of waves, chevrons, crosshatch, scales, seigaiha, basket-weave, greek-key, wood-grain (tiles: on the preset's lattice, clipped at the boundary less the margin; seams cut once), vine, rosette, sunburst, ripples, mandala (round: fitted to the boundary less the margin), or motif.shapeIds (named shapes, depth from their levels); depth { min, max } maps the motif's levels.`,
    `- ${n('design.joint.set')} joins glued layers (layer-joints.md): side ridge (two steps + bevels meeting at the apex, on the outline's face) or groove (a V-bit Line of the angle, on the opposite face, clearance deeper); every loop is an offset of outline (the wall's outer face op, default the cut-out profile); inner (the inner face op) only checks the wall. Defaults width 4 mm, angle 90°, flat 1 mm, clearance 0.2 mm.`,
    `- A plan's values live in each setup's passes (rough, walls, profile, drill, chamfer, engrave, mark; ${n('plan.get')} setups[].passes, each with its targets): ${n('plan.operation.update')} passes: [{ type or id, params, feeds, override, enabled, separate, join, remove }] edits the passes that cut an operation; ${n('plan.pass.types')} lists each type's params.`,
    `- A shared pass (one pass, several targets) changes for every target: override sets this operation's own value of an overridable key; separate gives it its own pass again. ${n('plan.setup.update')} passOrder reorders a setup by its passes.`,
    ...(code
      ? []
      : [
          '- Code mode (callable, not listed with --tools all): api_search finds functions of the typed dfyom API (dfyom://api/index.d.ts); execute runs a JavaScript or TypeScript script against it (await dfyom.design.pocket.add({ … }); many calls in one turn, one undo step, failed calls throw DfyomError); execute_read only reads. Machine and run commands stay classic tools.',
        ]),
    `- A ${code ? 'tool or script' : ''}${code ? ' ' : ''}result may end with a line about what the user or other agents did since your last call; ${n('project.log.list')} has the details, ${n('history.list')} shows whose step ${n('history.undo')} would undo.`,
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
