# Backlog details: Run

Status: accepted · The list with title, severity and gate: [hardening.md](../hardening.md#run) · Rules: [Add a row](../hardening.md#add-a-row), [Finish a row](../hardening.md#finish-a-row)

Cause, cases and recommendation of each open item, sorted by id: the machine and the run. Do not link here from other docs: a finished item leaves this file.

## Items

### DF172

Tool setter TS4: checks on the real machine ([run-tool-setter-outline.md](../../modes/run-tool-setter-outline.md)); R5–R8 ideas later

Before: [log](../archive/log-2026-12.md#df172-part).

### DF226

Run operations RO6: air cut with a skip and a resume on the real machine

Before: [log](../archive/log-2026-12.md#df226-part).

### DF227

Simulation SM9 (holder in the run simulation)

Before: [log](../archive/log-2026-12.md#df227-part).

### DF232

Axis calibration with a linear scale: on hold until the scale arrives ([proposal](../proposal-dro-calibration.md))

Before: [log](../archive/log-2026-12.md#df232-part).

### DF693

"Stop and start next" (DF226 RO4) is off and hidden since 2026-12-13 (user: "not that useful in practice"): bring it back or remove the code ([design](../../modes/run-operations.md#stop-this-operation-and-start-the-next))

### DF711

Found with the [air pass](../../modes/run-air-pass.md): a setup change starts the next setup's cut directly, so no air pass is offered for the second setup there (Cancel, then Start run? on the setup offers it)

### DF801

Found with DF718: after a start at a line, an air pass never offers Keep this tool ([run-air-pass.md](../../modes/run-air-pass.md#keep-this-tool-ap2)). The lead-in now names its Z reference, so the waits after it could offer it

### DF906

Found with DF690 (2026-12-18): after DF690 a status push still re-renders every visible component that reads the whole `status` (about 40 `useRun((s) => s.status)`; the Run inspector, the 3D view's scene, the closed Start run? dialog, which computes its checks per push): about 150 ms a render in a window slowed 6×, now paced (half the window's time) but still the DRO's lag there (up to ~0.7 s). Narrow them to the fields they show; CI's DRO lag 3.2 s (run 50419585094), so `run-slow-frames` bounds the DRO at 5 s until this is done

### DF922

Found with [U9 batch 2](../../research/2026-12-19-design-review-plan-revamp.md) (F15, S3): Run simulating at 1440 × 900: the pinned Jog covers the Connection section's Time scale, and a blank band shows under "Simulate a lost connection". Looked into 2026-12-20: as designed. Jog takes 373 of the panel's 792 px and the longer sections scroll under it, all reachable; the band is the reason chip's kept line (DF344). To decide: unpin Jog while a run goes, when it is disabled (recommended)

### DF992

User (TG #1129): run only one operation or pass: a mode beside Air pass when a run starts, with a list of the current setup's operations. Design: [proposal-run-one-operation.md](../proposal-run-one-operation.md) (draft, RNQ1–RNQ3 open)

### DF994

Found with DF968 (2026-12-20): the outline trace's largest tool (`setupLargestToolDiameter` in `plan-info.ts`) reads the stored operations, so a pass's own larger tool (a Flat 6 roughing a Flat 4 pocket) does not count and the trace runs closer to the part than that tool needs; read in the code, not reproduced. Recommended: read the machined plan as `resumePoints` does.

### DF1252

Seen once in an e2e run at load ~50 (`run-piece.e2e.ts:149`, 2026-12-23; passed in 3 reruns): after Stop in a pocket, Resume run offered "Pocket 1 · tool 1 (stopped here)" and never "Near where it stopped · line N" within 60 s. The start offered is the earlier one, so nothing is skipped. Seen again in a full run at load ~35 (2026-12-26), then 3 passes alone.

Cause: the test, not the app. Within 3 s and 10 mm of the start of a depth level there is no near point on purpose, and the pass start is offered. In a 30 × 20 mm pocket that is 68 % of the time, and at 10× a pause that comes late lands there. Recommended: the test stops where a level is long (a larger pocket, or 1× before the pause).

Doc: [run-recovery.md](../../modes/run-recovery.md#near-where-it-stopped-hardening-df1222)

### DF1444

Found in alpha 1c (SF6, 2026-12-26): it shows both "The line starts in the material at Z -1.500", the level at the line, and "Not known to be cut … Z −2.000", the level the tool goes on to. Recommended: one notice. The older one and the lead-in steps also write a hyphen for the minus sign.

Doc: [run-operations.md](../../modes/run-operations.md#a-start-in-uncut-stock-sf6)

### X1

The lid through DFYOM's serial sender ([Exit criteria](../archive/hardening-plan.md#exit-criteria)), measured against the drawing; dated note

M1–M6, X0
