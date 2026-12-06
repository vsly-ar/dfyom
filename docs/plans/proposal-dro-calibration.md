# Proposal: axis calibration with a linear scale (DRO) in Run

Status: draft (awaiting the user's review; not scheduled) · Tracked as hardening [DF232](hardening.md#intake-user-feedback-goes-here) · Builds on: [run-calibration.md](../modes/run-calibration.md) (calibration cuts: the dimension test's scale suggestion), [run.md § Work area calibration (DF221)](../modes/run.md#work-area-calibration-df221) (a host-run routine of jogs with status polling), [run-machine.md § Homing repeatability (RV8)](../modes/run-machine.md#homing-repeatability-rv8) (statistics, stored results), [run-machine.md § Serial transport](../modes/run-machine.md#serial-transport) and [§ Ports and the port picker](../modes/run-machine.md#ports-and-the-port-picker), [run-machine.md § Settings check](../modes/run-machine.md#settings-check), [library.md § Controller settings snapshot (DF231)](../architecture/library.md#controller-settings-snapshot-df231) · Rules: [run.md § Safety](../modes/run.md#safety) · Agent API: [llm-api.md § Listings](../architecture/llm-api.md#listings-tools-code-all) · Standard: ISO 230-2 (positioning accuracy and repeatability of numerically controlled axes; terms and test cycle only, no text copied) · Last updated: 2026-12-06

The user's question (Telegram 2026-12-06), verbatim: "side question - If I order one DRO with 5µm resolution and connect it with an MCU, and attach it to one axis at a time, can we do some sort of calibration of the axis of my my machine in the Run mode?"

Yes. A **linear scale** (the measuring part of a DRO kit) is clamped along one axis, a small MCU counts its signal and streams the position over USB serial, and DFYOM connects to that MCU as a second device beside the controller. A routine in Run's Calibration tab moves the axis to a set of targets across its travel, from both directions, waits until it stands still, reads the scale, and computes: the **steps/mm correction** (`$100`–`$102`), the **reversal error** (backlash; GRBL 1.1 has no backlash compensation), the **positioning error along the travel** (linearity, lead-screw pitch error) and the **repeatability**. It complements the [dimension test](../modes/run-calibration.md#suggestions), which infers the scale from a cut part measured with calipers; the scale measures the machine directly, without cutting, to a few µm.

Naming: in DFYOM "DRO" already means the on-screen position read-out ([glossary](../glossary.md)). This proposal calls the device a **linear scale** (UI: "Scale") and the routine **scale calibration**; the user's word DRO stays in the intake row. Slice ids `DR`, question ids `DRQ`.

The user's scale and MCU are not known yet (asked 2026-12-06); [DRQ1](#questions-for-the-user) picks the first kind to support after the answer.

## 1. Hardware

### 1.1 Scale kinds

| Kind                                                             | Signal                                                                                                                                                                                                                               | Resolution / accuracy (typical)                                                                      | For calibration                                                                                                                                                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Glass linear scale** (optical, e.g. the common DRO kit scales) | **Quadrature TTL**: channels A and B 90° apart (+ a reference mark), 5 V supply, often a DB9 plug; some output RS-422 differential (A, /A, B, /B). 20 µm grating, ×4 decoding → 5 µm per count. Rated speed typically up to 60 m/min | 5 µm (also 1 µm); accuracy class about ±5 µm + 5 µm/m over the length (check the data sheet)         | **Recommended.** "5 µm resolution" almost always means this kind. Absolute counts, fast, robust                                                                                                         |
| **Magnetic scale** (magnetic tape + read head)                   | Quadrature TTL or RS-422, as above; 5 V                                                                                                                                                                                              | 5 µm or 1 µm; tape accuracy about ±10–30 µm/m                                                        | Good; cut to length, tolerant of dirt. Tape accuracy limits the steps/mm result more than glass                                                                                                         |
| **Capacitive scale** ("Chinese caliper" scales, iGaging-style)   | Synchronous clock + data, **1.5 V** logic (a silver-oxide cell's voltage): the 24-bit two-word protocol (≈ 50 Hz, a faster mode on some), or 6-digit BCD on some calipers; iGaging has its own 21-bit protocol                       | 10 µm (0.01 mm) typical, rarely 5 µm; accuracy about ±20–30 µm over 150–300 mm; drifts with humidity | **Usable for a rough check only:** the resolution and accuracy are at the level of the errors being measured. Needs level shifting (a comparator or a transistor per line) to 3.3 V, and a 1.5 V supply |

Neither kind is exact by itself: **resolution is not accuracy.** The scale's accuracy class bounds the steps/mm result (a ±10 µm/m scale cannot show a scale error below 0.001 %); the routine states that bound beside each result ([§ 3.5](#35-the-maths)).

### 1.2 MCU

| MCU                                                     | Quadrature counting                                                                                                                                             | Notes                                                                                                                                    |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **RP2040** (Raspberry Pi Pico, about US$4–6)            | In hardware: a **PIO** state machine counts quadrature at MHz rates, independent of the CPU                                                                     | **Recommended.** Native USB CDC; 3.3 V inputs, **not 5 V tolerant**: needs level shifting                                                |
| ESP32 (S2/S3 for native USB, about US$5–10)             | The **PCNT** pulse-counter peripheral decodes quadrature in hardware                                                                                            | Good; 3.3 V, not 5 V tolerant; the classic ESP32 has a USB–UART bridge, not native USB                                                   |
| Arduino Uno / Nano (ATmega328P) or Leonardo / Pro Micro | Pin-change interrupts; fine for the routine's feeds (500 mm/min at 5 µm is 1,700 counts/s) but marginal at rapid jogs (5,000 mm/min ≈ 17,000 counts/s ×4 edges) | 5 V, no level shifting for TTL scales; the risk is missed counts during fast moves, which the routine detects ([§ 3.4](#34-measurement)) |

A quadrature scale must be counted **all the time** the axis moves (it is incremental): a count missed at a rapid move shifts every later reading. The device reports illegal transitions (both channels changed between two samples) as an error flag ([§ 2.2](#22-messages)).

### 1.3 Recommended setups (rough prices, 2026, marketplace class)

| Setup                | Parts                                                                                                                                                                                                     | Cost      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| **A (recommended)**  | 5 µm glass scale as long as the longest travel to calibrate (300–400 mm for a 3020) · Raspberry Pi Pico · 74LVC245 (or TXS0108E) level shifter or a resistor divider per channel · DB9 socket · USB cable | US$50–110 |
| B                    | Magnetic scale with a 5 µm head, tape cut to length · Pico · level shifter                                                                                                                                | US$60–150 |
| C (rough check only) | Capacitive 150–300 mm scale · Pico · two comparators or transistors for 1.5 V → 3.3 V · 1.5 V regulator or cell                                                                                           | US$25–45  |

The glass scale's 5 V supply (about 80–150 mA) comes from the Pico's `VBUS` pin (USB 5 V).

### 1.4 Mounting

- **Parallel to the axis' motion.** A tilt θ between scale and motion reads short by L(1 − cos θ) ≈ L·θ²/2 (**cosine error**): 0.5 mm out over 300 mm gives 0.4 µm, harmless; 3 mm out gives 15 µm. Align the body to the axis by jogging along it with a dial indicator or calipers against the body at both ends, within about 0.5 mm.
- **Near the tool's line of motion.** A scale offset h from the tool sees the carriage's pitch or yaw angle α as h·α (**Abbe error**): 50 mm offset × 20 arcsec (0.1 mrad) is 5 µm. Mount the read head on the spindle mount or the gantry carriage close to the spindle, the body on the bed at the height of the work.
- **Rigid, temporary fixtures.** The body clamped to the bed (T-slot clamps or a steel bar: a 3020's aluminium bed does not hold a magnetic base; a steel plate under it does), the read head on a short stiff bracket. A bracket that flexes reads as backlash. The scale's mounting rail or both its ends fixed; the head's cable strain-relieved so it does not pull the head.
- **One axis at a time** (the user's plan): the routine calibrates the axis the scale is on and asks which one ([§ 3.1](#31-setup)).

### 1.5 Temperature

Aluminium grows 23 µm/m/K, steel lead screws 11.5, glass scales about 8–10. With a 5 K difference between the machine and the scale over 300 mm the result moves by up to about 20 µm (0.007 %). Run the routine with the machine and the scale at room temperature (not right after long cutting), keep the room temperature with the result (an optional field), and compare results taken at similar temperatures. No automatic compensation ([DRQ8](#questions-for-the-user)).

## 2. The scale device protocol

A small, versioned, line-based ASCII protocol over **USB CDC serial**, so any MCU and any scale kind look the same to DFYOM. USB carries its own CRC, so lines have no checksum; a malformed line is counted and dropped.

### 2.1 Transport

- 115200 baud (ignored by native-USB CDC, used by USB–UART bridges), 8N1, lines end with `\n` (a `\r` before it is ignored), at most 96 characters, ASCII.
- The device starts silent after power-up or a port open and answers commands; it never sends anything unasked except the position stream once started.
- Opening the port may reset the MCU (DTR on Arduino boards, as GRBL boards do): DFYOM waits up to 3 s for the `HELLO` reply, sending it again every 500 ms.

### 2.2 Messages

Host → device:

| Command       | Reply                                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `HELLO`       | `DFYOM-SCALE proto=1 fw=<semver> kind=<quad\|cap24\|bcd\|other> res_nm=<int> name=<text without spaces>` (e.g. `res_nm=5000` for 5 µm per count) |
| `STREAM <hz>` | `OK STREAM <hz>`; then `P` lines at that rate (1–200 Hz; `0` stops). Default after `HELLO`: stopped                                              |
| `GET`         | one `P` line                                                                                                                                     |
| `ZERO`        | `OK ZERO`: the count becomes 0 (an incremental scale's counter; DFYOM uses its own offsets and sends it only from the live read-out's Zero)      |
| `PING`        | `PONG <t_us>`                                                                                                                                    |

Device → host:

| Line                       | Meaning                                                                                                                                                                                                                                         |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `P <t_us> <count> <flags>` | Device time in µs (32-bit, wraps), the signed count, flags: `-` none, or letters: `E` quadrature error since the last line, `O` count rate over the device's limit, `S` stale (a capacitive scale sent no new frame), `N` no signal (cable off) |
| `ERR <code> <text>`        | A refused command (`unknown`, `range`, `busy`)                                                                                                                                                                                                  |
| `# <text>`                 | Diagnostic; ignored by DFYOM, logged at debug level                                                                                                                                                                                             |

Position in mm = count × `res_nm` / 10⁶. Counts are integers so no rounding enters before the maths. **Versioning:** `proto` is an integer; DFYOM accepts the versions it knows and refuses others ("Scale firmware speaks protocol 2; this DFYOM knows 1: update DFYOM or flash the matching sketch."). Unknown `key=value` pairs in `HELLO` are ignored, so later firmware may add fields within `proto=1`.

The protocol's contract lives in code (`src/core/run/scale/protocol.ts`, Zod schemas for `HELLO` and `P`, parsed with `parseWith`, [error-handling](../conventions/error-handling/README.md)); the file's header links here.

### 2.3 Reference sketch

Shipped in the repo as `firmware/dfyom-scale/dfyom-scale.ino` (one Arduino sketch, `SPDX-License-Identifier: GPL-3.0-or-later`, the repo's licence) with a header listing wiring per board:

- **RP2040** (arduino-pico core): quadrature on two adjacent GPIOs through a PIO program, `res_nm` from a `#define` the user sets for the scale (5000 by default).
- **ESP32**: the PCNT peripheral.
- **AVR**: pin-change interrupts, `O` when the edge rate passes about 20 kHz.
- **Capacitive** (`cap24`) behind a `#define`, after [DRQ1](#questions-for-the-user) if wanted.

The sketch is not built in CI (it needs board toolchains); its protocol behaviour is mirrored by the TypeScript **virtual scale** ([§ 3.8](#38-virtual-scale)), which the parser and routine tests use, and a golden transcript (`src/core/run/scale/__fixtures__/session-v1.txt`) both are checked against ([DRQ9](#questions-for-the-user)).

### 2.4 Picking the port

- The scale has its own port, separate from the controller's. **DFYOM never probes ports by itself:** opening an unknown port resets many boards (a GRBL board, a 3D printer), so the user picks the scale's port.
- **Where:** Run's Calibration tab (DF215, [run.md § Tool panels in tabs](../modes/run.md#tool-panels-in-tabs-df215)) gets a **Scale** row: a port select from `run.ports.scan` without the controller's port, a refresh, **Connect scale** / **Disconnect**; connected: the chip "Scale · 5 µm · /dev/cu.usbmodem2101", the live reading, and a **Check** that jogs the chosen axis 5 mm ([§ 3.1](#31-setup)).
- **Remembered per library machine** by USB serial number (path as fallback) in app settings (`scaleDevice`), reconnected when the Run window opens and the device is present; never the controller's port.
- **Process:** the scale is read in the **machine host** beside the controller (only the host loads `serialport`, [run-machine.md § Serial transport](../modes/run-machine.md#serial-transport)), through a second `SerialPorts.open`. The routine then reads the controller's status and the scale in one process with one clock. Core stays headless: the parser, the routine and the maths are in `src/core/run/scale/`.
- **Lost scale:** the port closes or no `P` line arrives for 1 s while streaming → the scale is disconnected ("Scale disconnected."); a running scale calibration stops its jog (jog cancel) and ends with the reason; nothing else is affected.

## 3. The routine

Run navigator → Calibration tab → **Scale calibration…**, enabled with a scale connected; an end-placed dialog like the repeatability test's.

### 3.1 Setup

| Field              | Default                                                                                                                                                                                                                                   | Range                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| **Axis**           | X                                                                                                                                                                                                                                         | X, Y, Z ([DRQ5](#questions-for-the-user))  |
| **Start / End**    | (machine coordinates) the axis' work area ([run.md § Work area](../modes/run.md#work-area-rv7)) less 5 mm at each end; **Use this position** takes the current position for either, so the user can limit the range to the scale's length | inside the work area, ≥ 20 mm apart        |
| **Targets**        | 6                                                                                                                                                                                                                                         | 3–21                                       |
| **Runs**           | 3 (ISO 230-2 uses 5)                                                                                                                                                                                                                      | 1–10                                       |
| **Feed**           | the lower of 500 mm/min and half the axis' max rate (`$110`–`$112`)                                                                                                                                                                       | 50 mm/min up to the axis' max rate         |
| **Settle**         | 0.5 s after Idle, then 0.5 s of samples                                                                                                                                                                                                   | 0.2–5 s each                               |
| **Overtravel**     | 2 mm (each target is approached from beyond it, so the last move ends in the direction measured)                                                                                                                                          | 0.5–10 mm, more than the expected backlash |
| **Scale accuracy** | from the user, e.g. "±5 µm + 5 µm/m" (optional; bounds the result, [§ 3.5](#35-the-maths))                                                                                                                                                | –                                          |
| **Temperature**    | empty (optional, °C)                                                                                                                                                                                                                      | –                                          |

The targets are spread evenly over Start–End with a small fixed offset per target (deterministic, up to ± a quarter of the spacing) so that they do not all fall on the same phase of the lead screw's pitch (ISO 230-2's reason for non-uniform spacing). The dialog shows the targets, the moves and the time ("36 stops, about 5 min").

**Check** (also the routine's first step): the axis jogs +5 mm and back; the scale must change by 5 mm ± 5 % in either sign. The sign becomes the scale's direction for the session; outside the band: "The scale moved 0.000 mm for 5 mm of X: is it on X, is the head fixed, is the resolution right (5 µm)?" (`run.state`, rule `scaleCheck`).

### 3.2 Safety

The routine moves a real machine, so it follows [run.md § Safety](../modes/run.md#safety) as DF221's and RV8's routines do:

- **Gates:** connected, **homed** in this connection (targets are machine coordinates; not while the position is unverified), **Idle**, no job, **spindle off**, a library machine chosen (results are kept per machine), a scale connected and checked.
- **Clear of the stock:** for X and Y, Z first rises to the machine top (`machineTopZ`) and stays there; for Z (DRQ5) the range is what the user set with **Use this position**, never below it, and the pre-flight asks to take the bit out.
- **Inside the travel:** every target ± overtravel inside the work area and the soft limits; refused before any move otherwise (`run.travel`).
- **Pre-flight** on a real machine, every time: "The machine moves X from 5 to 295 mm and back 3 times at 500 mm/min, about 5 min. Keep clear and keep a hand on the emergency stop." Confirm **Calibrate**. One confirmation for the whole routine, as RV8.
- **Stop:** the dialog's **Stop calibration** is a jog cancel (the position stays valid); the footer's **Stop** resets (position lost, home again). **Pause is refused** ("use Stop"): a feed hold cancels a GRBL jog anyway. Any alarm, a lost controller or scale connection, or a jog that does not end in time (its length at its feed × 2 + 10 s) ends the routine with the reason; samples taken so far are kept as a partial result, not offered for apply.
- **Agents:** the routine is motion, so on a real connection it is UI only ([run.md § 2](../modes/run.md#2-who-may-command-a-real-connection-q50)); agents may run it on the virtual machine ([§ 4](#4-agent-api)).

### 3.3 Motion

Each move is a GRBL **jog** in machine coordinates (`$J=G53 G90 X<target> F<feed>`), sent by the host as DF221's seek does, other axes standing. A jog rather than a streamed `G1` program because it is cancellable without losing the position (`0x85`), GRBL refuses it beyond the soft limits, and the host waits for Idle between moves anyway. A run is: to Start − overtravel, then each target upward (stop, measure), to End + overtravel, then each target downward (stop, measure); repeated **Runs** times. Machine position for each stop is the status report's `MPos` at Idle (the commanded target, checked equal within 1 µm).

### 3.4 Measurement

At each stop: wait for Idle (a fresh `?` every 20 ms, as DF221), wait **Settle**, then average the `P` lines of the sample window (50 Hz stream: 25 samples).

- **Noise:** the window's standard deviation over 2 counts → the stop is marked `noisy` (vibration, a loose head, electrical noise).
- **Drift:** the window's first-to-last change over 2 counts → wait another window, up to 3 s; still drifting → `unsettled` (a slowly creeping axis, a thermal effect).
- **Lost counts:** any `E`, `O` or `N` flag during the run, or Start read again at the end of a run more than max(10 µm, 3σ) away from its first reading → the run is marked `countsLost` ("The scale lost counts or the head slipped during run 2: check the head bracket and the feed."). A machine that lost steps shows the same symptom; the advice names both.
- A run with a mark is shown but left out of the suggestion unless the user includes it.

### 3.5 The maths

In `src/core/run/scale/analysis.ts`, pure functions with `Result` for refusals. Per stop: commanded position p (machine coordinates), measured position m (scale, sign-corrected, mm).

- **Scale (steps/mm):** least-squares fit m = a + b·p over every accepted stop (both directions in equal numbers, so the reversal error cancels). The axis moves b mm per commanded mm; **new steps/mm = old ÷ b** (= old × commanded ÷ measured). Shown as the scale error (b − 1) in % and in µm over the measured span, with the fit's standard error and the scale's own accuracy bound. A change is **suggested** only when the span's error is over 10 µm and over 3 standard errors; otherwise "Within tolerance: nothing to correct."
- **Reversal error (backlash) B:** per target i, the mean deviation approaching upward minus the mean approaching downward; reported as the mean B̄ and the largest |Bᵢ|. GRBL 1.1 cannot compensate it: advice names the usual causes (nut preload, coupling set screws, belt tension, bearing end play) and that climb vs. conventional milling matters more on such an axis. No compensation in DFYOM ([DRQ7](#questions-for-the-user)).
- **Positioning error along the travel (linearity):** the residuals of the fit per target and direction; E = the spread (max − min) of the bidirectional mean residuals after the scale correction. A periodic pattern with the screw's lead shows pitch error. Chart only: GRBL 1.1 has no pitch-error compensation.
- **Repeatability:** per target and direction the sample standard deviation sᵢ over runs (needs ≥ 2 runs); reported as the largest sᵢ and ISO 230-2's 4·s.
- Values in µm with the scale's resolution as the last digit; the suggested setting with 3 decimals (`$100=399.120`), the old value from the controller's `$$`.

### 3.6 Results and apply

The dialog's result view:

- **Chart** (SVG, the app's chart conventions): deviation (µm) over position (mm), upward and downward runs as two series with their means, ±2s bands, the fitted scale line; a toggle shows the residuals after the scale correction.
- **Numbers:** scale error and the suggested `$100` (axis' setting), the controller's current value; reversal B̄ and max; E; repeatability; marks (noisy, unsettled, lost counts); temperature.
- **Apply `$100=399.120`** ([DRQ2](#questions-for-the-user)): a confirm "Write $100=399.120 to the controller (was 400.000) and to the library machine?" Confirm **Write**. The host writes the setting in Idle, reads `$$` again and checks it took; main updates the library machine's steps/mm for that axis (`library.machine.update`, an effect like every library edit) and the controller snapshot ([DF231](../architecture/library.md#controller-settings-snapshot-df231)). The result keeps the old value and offers **Restore $100=400.000** with the same confirm. Refused for a change over 5 % ("A 6 % change is not calibration: check microstepping, pulleys and the lead first."), with a running job, not Idle, or a partial result. A plan whose machine copy sets steps/mm then differs from the controller: the [settings check](../modes/run-machine.md#settings-check) says so and the user updates the plan's copy as today.
- **Copy line** is always there beside Apply (the calibration cut's and DF221's pattern), for the user who sets the controller with another tool.
- After an apply: **Verify** runs the routine again with one run, to show the residual scale error.

### 3.7 History

App settings `scaleCalibration` per library machine id and axis, newest last, at most 50 ([ui.md § Settings](../conventions/ui.md#settings); not copied into plans), as `calibration` and `homingRepeatability` are: date, axis, the scale's `HELLO`, the setup, per stop the commanded position, mean, s and n, the marks, the results, the controller's value before, the value applied (if any), temperature. The dialog lists them (date, scale error, B̄, E) and draws one earlier result beside the current one to compare. The Library machine's Controller tab may show the last date per axis (later, [DRQ6](#questions-for-the-user)).

### 3.8 Virtual scale

For tests, the demo and simulation mode:

- **Emulator:** per axis an optional **axis error model** maps commanded to physical position (scale error, backlash, a sinusoidal pitch error of a given lead and amplitude, random repeatability noise, seeded), on top of the existing homing scatter ([grbl.md § Homing scatter and lost steps](../architecture/grbl.md#homing-scatter-and-lost-steps-rv8)). The virtual machine keeps none by default; the e2e seam `DFYOM_TEST_AXIS_ERROR=<json>` sets one.
- **Virtual scale device:** a TypeScript implementation of the protocol ([§ 2](#2-the-scale-device-protocol)) behind the same `SerialPorts` port, reading the emulator's physical position with a resolution, noise and optional injected faults (lost counts, `N`). In the port list as "Virtual scale" while connected to the virtual machine; the Calibration tab's Scale row offers it there.

## 4. Agent API

Agents read and analyse, and run the routine on the virtual machine; on a real connection the routine is motion and UI only ([run.md § 2](../modes/run.md#2-who-may-command-a-real-connection-q50)).

| Command                              | Kind   | Agents                                                                                         | Notes                                                                                                                                                                                               |
| ------------------------------------ | ------ | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run.scale.get`                      | query  | yes (also from scripts: added to `RUN_READS`)                                                  | The scale connection (port, `HELLO`, connected), the latest reading and flags, the last results per axis for the connection's machine                                                               |
| `run.calibration.scale.start`        | job    | **virtual machine only**; real: `permission.denied` (UI only)                                  | `{ axis, start?, end?, targets?, runs?, feedRate?, settle?, overtravel? }`; on the virtual machine without a connected scale it uses the virtual scale. `job.wait` returns the result (output only) |
| `run.scale.open` / `run.scale.close` | effect | UI commands, not agent tools (a real port is the user's choice, [§ 2.4](#24-picking-the-port)) | –                                                                                                                                                                                                   |
| `run.calibration.scale.apply`        | effect | UI command, not an agent tool (writes a controller setting, [DRQ2](#questions-for-the-user))   | `{ axis, value }`; also the Restore                                                                                                                                                                 |

**`tools/list` cost (measured 2026-12-06 on `e4cf8014`):** `--tools all` 115,026 of 120,000 chars (155 tools); code mode 18,231 of 20,000 (37 tools; every `run` tool is listed there, [llm-api.md § Listings](../architecture/llm-api.md#listings-tools-code-all)). Estimate: `run_scale_get` about 0.25 K (a query with `{}`; outputs are not listed) and `run_calibration_scale_start` about 0.75 K (eight optional numbers and the axis enum, terse descriptions; `run_job_check` is 0.6 K, `run_machine_jog` 0.86 K) → **≈ 1.0 K**: `all` ≈ 116.0 K, code mode ≈ 19.2 K of 20 K. Target **≤ +1.1 K**, measured in DR4; over it, `run.calibration.scale.start` takes only `{ axis, runs? }` with the dialog's defaults.

## 5. Slices

Ordered; each updates its docs first (this proposal's sections move into `docs/modes/run-scale-calibration.md` at DR0), keeps `npm run check` green, and runs every Electron e2e with hidden windows ([testing.md § App](../conventions/testing.md#app-playwright-for-electron)).

| Slice   | Scope                                                                                                                                                                                                                                           | Tests                                                                                                                                                                                               |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **DR0** | Docs: this proposal accepted → `docs/modes/run-scale-calibration.md`; run.md § 7 amended if DRQ2 is (a); glossary terms (Linear scale, Reversal error, Abbe error, Cosine error, Positioning error)                                             | docs lint                                                                                                                                                                                           |
| **DR1** | Protocol in core: `src/core/run/scale/protocol.ts` (parse `HELLO`/`P`/`ERR`, commands, version check), the **virtual scale device** and the golden transcript; `firmware/dfyom-scale/dfyom-scale.ino` (RP2040 PIO first, or the DRQ1 kind)      | parser: every line kind, malformed lines, `proto=2` refused, wrap of `t_us`; virtual device against the transcript                                                                                  |
| **DR2** | The scale in the machine host: `ScaleTransport` over `SerialPorts`, `run.scale.open/close`, `run.scale.get`, lost-scale watchdog; Calibration tab's Scale row (port select without the controller's port, live reading, remembered per machine) | host tests over a loopback (open, stream, port closed, silent 1 s); `ScaleRow.test.tsx` with axe; hidden e2e `run-scale.e2e.ts`: connect the virtual scale, the reading follows a jog               |
| **DR3** | Emulator axis error model (`DFYOM_TEST_AXIS_ERROR`) and the maths (`analysis.ts`: fit, reversal, residuals, repeatability, thresholds, the suggestion)                                                                                          | analysis on synthetic data: a known 0.3 % scale error found within its standard error, a 40 µm backlash, a pitch sine, noise; emulator mapping tests                                                |
| **DR4** | The routine: host action `scaleSweep` (Check, jogs, settle, sampling, noise/drift/lost-count marks, Stop, timeouts), the job `run.calibration.scale.start`, permission rows; `tools/list` measured                                              | `scale-sweep.test.ts` on the emulator with the virtual scale: the injected errors recovered, Stop keeps the position, alarm and lost scale end with partial results, real target refused for agents |
| **DR5** | The dialog: setup, pre-flight, progress, result chart and numbers, Copy line; history (`scaleCalibration`)                                                                                                                                      | `ScaleCalibrationDialog.test.tsx` (setup ranges, result, history, axe); hidden e2e `run-scale-calibration.e2e.ts`: injected 0.5 % X error → the suggested `$100` within 0.05 %                      |
| **DR6** | Apply and Restore (DRQ2): the host's checked `$` write with read-back, library machine and snapshot update, Verify                                                                                                                              | host test: write, read back, a refused write leaves the old value; e2e: apply on the virtual machine, the settings check and the library follow                                                     |
| **DR7** | Hardware: the user's scale and MCU on the real machine; a dated research note with the results ([testing.md § Real machine](../conventions/testing.md#real-machine))                                                                            | real-machine steps (connect scale, Check, one axis, apply, Verify)                                                                                                                                  |

Later, not in these slices: the live scale read-out in Run's position panel (DRQ4), Z (DRQ5 b), capacitive scales (DRQ1).

## Questions for the user

Each with a recommendation; "DRQ ok" takes them all.

1. **DRQ1 – Which scale kind first.** (a) Quadrature (glass or magnetic) via an RP2040 Pico. (b) Capacitive 24-bit. (c) Both. _Recommendation: (a),_ unless the scale the user orders is capacitive: "5 µm resolution" points to a glass scale, and capacitive scales are too coarse and drift too much to calibrate steps/mm. Which scale and MCU did you order or plan to?
2. **DRQ2 – Writing `$100`–`$102`.** Today DFYOM never writes GRBL settings except DF221's temporary `$20`/`$21` ([run.md § 7](../modes/run.md#7-what-dfyom-never-does-on-a-real-machine), Q219). (a) An exception for this routine: a confirmed write of one steps/mm setting with read-back, Restore, ≤ 5 % change, UI only. (b) Copy line only, as the dimension test and DF221's `$130`. _Recommendation: (a),_ with the copy line kept beside it: the user wants the machine calibrated, the write is one Idle-time EEPROM setting the user confirms, and the old value is one click away.
3. **DRQ3 – Defaults.** 6 targets, 3 runs, 500 mm/min, 0.5 s settle + 0.5 s samples, 2 mm overtravel. _Recommendation: yes;_ about 5 min for 300 mm on a 3020. ISO 230-2's 5 runs as an option.
4. **DRQ4 – Live read-out in the position panel.** Show the scale's reading (and its difference to the machine position) beside the axis it is on. _Recommendation: later,_ after DR5; the Calibration tab's Scale row already shows the live reading for mounting and checking.
5. **DRQ5 – Z.** (a) X and Y first, Z later with a user-set bottom and the bit out. (b) Z in the first routine. _Recommendation: (a);_ a vertical scale mount is harder to make rigid, and Z travel on a 3020 is short.
6. **DRQ6 – Library view.** Show the last scale calibration per axis on the Library machine's Controller tab. _Recommendation: later_ (a line, after DR5).
7. **DRQ7 – Backlash and pitch compensation in DFYOM.** GRBL 1.1 has neither; DFYOM could compensate in the post-processor (reversal moves, a pitch table). _Recommendation: no,_ measure and advise only: compensation in the post fights the controller's planner and jogs, and grblHAL (`$160`–`$162` backlash) is the better place when wanted.
8. **DRQ8 – Temperature.** _Recommendation:_ an optional temperature field kept with each result; no compensation.
9. **DRQ9 – Firmware in CI.** _Recommendation:_ not built in CI; the TypeScript virtual scale and the golden transcript test the protocol; the sketch is checked by hand on the user's board in DR7.
10. **DRQ10 – Name in the UI.** "Scale" (device) and "Scale calibration" (routine), because "DRO" is the position read-out in DFYOM. _Recommendation: yes._

## Risks

- **A wrong result applied:** a slipped head or a flexing bracket gives a plausible but wrong scale. Mitigated by the Check, the lost-count marks, the 5 % cap, Restore and Verify.
- **Missed counts on an AVR** at rapid jogs between calibrations: the session's offsets are taken per routine (the Check re-references), and the start re-read catches counts lost during a run.
- **Two serial devices:** a user picks the controller's port as the scale: the controller's port is not listed, and a device that does not answer `HELLO` in 3 s is closed ("Not a DFYOM scale: no HELLO reply.").
