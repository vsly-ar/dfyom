# DFYOM – Design For Your Own Manufacturing

DFYOM is a free, open-source desktop app for hobbyists and small shops who run prosumer CNC routers. You **design** a part in terms of what your machine can actually cut, **plan** how to cut it with the tools you own, and **run** the program on your GRBL machine from the same app. Everything you can do in the window, an LLM agent can do too, through MCP or a command line.

![Design mode: a plywood lid with a profile, holes repeated by Clones, a chamfer and vent slots](docs/images/design.png)

> **Status: pre-alpha.** Expect rough edges and breaking changes. The project file format can change without a migration path, so don't rely on DFYOM for files you need to keep. Real-machine support has been tested on very few machines so far.

## Machine safety

DFYOM sends motion commands to a real machine. A wrong program, a wrong zero or a software bug can break tools, ruin stock or hurt you.

- **Check every program before you cut**, in the Plan view and in the program itself.
- **Do an air cut first:** spindle off, Z zero raised above the stock.
- **Stay at the machine** while it moves, and keep a **hardware emergency stop** within reach. The app's Stop button is not an emergency stop.
- Try new plans on the built-in **virtual machine** before you run them on hardware.

The full rules DFYOM follows for real connections are in [Run mode § Safety](docs/modes/run.md#safety).

## What it does today

### Design

- **Stock first:** you start from a stock block or sheet in a library and add cutting operations to it: facing, pockets, profiles with tabs, drilling, chamfers and engraved lines. You don't draw free-form CAD geometry.
- **Faces and shapes:** operations work on any of the six faces. Shapes are made of lines and arcs, drawn in a Shape Editor or imported from SVG. Measure and snap help you place them.
- **Features:** holes (simple, counterbored, countersunk, slotted) with ISO metric fastener tables, patterns with presets (for example heatsink fins), and Clones (grid, arc, offset and mirror copies).
- **Design for manufacturing (DFM) checks** warn you about things your tools can't cut, such as sharp inside corners. Parts can be split into pieces with joints when they don't fit the machine.
- **Reference models:** import an STL, place it on the stock and recreate it with operations. DFYOM can take sections of it and compare the simulated cut against it.

### Plan

- Setups are derived from the faces you cut, one per direction, with a work zero and alignment points.
- Tools are picked from your library, and a feeds-and-speeds calculator suggests values for your machine.
- Toolpaths: offset clearing with islands, profiles with lead-in arcs and G2/G3 moves, drilling, chamfers, an optional roughing pass, and safe links between operations.
- Workholding: toe clamps, vises, screws and fixture plates for each setup. Every move is checked against them and against the tool holder before export.
- G-code export for **GRBL 1.1**, with tool-change and setup instructions in the program.

![Plan mode: one setup with eight operations and their toolpaths, plan checks on the right](docs/images/plan.png)

### Run

- **Virtual machine:** a built-in GRBL emulator. You can home, jog, zero, probe and run whole programs without hardware, so you can try Run mode safely.
- **Real machine:** a GRBL 1.1 controller over USB serial. You can home, jog, use "Go to", set the work zero, probe Z with a touch plate, probe X/Y edges and corners, and run with feed hold, overrides, tool-change prompts and resume after a lost connection.
- **Machine setup help:** calibration cuts, homing repeatability tests, a work area check, and stock or bed surface maps with Z compensation.
- **External G-code:** you can stream a file made by another CAM program.

![Run mode: the program streaming to the virtual machine at 20× speed](docs/images/run.png)

### Agents (LLM-first)

Every command in the app is also an MCP tool. An agent can create and edit designs, build plans, export G-code and run programs on the virtual machine. It can work headless (`dfyom mcp`) or attach to the running app and see your actions as you work. The CLI (`dfyom <command> <json>`, `dfyom batch`) exposes the same commands. On a **real** machine agents can only read, wait, pause and stop. Starting motion always takes a person at the app. Details: [docs/architecture/llm-api.md](docs/architecture/llm-api.md).

### Known gaps

- Real-machine features are tested mainly against the virtual machine. Checks on real hardware are still in progress, so far on a single machine.
- Only GRBL 1.1 controllers are supported. grblHAL extras, FluidNC and other controllers are not.
- Only 2.5D machining: no 3D surfacing, no STEP import yet.
- No installers. Packaged builds exist only as local, unsigned macOS app bundles.
- English only.

Planned work: [docs/roadmap.md](docs/roadmap.md).

<details>
<summary>Dark theme</summary>

![Plan mode in the dark theme](docs/images/plan-dark.png)

</details>

## Getting started

### Requirements

- **Node.js ≥ 22.12** (see `.nvmrc`) and npm.
- **macOS** is where DFYOM is developed and used day to day. **Linux** runs the full test suite in CI, including the end-to-end tests of the app. **Windows** is untested.
- For a real machine: a GRBL 1.1 controller on USB serial with homing switches.

### Build and run from source

```sh
git clone https://github.com/vsly-ar/dfyom.git
cd dfyom
npm install        # also enables the git hooks (.githooks/)
npm run dev        # start the app with hot reload
```

`npm run build` writes a production build to `out/`. `npm run package` builds an unpacked `DFYOM.app` on macOS ([packaging](docs/conventions/packaging.md)).

### Try it without a machine

Create a project, add a part and a few operations, then switch to **Plan** and generate the toolpaths. In **Run**, choose **Virtual machine** under Connection, connect and home it, set the work zero, then start the run. The time scale setting runs programs faster than real time.

### Connect an agent

**Help → Connect an agent…** in the app shows the commands for your installation, with copy buttons. For example, in Claude Code:

```sh
claude mcp add --scope user dfyom -- <path-to>/dfyom mcp --connect   # attach to the running app
```

Use `mcp` without `--connect` for a headless instance with its own projects. Other MCP clients take the same command. When you run from source, the `dfyom` command is `node out/main/cli.js` after `npm run build`. See [Connect an agent](docs/architecture/llm-api.md#amendment-hardening-a4-launcher-and-connect-an-agent).

## Documentation

Start with the [vision](docs/vision.md) and the [principles](docs/principles.md). The [docs index](docs/README.md) lists everything else: mode docs, architecture and decisions.

## Contributing

Issues and pull requests are welcome: bug reports, machine reports (which controller, did it work?) and ideas.

- **Docs before code:** every feature is documented before it is built, and the doc changes in the same commit as the code ([documentation conventions](docs/conventions/documentation.md)).
- Run `npm run check` (typecheck, lint, format check, tests) before you commit. CI runs it too ([testing](docs/conventions/testing.md)).
- Fallible code follows the [error-handling conventions](docs/conventions/error-handling/README.md). Use [industry-standard CNC terms](docs/glossary.md).
- Leave the version alone: it changes only at a release, and other builds show their commit ([versioning](docs/conventions/versioning.md)).

## License

[GPL-3.0-or-later](LICENSE) – see [ADR 0014](docs/decisions/0014-gpl-3-or-later-license.md). The vendored 2D geometry module bundles MIT-licensed Rust crates: [vendor/cavalier-contours/THIRD-PARTY-NOTICES.txt](vendor/cavalier-contours/THIRD-PARTY-NOTICES.txt).
