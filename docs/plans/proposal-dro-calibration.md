# Proposal: axis calibration with a linear scale (DRO) in Run

Status: draft, **on hold until the user's scale arrives** (ordered about 2026-12-06; user: "well if I order now, it'll arrive in a week or more, so don't plan much now."); DRQ1, DRQ2, DRQ6 and DRQ7 decided by the user 2026-12-06 · Tracked as hardening [DF232](hardening.md#intake-user-feedback-goes-here) · Builds on: [run-calibration.md](../modes/run-calibration.md) (calibration cuts: the dimension test's scale suggestion), [run.md § Work area calibration (DF221)](../modes/run.md#work-area-calibration-df221) (a host-run routine of jogs with status polling), [run-machine.md § Homing repeatability (RV8)](../modes/run-machine.md#homing-repeatability-rv8) (statistics, stored results), [run-machine.md § Serial transport](../modes/run-machine.md#serial-transport) and [§ Ports and the port picker](../modes/run-machine.md#ports-and-the-port-picker), [run-machine.md § Settings check](../modes/run-machine.md#settings-check), [library.md § Controller settings snapshot (DF231)](../architecture/library.md#controller-settings-snapshot-df231) (bookkeeping on a library machine) · Compensation: [grbl.md § Post-processor](../architecture/grbl.md#post-processor-task-211), [run-surface.md § Following the map](../modes/run-surface.md#following-the-map) (the precedent: a block rewrite between the program and the post), [grbl.md § Resumed programs](../architecture/grbl.md#resumed-programs-hardening-df129) · Rules: [run.md § Safety](../modes/run.md#safety) · Agent API: [llm-api.md § Listings](../architecture/llm-api.md#listings-tools-code-all) · Standard: ISO 230-2 (positioning accuracy and repeatability of numerically controlled axes; terms and test cycle only, no text copied) · Last updated: 2026-12-06

The user's question (Telegram 2026-12-06), verbatim: "side question - If I order one DRO with 5µm resolution and connect it with an MCU, and attach it to one axis at a time, can we do some sort of calibration of the axis of my my machine in the Run mode?"

The user's answers to the first draft (Telegram 2026-12-06), verbatim:

- On the results and compensation ([DRQ6](#questions-for-the-user), [DRQ7](#questions-for-the-user)): "Can we record the calibration data to the machine's profile in the app itself? Maybe for backlash/linearity/pitch compensation in gcode."
- On the scale ([DRQ1](#questions-for-the-user)): "Product Type: Linear Glass Scale Encoder / Measurement Accuracy: 5μm / Available Measuring Lengths: 100mm–2000mm (50mm increments) / Output Signal: TTL Square Wave / Connector: 9-Pin DB9 Connector / Signal Cable: 3M shielded … / Power Supply: AC 80V–260V, 50–60Hz"

Yes. A **linear scale** (the measuring part of a DRO kit) is clamped along one axis, a small MCU counts its signal and streams the position over USB serial, and DFYOM connects to that MCU as a second device beside the controller. A routine in Run's Calibration tab moves the axis to a set of targets across its travel, from both directions, waits until it stands still, reads the scale, and computes: the **steps/mm correction** (`$100`–`$102`), the **reversal error** (backlash; GRBL 1.1 has no backlash compensation), the **positioning error along the travel** (linearity, lead-screw pitch error) and the **repeatability**. The results are kept **in the library machine's profile** with their history ([§ 3.7](#37-results-in-the-machine-profile)), and an opt-in **gCode compensation** uses them to correct backlash and positioning error in the programs DFYOM writes ([§ 4](#4-gcode-compensation)). It complements the [dimension test](../modes/run-calibration.md#suggestions), which infers the scale from a cut part measured with calipers; the scale measures the machine directly, without cutting, to a few µm.

Naming: in DFYOM "DRO" already means the on-screen position read-out ([glossary](../glossary.md)). This proposal calls the device a **linear scale** (UI: "Scale") and the routine **scale calibration**; the user's word DRO stays in the intake row. Slice ids `DR`, question ids `DRQ`.

## 1. Hardware

### 1.1 Scale kinds

| Kind                                                           | Signal                                                                                                                                                                                                                               | Resolution / accuracy (typical)                                                              | For calibration                                                                                                                                         |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Glass linear scale** (optical, the common DRO kit scales)    | **Quadrature TTL**: channels A and B 90° apart (+ a reference mark), 5 V supply, often a DB9 plug; some output RS-422 differential (A, /A, B, /B). 20 µm grating, ×4 decoding → 5 µm per count. Rated speed typically up to 60 m/min | 5 µm (also 1 µm); accuracy class about ±5 µm + 5 µm/m over the length (check the data sheet) | **The user's kind ([DRQ1](#questions-for-the-user)).** Absolute counts, fast, robust                                                                    |
| **Magnetic scale** (magnetic tape + read head)                 | Quadrature TTL or RS-422, as above; 5 V                                                                                                                                                                                              | 5 µm or 1 µm; tape accuracy about ±10–30 µm/m                                                | Works with the same MCU and protocol; tape accuracy limits the steps/mm result more than glass                                                          |
| **Capacitive scale** ("Chinese caliper" scales, iGaging-style) | Synchronous clock + data, **1.5 V** logic: the 24-bit two-word protocol (≈ 50 Hz), or 6-digit BCD on some calipers; iGaging has its own 21-bit protocol                                                                              | 10 µm (0.01 mm) typical; accuracy about ±20–30 µm over 150–300 mm; drifts with humidity      | Not supported in these slices: coarse and drifting at the level of the errors measured; would need level shifting from 1.5 V and a decoder per protocol |

**Resolution is not accuracy.** The seller's "Measurement Accuracy: 5μm" is most likely the resolution (one count); the accuracy class of such scales is usually stated as ±(3–10) µm per metre or per length. The routine asks for the class and states the bound it puts on each result ([§ 3.5](#35-the-maths)).

### 1.2 MCU

| MCU                                                     | Quadrature counting                                                                                                                                   | Notes                                                                                                                                                        |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **RP2040** (Raspberry Pi Pico, about US$4–6)            | In hardware: a **PIO** state machine counts quadrature at MHz rates, independent of the CPU                                                           | **Chosen ([DRQ1](#questions-for-the-user)).** Native USB CDC; 3.3 V inputs, **not 5 V tolerant**: needs level shifting ([§ 1.4](#14-wiring-the-users-scale)) |
| ESP32 (S2/S3 for native USB, about US$5–10)             | The **PCNT** pulse-counter peripheral decodes quadrature in hardware                                                                                  | Possible later with the same protocol; 3.3 V, not 5 V tolerant                                                                                               |
| Arduino Uno / Nano (ATmega328P) or Leonardo / Pro Micro | Pin-change interrupts; fine at the routine's feeds (500 mm/min at 5 µm is 1,700 counts/s) but marginal at rapid jogs (5,000 mm/min ≈ 17,000 counts/s) | Possible later; missed counts at fast moves are the risk, which the routine detects ([§ 3.4](#34-measurement))                                               |

A quadrature scale must be counted **all the time** the axis moves (it is incremental): a count missed at a rapid move shifts every later reading. The device reports illegal transitions (both channels changed between two samples) as an error flag ([§ 2.2](#22-messages)).

### 1.3 The setup

| Part                                                                                                                                                        | Cost (2026, rough)  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| 5 µm glass scale with TTL output and DB9, measuring length ≥ the longest travel to calibrate (300–400 mm for a 3020; the user's model comes in 50 mm steps) | US$40–100           |
| Raspberry Pi Pico (or Pico W, unused radio)                                                                                                                 | US$4–6              |
| 74LVC245 (or 74LVC1T45 / TXS0108E) level shifter, or a resistor divider per signal                                                                          | US$1–3              |
| DB9 female socket with a metal hood, a small perfboard, a USB cable                                                                                         | US$5                |
| **Total**                                                                                                                                                   | **about US$50–115** |

**The display unit is not needed.** "Power Supply: AC 80V–260V" is the DRO **display console's** mains input; the scale itself runs on 5 V that the console supplies through the DB9. With the Pico, the scale's 5 V comes from the Pico's `VBUS` pin (USB 5 V; a glass scale draws about 50–150 mA, check the sheet). A console bought in a kit still helps as a cross-check while mounting.

### 1.4 Wiring the user's scale

**DB9 pinouts vary by maker and model: always check with the seller's sheet and a multimeter before powering the scale from the Pico.** The most common pinout of Chinese TTL glass scales (Sino KA-series and the many scales that copy it):

| DB9 pin | Signal        | To the Pico                                                                   |
| ------- | ------------- | ----------------------------------------------------------------------------- |
| 2       | 0 V           | `GND`                                                                         |
| 7       | +5 V          | `VBUS` (5 V)                                                                  |
| 6       | A             | level shifter → `GP2`                                                         |
| 8       | B             | level shifter → `GP3` (adjacent to A: the PIO program needs consecutive pins) |
| 9       | R (reference) | level shifter → `GP4`                                                         |
| 1, 3–5  | not connected | –                                                                             |
| shell   | cable shield  | `GND` at the Pico end only                                                    |

Other scales put 0 V and 5 V on other pins, swap A and B (harmless: the routine's Check finds the sign), or are RS-422 with /A, /B, /R on further pins (then an RS-422 receiver such as an AM26LV32 replaces the level shifter). Checking with a multimeter: with the scale unpowered, the supply pins often show a lower resistance between them than the signal pins; powered from a current-limited 5 V supply (100 mA), A and B each read about 0 V or about 5 V and change as the head is moved slowly by hand; R pulses once (or once every 50 mm on distance-coded scales) along the length. The sketch's `PINS` command prints the raw pin levels for the same check through the Pico ([§ 2.2](#22-messages)).

- **Level shifting:** A, B and R are 5 V TTL; the RP2040's inputs take 3.3 V at most. A **74LVC245 powered at 3.3 V** (its inputs tolerate 5 V) is the clean choice; a resistor divider per signal (e.g. 2.2 kΩ over 3.3 kΩ → 3.0 V) works at these rates. An open-collector output (rare) needs only a pull-up to 3.3 V instead.
- **Reference mark (R, also called Z or index):** a pulse at a fixed point of the glass. The sketch latches the count at each pass and reports it (`R` line). DFYOM uses it as a **lost-count check**: the count at the mark must be the same (± 1) every time the head passes it; a difference is the number of counts lost or gained. Absolute positioning from the mark is not needed (the routine works in relative readings).
- **Cable and noise:** the scale's 3 m shielded cable stays shielded up to the DB9; the shield (the connector's shell) goes to the Pico's ground at that end only. Route the cable away from the stepper and spindle (VFD) cables; keep the leads between the DB9 and the Pico short. Noise shows as quadrature errors (`E`), which the routine reports.

### 1.5 Mounting

- **Parallel to the axis' motion.** A tilt θ between scale and motion reads short by L(1 − cos θ) ≈ L·θ²/2 (**cosine error**): 0.5 mm out over 300 mm gives 0.4 µm, harmless; 3 mm out gives 15 µm. Align the body to the axis by jogging along it with a dial indicator or calipers against the body at both ends, within about 0.5 mm.
- **Near the tool's line of motion.** A scale offset h from the tool sees the carriage's pitch or yaw angle α as h·α (**Abbe error**): 50 mm offset × 20 arcsec (0.1 mrad) is 5 µm. Mount the read head on the spindle mount or the gantry carriage close to the spindle, the body on the bed at the height of the work.
- **Rigid, temporary fixtures.** The body clamped to the bed (T-slot clamps or a steel bar: a 3020's aluminium bed does not hold a magnetic base; a steel plate under it does), the read head on a short stiff bracket. A bracket that flexes reads as backlash. The head's cable strain-relieved so it does not pull the head.
- **One axis at a time** (the user's plan): the routine calibrates the axis the scale is on and asks which one ([§ 3.1](#31-setup)).

### 1.6 Temperature

Aluminium grows 23 µm/m/K, steel lead screws 11.5, glass scales about 8–10. With a 5 K difference between the machine and the scale over 300 mm the result moves by up to about 20 µm (0.007 %). Run the routine with the machine and the scale at room temperature (not right after long cutting), keep the room temperature with the result (an optional field), and compare results taken at similar temperatures. No temperature compensation ([DRQ8](#questions-for-the-user)).

## 2. The scale device protocol

A small, versioned, line-based ASCII protocol over **USB CDC serial**, so any MCU and any scale kind look the same to DFYOM. USB carries its own CRC, so lines have no checksum; a malformed line is counted and dropped.

### 2.1 Transport

- 115200 baud (ignored by native-USB CDC, used by USB–UART bridges), 8N1, lines end with `\n` (a `\r` before it is ignored), at most 96 characters, ASCII.
- The device starts silent after power-up or a port open and answers commands; unasked it sends only the position stream once started and `R` lines.
- Opening the port may reset the MCU (DTR on Arduino boards, as GRBL boards do): DFYOM waits up to 3 s for the `HELLO` reply, sending it again every 500 ms.

### 2.2 Messages

Host → device:

| Command       | Reply                                                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `HELLO`       | `DFYOM-SCALE proto=1 fw=<semver> kind=<quad\|other> res_nm=<int> ref=<0\|1> name=<text without spaces>` (e.g. `res_nm=5000` for 5 µm per count; `ref=1` when R is wired) |
| `STREAM <hz>` | `OK STREAM <hz>`; then `P` lines at that rate (1–200 Hz; `0` stops). Default after `HELLO`: stopped                                                                      |
| `GET`         | one `P` line                                                                                                                                                             |
| `ZERO`        | `OK ZERO`: the count becomes 0 (DFYOM uses its own offsets; sent only from the live read-out's Zero)                                                                     |
| `PING`        | `PONG <t_us>`                                                                                                                                                            |
| `PINS`        | `# PINS A=<0\|1> B=<0\|1> R=<0\|1>`: raw input levels, for the wiring check ([§ 1.4](#14-wiring-the-users-scale))                                                        |

Device → host:

| Line                       | Meaning                                                                                                                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `P <t_us> <count> <flags>` | Device time in µs (32-bit, wraps), the signed count, flags: `-` none, or letters: `E` quadrature error since the last line, `O` count rate over the device's limit, `N` no signal (cable off) |
| `R <t_us> <count>`         | The reference mark passed; the count latched at its rising edge                                                                                                                               |
| `ERR <code> <text>`        | A refused command (`unknown`, `range`, `busy`)                                                                                                                                                |
| `# <text>`                 | Diagnostic; ignored by DFYOM except `# PINS`, logged at debug level                                                                                                                           |

Position in mm = count × `res_nm` / 10⁶. Counts are integers so no rounding enters before the maths. **Versioning:** `proto` is an integer; DFYOM accepts the versions it knows and refuses others ("Scale firmware speaks protocol 2; this DFYOM knows 1: update DFYOM or flash the matching sketch."). Unknown `key=value` pairs in `HELLO` are ignored, so later firmware may add fields within `proto=1`.

The protocol's contract lives in code (`src/core/run/scale/protocol.ts`, Zod schemas for `HELLO`, `P` and `R`, parsed with `parseWith`, [error-handling](../conventions/error-handling/README.md)); the file's header links here.

### 2.3 Reference sketch

Shipped in the repo as `firmware/dfyom-scale/dfyom-scale.ino` (one Arduino sketch for the arduino-pico core, `SPDX-License-Identifier: GPL-3.0-or-later`, the repo's licence) with a header showing the wiring of [§ 1.4](#14-wiring-the-users-scale): quadrature on `GP2`/`GP3` through a PIO program, R on `GP4` by interrupt, `res_nm` from a `#define` (5000 by default). ESP32 (PCNT) and AVR (interrupts) variants may follow behind `#if` with the same protocol.

The sketch is not built in CI (it needs a board toolchain); its protocol behaviour is mirrored by the TypeScript **virtual scale** ([§ 3.8](#38-virtual-scale)), which the parser and routine tests use, and a golden transcript (`src/core/run/scale/__fixtures__/session-v1.txt`) both are checked against ([DRQ9](#questions-for-the-user)).

### 2.4 Picking the port

- The scale has its own port, separate from the controller's. **DFYOM never probes ports by itself:** opening an unknown port resets many boards (a GRBL board, a 3D printer), so the user picks the scale's port.
- **Where:** Run's Calibration tab (DF215, [run.md § Tool panels in tabs](../modes/run.md#tool-panels-in-tabs-df215)) gets a **Scale** row: a port select from `run.ports.scan` without the controller's port, a refresh, **Connect scale** / **Disconnect**; connected: the chip "Scale · 5 µm · /dev/cu.usbmodem2101", the live reading, and a **Check** that jogs the chosen axis 5 mm ([§ 3.1](#31-setup)).
- **Remembered per library machine** by USB serial number (path as fallback) in app settings (`scaleDevice`: which port is a local fact, not the machine's), reconnected when the Run window opens and the device is present; never the controller's port.
- **Process:** the scale is read in the **machine host** beside the controller (only the host loads `serialport`, [run-machine.md § Serial transport](../modes/run-machine.md#serial-transport)), through a second `SerialPorts.open`. The routine then reads the controller's status and the scale in one process with one clock. Core stays headless: the parser, the routine, the maths and the compensation are in `src/core/run/scale/` and `src/core/post/`.
- **Lost scale:** the port closes or no `P` line arrives for 1 s while streaming → the scale is disconnected ("Scale disconnected."); a running scale calibration stops its jog (jog cancel) and ends with the reason; nothing else is affected.

## 3. The routine

Run navigator → Calibration tab → **Scale calibration…**, enabled with a scale connected; an end-placed dialog like the repeatability test's.

### 3.1 Setup

| Field              | Default                                                                                                                                                                                                                                   | Range                                           |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| **Axis**           | X                                                                                                                                                                                                                                         | X, Y; Z later ([DRQ5](#questions-for-the-user)) |
| **Start / End**    | (machine coordinates) the axis' work area ([run.md § Work area](../modes/run.md#work-area-rv7)) less 5 mm at each end; **Use this position** takes the current position for either, so the user can limit the range to the scale's length | inside the work area, ≥ 20 mm apart             |
| **Targets**        | 6; 11 when the result is meant for pitch compensation (a toggle "For compensation", [§ 4](#4-gcode-compensation))                                                                                                                         | 3–41                                            |
| **Runs**           | 3 (ISO 230-2 uses 5)                                                                                                                                                                                                                      | 1–10                                            |
| **Feed**           | the lower of 500 mm/min and half the axis' max rate (`$110`–`$112`)                                                                                                                                                                       | 50 mm/min up to the axis' max rate              |
| **Settle**         | 0.5 s after Idle, then 0.5 s of samples                                                                                                                                                                                                   | 0.2–5 s each                                    |
| **Overtravel**     | 2 mm (each target is approached from beyond it, so the last move ends in the direction measured)                                                                                                                                          | 0.5–10 mm, more than the expected backlash      |
| **Scale accuracy** | from the user, e.g. "±5 µm + 5 µm/m" (optional; bounds the result, [§ 3.5](#35-the-maths))                                                                                                                                                | –                                               |
| **Temperature**    | empty (optional, °C)                                                                                                                                                                                                                      | –                                               |

The targets are spread evenly over Start–End with a small fixed offset per target (deterministic, up to ± a quarter of the spacing) so that they do not all fall on the same phase of the lead screw's pitch (ISO 230-2's reason for non-uniform spacing). The dialog shows the targets, the moves and the time ("36 stops, about 5 min").

**Check** (also the routine's first step): the axis jogs +5 mm and back; the scale must change by 5 mm ± 5 % in either sign. The sign becomes the scale's direction for the session; outside the band: "The scale moved 0.000 mm for 5 mm of X: is it on X, is the head fixed, is the resolution right (5 µm)?" (`run.state`, rule `scaleCheck`). With `ref=1` the Check also passes the reference mark once if it lies within the range, to learn its count.

### 3.2 Safety

The routine moves a real machine, so it follows [run.md § Safety](../modes/run.md#safety) as DF221's and RV8's routines do:

- **Gates:** connected, **homed** in this connection (targets are machine coordinates; not while the position is unverified), **Idle**, no job, **spindle off**, a library machine chosen (results are kept on it), a scale connected and checked.
- **Clear of the stock:** for X and Y, Z first rises to the machine top (`machineTopZ`) and stays there.
- **Inside the travel:** every target ± overtravel inside the work area and the soft limits; refused before any move otherwise (`run.travel`).
- **Pre-flight** on a real machine, every time: "The machine moves X from 5 to 295 mm and back 3 times at 500 mm/min, about 5 min. Keep clear and keep a hand on the emergency stop." Confirm **Calibrate**. One confirmation for the whole routine, as RV8.
- **Stop:** the dialog's **Stop calibration** is a jog cancel (the position stays valid); the footer's **Stop** resets (position lost, home again). **Pause is refused** ("use Stop"): a feed hold cancels a GRBL jog anyway. Any alarm, a lost controller or scale connection, or a jog that does not end in time (its length at its feed × 2 + 10 s) ends the routine with the reason; samples taken so far are kept as a partial result, not offered for apply or compensation.
- **Agents:** the routine is motion, so on a real connection it is UI only ([run.md § 2](../modes/run.md#2-who-may-command-a-real-connection-q50)); agents may run it on the virtual machine ([§ 5](#5-agent-api)).

### 3.3 Motion

Each move is a GRBL **jog** in machine coordinates (`$J=G53 G90 X<target> F<feed>`), sent by the host as DF221's seek does, other axes standing. A jog rather than a streamed `G1` program because it is cancellable without losing the position (`0x85`), GRBL refuses it beyond the soft limits, and the host waits for Idle between moves anyway. A run is: to Start − overtravel, then each target upward (stop, measure), to End + overtravel, then each target downward (stop, measure); repeated **Runs** times. Machine position for each stop is the status report's `MPos` at Idle (the commanded target, checked equal within 1 µm).

### 3.4 Measurement

At each stop: wait for Idle (a fresh `?` every 20 ms, as DF221), wait **Settle**, then average the `P` lines of the sample window (50 Hz stream: 25 samples).

- **Noise:** the window's standard deviation over 2 counts → the stop is marked `noisy` (vibration, a loose head, electrical noise).
- **Drift:** the window's first-to-last change over 2 counts → wait another window, up to 3 s; still drifting → `unsettled` (a slowly creeping axis, a thermal effect).
- **Lost counts:** any `E`, `O` or `N` flag during the run, an `R` count that differs from the learned one by more than 1, or Start read again at the end of a run more than max(10 µm, 3σ) away from its first reading → the run is marked `countsLost` ("The scale lost counts or the head slipped during run 2: check the head bracket, the cable and the feed."). A machine that lost steps shows the same symptom at Start but not at the mark; the advice says which.
- A run with a mark is shown but left out of the suggestion and the compensation unless the user includes it.

### 3.5 The maths

In `src/core/run/scale/analysis.ts`, pure functions with `Result` for refusals. Per stop: commanded position p (machine coordinates), measured position m (scale, sign-corrected, mm).

- **Scale (steps/mm):** least-squares fit m = a + b·p over every accepted stop (both directions in equal numbers, so the reversal error cancels). The axis moves b mm per commanded mm; **new steps/mm = old ÷ b** (= old × commanded ÷ measured). Shown as the scale error (b − 1) in % and in µm over the measured span, with the fit's standard error and the scale's own accuracy bound. A change is **suggested** only when the span's error is over 10 µm and over 3 standard errors; otherwise "Within tolerance: nothing to correct."
- **Reversal error (backlash) B:** per target i, the mean deviation approaching upward minus the mean approaching downward; reported as the mean B̄ and the largest |Bᵢ|. GRBL 1.1 cannot compensate it; DFYOM's [backlash compensation](#4-gcode-compensation) uses B̄.
- **Positioning error along the travel (linearity, pitch):** the residuals of the fit per target, the two directions' means averaged (the bidirectional mean, backlash removed); E = their spread (max − min). A periodic pattern with the screw's lead shows pitch error. These residuals are the [pitch table](#4-gcode-compensation).
- **Repeatability:** per target and direction the sample standard deviation sᵢ over runs (needs ≥ 2 runs); reported as the largest sᵢ and ISO 230-2's 4·s. It is the floor under any compensation: errors below it cannot be corrected.
- Values in µm with the scale's resolution as the last digit; the suggested setting with 3 decimals (`$100=399.120`), the old value from the controller's `$$`.

### 3.6 Results and apply

The dialog's result view:

- **Chart** (SVG, the app's chart conventions): deviation (µm) over position (mm), upward and downward runs as two series with their means, ±2s bands, the fitted scale line; a toggle shows the residuals after the scale correction (what pitch compensation would correct).
- **Numbers:** scale error and the suggested `$100` (axis' setting), the controller's current value; reversal B̄ and max; E; repeatability; marks (noisy, unsettled, lost counts); temperature.
- **Saved** to the library machine when the routine ends normally ([§ 3.7](#37-results-in-the-machine-profile)); a partial result is saved marked `partial`.
- **Apply `$100=399.120`** ([DRQ2](#questions-for-the-user), still open): a confirm "Write $100=399.120 to the controller (was 400.000) and to the library machine?" Confirm **Write**. The host writes the setting in Idle, reads `$$` again and checks it took (DF233's `run.settings.write`, [run-grbl-settings.md](../modes/run-grbl-settings.md), backup included); main updates the library machine's steps/mm for that axis (`library.machine.update`) and the controller snapshot ([DF231](../architecture/library.md#controller-settings-snapshot-df231)). The result keeps the old value and offers **Restore $100=400.000** with the same confirm. Refused for a change over 5 % ("A 6 % change is not calibration: check microstepping, pulleys and the lead first."), with a running job, not Idle, or a partial result. A plan whose machine copy sets steps/mm then differs from the controller: the [settings check](../modes/run-machine.md#settings-check) says so and the user updates the plan's copy as today.
- **Copy line** is always there beside Apply (the calibration cut's and DF221's pattern), for the user who sets the controller with another tool.
- After a steps/mm change: **Verify** runs the routine again (the same targets) so the compensation gets a table measured at the new setting ([§ 4](#4-gcode-compensation)).
- **Use for compensation** (after a normal end, [§ 4](#4-gcode-compensation)).

### 3.7 Results in the machine profile

**Decided by the user ([DRQ6](#questions-for-the-user)):** the results live in the library machine's profile, not in app settings.

- **Field:** a machine item may carry `scaleCalibration` `{ x?, y?, z? }`, each the axis' results, **newest last, at most 20** (the oldest dropped; a result chosen for compensation is never dropped while chosen). Shape (`src/core/library/scale-calibration.ts`): `{ id, measuredAt, partial, scale: { hello, accuracy? }, setup: { start, end, targets, runs, feed, settle, overtravel }, stepsPerMm (the controller's `$10n` at the time), stops: { p, dir, run, mean, s, n, marks }[], result: { scaleError, stepsPerMmSuggested?, reversalMean, reversalMax, linearity, repeatability, residuals: { p, e }[] }, applied?: { from, to, at }, temperature? }`.
- **Bookkeeping, not a value**, as DF231's `controllerSettings`: stored after the values, returned by `library.machine.get`/`.list` (output schemas only), not copied into plan snapshots, ignored by the "library changed" compare and the machine key; `library.machine.update` neither takes nor drops it. Written by the routine's end (`Library.addScaleCalibration`, one library write at the file's revision, the usual change event; not undoable, like every library edit). **Optional, no migration**, no `schemaVersion` change ([pre-alpha rule](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)).
- **Library window:** the machine page gets a **Calibration** tab: per axis the last result (date, scale error, B̄, E, repeatability, the chart), the history list (date, scale error, B̄, E; select one to draw it beside the current), **Delete** per result, **Use for compensation**, and the compensation switch ([§ 4](#4-gcode-compensation)). Viewable offline.
- The calibration cuts' `calibration` and the repeatability test's `homingRepeatability` stay in app settings (not moved by this proposal).

### 3.8 Virtual scale

For tests, the demo and simulation mode:

- **Emulator:** per axis an optional **axis error model** maps commanded to physical position (scale error, backlash, a sinusoidal pitch error of a given lead and amplitude, random repeatability noise, seeded), on top of the existing homing scatter ([grbl.md § Homing scatter and lost steps](../architecture/grbl.md#homing-scatter-and-lost-steps-rv8)). The virtual machine keeps none by default; the e2e seam `DFYOM_TEST_AXIS_ERROR=<json>` sets one.
- **Virtual scale device:** a TypeScript implementation of the protocol ([§ 2](#2-the-scale-device-protocol)) behind the same `SerialPorts` port, reading the emulator's physical position with a resolution, noise, a reference mark and optional injected faults (lost counts, `N`). In the port list as "Virtual scale" while connected to the virtual machine.
- **Simulation mode** ([run-simulation.md](../modes/run-simulation.md)): the simulated stock is cut by the physical (error-model) motion, so with an error model a compensated program cuts the design and an uncompensated one shows the error: the demo of [§ 4](#4-gcode-compensation).

## 4. gCode compensation

**Decided by the user ([DRQ7](#questions-for-the-user)):** "Maybe for backlash/linearity/pitch compensation in gcode." GRBL 1.1 compensates neither, so DFYOM corrects the coordinates it writes. Outline only; the detailed design is written at DR7, once real measurements show what is worth correcting.

- **Not the mean scale error:** that belongs in GRBL's steps/mm (`$100`–`$102`), which every move, jog and probe uses. Compensation corrects only what steps/mm cannot: reversal, and the residual along the travel after the linear fit.
- **Model:** a machine **value** `compensation?: { enabled, axes: { x?, y?, z? } }` (each axis: backlash B̄, a pitch table of `(p, e)` points in machine coordinates with its measured range, the result id, date and the `$10n` it was measured at); copied into plan snapshots like any machine value, so plans follow it on update. Optional, no migration. **Use for compensation** in the Library Calibration tab fills it from a stored result; the switch **Compensate in gCode** is off by default.
- **Where:** a pure block rewrite in core (`src/core/post/axis-compensation.ts`) between `toMachiningProgram` and the post, after `applyHeightMap`, as the [surface map](../modes/run-surface.md#following-the-map) does. Run applies it at the live G54 (`run.job.check`/`start`); `plan.export` applies backlash always and pitch only with a `workZero`. Plan programs, calibration cuts and quick cuts; not external gCode files. A header comment lists what was applied.
- **Backlash (the standard approach):** track the commanded direction per axis; while an axis last moved in −, offset its coordinates by −B; at each reversal write a take-up move of B along that axis; split arcs at their X/Y extremes (they stay `G2`/`G3`); a preload move on the clearance plane at the start, after each tool-change pause and after a resume lead-in, so the direction state is known; the zero's approach direction recorded with `run.workZero.set`; `G53` lines not compensated.
- **Pitch / linearity:** piecewise-linear table per axis; each line split at the table points it crosses (exact between points); arcs linearised (sagitta ≤ 0.002 mm) while it is on; the correction anchored at the work zero (the zero the operator set stays exact).
- **Refused** (a new code `run.compensation`): the table is **stale** (the controller's or the machine's steps/mm changed since the measurement), a steps/mm change is still outstanding (pitch), the program leaves the **measured range** (pitch), no work zero (pitch, export), a partial result; a correction within the repeatability is skipped.
- **Shown nominal:** the estimate, the 3D scenes and previews show the nominal program; the pre-flight counts the added lines.
- **Tests:** goldens of compensated programs; an oracle that runs the compensated program on the emulator with the same axis error model and finds the physical path equal to the nominal within 2 µm; simulation mode e2e (compensated pocket matches the design).
- **Risks:** a wrong value makes parts worse than none (off by default, header comment, staleness rules); backlash under cutting load differs from the unloaded measurement; tables go stale without any setting changing (belts, nuts); more lines when pitch is on.

## 5. Agent API

Agents read and analyse, and run the routine on the virtual machine; on a real connection the routine is motion and UI only ([run.md § 2](../modes/run.md#2-who-may-command-a-real-connection-q50)).

| Command                              | Kind   | Agents                                                                                         | Notes                                                                                                                                                                                               |
| ------------------------------------ | ------ | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run.scale.get`                      | query  | yes (also from scripts: added to `RUN_READS`)                                                  | The scale connection (port, `HELLO`, connected), the latest reading and flags                                                                                                                       |
| `run.calibration.scale.start`        | job    | **virtual machine only**; real: `permission.denied` (UI only)                                  | `{ axis, start?, end?, targets?, runs?, feedRate?, settle?, overtravel? }`; on the virtual machine without a connected scale it uses the virtual scale. `job.wait` returns the result (output only) |
| `library.machine.get` / `.list`      | query  | yes                                                                                            | `scaleCalibration` and `compensation` in the output (output schemas: no listing cost)                                                                                                               |
| `library.machine.update`             | effect | yes                                                                                            | `values.compensation` (the switch and the parts) as any machine value                                                                                                                               |
| `library.machine.compensation.use`   | effect | UI command, not an agent tool (an agent sets `compensation` through `library.machine.update`)  | `{ id, axis, resultId, backlash, pitch }`                                                                                                                                                           |
| `run.scale.open` / `run.scale.close` | effect | UI commands, not agent tools (a real port is the user's choice, [§ 2.4](#24-picking-the-port)) | –                                                                                                                                                                                                   |
| `run.calibration.scale.apply`        | effect | UI command, not an agent tool (writes a controller setting, [DRQ2](#questions-for-the-user))   | `{ axis, value }`; also the Restore                                                                                                                                                                 |

`run.job.start`, `run.job.check` and `plan.export` take no new argument: compensation follows the machine's switch, and their results gain a `compensation` summary (output only).

**`tools/list` cost (measured 2026-12-06 on `e4cf8014`):** `--tools all` 115,026 of 120,000 chars (155 tools); code mode 18,231 of 20,000 (37 tools; every `run` tool is listed there, [llm-api.md § Listings](../architecture/llm-api.md#listings-tools-code-all)). Estimate: `run_scale_get` about 0.25 K and `run_calibration_scale_start` about 0.75 K (eight optional numbers and the axis enum; `run_job_check` is 0.6 K, `run_machine_jog` 0.86 K); `compensation` in `library_machine_update`'s `values` about 0.4 K (`all` only: the library area is not in code mode's core). → **`all` ≈ +1.4 K (≈ 116.4 K), code mode ≈ +1.0 K (≈ 19.2 K of 20 K).** Targets ≤ +1.5 K and ≤ +1.1 K, measured in DR4 and DR7; over them, `run.calibration.scale.start` takes only `{ axis, runs? }`.

## 6. Slices

Ordered; each updates its docs first (this proposal's sections move into `docs/modes/run-scale-calibration.md` and, from DR7, `docs/modes/axis-compensation.md` at DR0), keeps `npm run check` green, and runs every Electron e2e with hidden windows ([testing.md § App](../conventions/testing.md#app-playwright-for-electron)).

| Slice   | Scope                                                                                                                                                                                                                                                                                                                   | Tests                                                                                                                                                                                                                                                              |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **DR0** | Docs: this proposal accepted → the two mode docs; run.md § 7 amended if DRQ2 is (a); [library.md](../architecture/library.md) gains the two machine fields; glossary terms (Linear scale, Reference mark, Reversal error, Abbe error, Cosine error, Positioning error, Backlash compensation, Pitch error compensation) | docs lint                                                                                                                                                                                                                                                          |
| **DR1** | Protocol in core: `src/core/run/scale/protocol.ts` (parse `HELLO`/`P`/`R`/`ERR`/`# PINS`, commands, version check), the **virtual scale device** and the golden transcript; `firmware/dfyom-scale/dfyom-scale.ino` (RP2040 PIO, the § 1.4 wiring)                                                                       | parser: every line kind, malformed lines, `proto=2` refused, wrap of `t_us`; virtual device against the transcript                                                                                                                                                 |
| **DR2** | The scale in the machine host: `ScaleTransport` over `SerialPorts`, `run.scale.open/close`, `run.scale.get`, lost-scale watchdog; Calibration tab's Scale row (port select without the controller's port, live reading, pin check, remembered per machine)                                                              | host tests over a loopback (open, stream, port closed, silent 1 s); `ScaleRow.test.tsx` with axe; hidden e2e `run-scale.e2e.ts`: connect the virtual scale, the reading follows a jog                                                                              |
| **DR3** | Emulator axis error model (`DFYOM_TEST_AXIS_ERROR`) and the maths (`analysis.ts`: fit, reversal, residuals, repeatability, thresholds, the suggestion)                                                                                                                                                                  | analysis on synthetic data: a known 0.3 % scale error found within its standard error, a 40 µm backlash, a pitch sine, noise; emulator mapping tests                                                                                                               |
| **DR4** | The routine: host action `scaleSweep` (Check, jogs, settle, sampling, noise/drift/lost-count marks with the reference mark, Stop, timeouts), the job `run.calibration.scale.start`, permission rows; `tools/list` measured                                                                                              | `scale-sweep.test.ts` on the emulator with the virtual scale: the injected errors recovered, Stop keeps the position, alarm and lost scale end with partial results, real target refused for agents                                                                |
| **DR5** | Results in the machine profile: `scaleCalibration` bookkeeping (`Library.addScaleCalibration`, at most 20 per axis), the routine's dialog (setup, pre-flight, progress, chart, Copy line), the Library window's **Calibration** tab (last result, history, compare, delete)                                             | library tests (stored, capped, not in plan copies, not a "library changed"); `ScaleCalibrationDialog.test.tsx`, `MachineCalibrationTab.test.tsx` (axe); hidden e2e: injected 0.5 % X error → the suggested `$100` within 0.05 %, the result in the Library offline |
| **DR6** | Apply and Restore (DRQ2): the host's checked `$` write with read-back (built in DF233: `run.settings.write`), library machine and snapshot update, Verify                                                                                                                                                               | host test: write, read back, a refused write leaves the old value; e2e: apply on the virtual machine, the settings check and the library follow                                                                                                                    |
| **DR7** | Compensation: the detailed design written ([§ 4](#4-gcode-compensation)), then sliced (model and switch, backlash, pitch, Run and export integration)                                                                                                                                                                   | to be planned                                                                                                                                                                                                                                                      |
| **DR8** | Hardware: the user's glass scale and Pico on the real machine (wiring check with `PINS`, X and Y calibrated, `$100`/`$101` applied, Verify, a test cut with and without compensation measured with calipers); a dated research note ([testing.md § Real machine](../conventions/testing.md#real-machine))               | real-machine steps                                                                                                                                                                                                                                                 |

Later, not in these slices: the live scale read-out in Run's position panel (DRQ4), Z (DRQ5), other MCUs and scale kinds, compensation for external gCode files.

## Questions for the user

Each open one with a recommendation; "DRQ ok" takes them all.

1. **DRQ1 – Which scale kind and MCU.** _Decided by the user (2026-12-06):_ "Product Type: Linear Glass Scale Encoder / Measurement Accuracy: 5μm / … / Output Signal: TTL Square Wave / Connector: 9-Pin DB9 Connector / Signal Cable: 3M shielded …". A quadrature TTL glass scale on an RP2040 Pico, 5 V supply from `VBUS`, A/B/R level-shifted to 3.3 V; the display unit (the AC supply) is not needed ([§ 1.3](#13-the-setup), [§ 1.4](#14-wiring-the-users-scale)). Capacitive scales are not supported in these slices.
2. **DRQ2 – Writing `$100`–`$102`.** _Decided by the user (2026-12-06):_ "Writing GRBL settings - no problem, we can eventually manage the GRBL settings from the app like gSender does, it will be a nice feature to have for the users." The confirmed write of [§ 3.6](#36-results-and-apply) (read-back, Restore, ≤ 5 % cap, UI only, copy line beside it) is allowed; run.md § 7 is amended at DR0. A general "manage GRBL settings from the app" feature is a separate future proposal (hardening [DF233](hardening.md#intake-user-feedback-goes-here)); DR6 uses its write path when it exists, or the narrow write above until then.
3. **DRQ3 – Defaults.** 6 targets (11 "for compensation"), 3 runs, 500 mm/min, 0.5 s settle + 0.5 s samples, 2 mm overtravel. _Recommendation: yes;_ about 5 min (9 min for 11 targets) over 300 mm on a 3020. ISO 230-2's 5 runs as an option.
4. **DRQ4 – Live read-out in the position panel.** Show the scale's reading (and its difference to the machine position) beside the axis it is on. _Recommendation: later,_ after DR5; the Calibration tab's Scale row already shows the live reading for mounting and checking.
5. **DRQ5 – Z.** (a) X and Y first, Z later with a user-set bottom and the bit out. (b) Z in the first routine. _Recommendation: (a);_ a vertical scale mount is harder to make rigid, and Z travel on a 3020 is short. Z backlash compensation follows once Z can be measured.
6. **DRQ6 – Where results live.** _Decided by the user (2026-12-06):_ "Can we record the calibration data to the machine's profile in the app itself?" In the library machine's profile as bookkeeping (as DF231's controller snapshot), per axis with the last 20 dated results, viewable in the Library machine page's Calibration tab ([§ 3.7](#37-results-in-the-machine-profile)); not in app settings.
7. **DRQ7 – Compensation in DFYOM.** _Decided by the user (2026-12-06):_ "Maybe for backlash/linearity/pitch compensation in gcode." The recommendation (no) was not taken: backlash and pitch compensation in the export from the machine profile, opt-in per machine, header comment, refused when stale or out of range; outlined in [§ 4](#4-gcode-compensation), designed in detail at DR7.
8. **DRQ8 – Temperature.** _Recommendation:_ an optional temperature field kept with each result; no compensation.
9. **DRQ9 – Firmware in CI.** _Recommendation:_ not built in CI; the TypeScript virtual scale and the golden transcript test the protocol; the sketch is checked by hand on the user's Pico in DR8.
10. **DRQ10 – Name in the UI.** "Scale" (device) and "Scale calibration" (routine), because "DRO" is the position read-out in DFYOM. _Recommendation: yes._

## Risks

- **A wrong result applied:** a slipped head or a flexing bracket gives a plausible but wrong scale. Mitigated by the Check, the reference-mark and lost-count marks, the 5 % cap, Restore and Verify.
- **Wrong wiring:** a DB9 pinout that differs from the common one puts 5 V on a signal pin or a 5 V signal on the Pico. Mitigated by the wiring check before powering ([§ 1.4](#14-wiring-the-users-scale)) and the 74LVC245's 5 V-tolerant inputs.
- **Two serial devices:** a user picks the controller's port as the scale: the controller's port is not listed, and a device that does not answer `HELLO` in 3 s is closed ("Not a DFYOM scale: no HELLO reply.").
- **Compensation:** [§ 4](#4-gcode-compensation).
