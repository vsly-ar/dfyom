# DFYOM – Design For Your Own Manufacturing

DFYOM is a free, open-source desktop app for hobbyists and small shops who run prosumer CNC routers. You **design** a part in terms of what your machine can actually cut, **plan** how to cut it with the tools you own, and **run** the program on your GRBL machine from the same app. An LLM agent can design, plan and simulate with the same commands, through MCP or a command line; only a person starts a real machine.

![Design mode: a plywood lid with a profile, holes repeated by Clones, a chamfer and vent slots](docs/images/design.png)

> **Status: pre-alpha.** Expect rough edges and breaking changes. The project file format can change without a migration path, so don't rely on DFYOM for files you need to keep. Run mode has been used on one real machine so far, and many of its newer functions only on the simulated one.

## Machine safety

DFYOM sends motion commands to a real machine. A wrong program, a wrong zero or a software bug can break tools, ruin stock or hurt you.

- **Check every program before you cut**, in the Plan view and in the program itself.
- **Do an air pass first:** **Start run?** offers **Air pass**, the same program raised above the stock with the spindle off. A spindle you switch by hand stays yours to switch off.
- **Stay at the machine** while it moves, and keep a **hardware emergency stop** within reach. The app's Stop button is not an emergency stop.
- **Practise in the simulation** before you run a new plan on hardware. A clean simulation does not prove a real cut: cutting forces, deflection and the strength of your workholding are not simulated.
- **Enter your clamps and the size of your tool holder** (collet nut). The collision checks know only what is in the setup and the library.

The full rules DFYOM follows for real connections are in [Run mode § Safety](docs/modes/run.md#safety).

## What it does today

### Design

- **Stock first:** you start from a block of stock, typed in or taken from your library, and add cutting operations to it: facing, pockets, profiles with tabs, drilling, lines, chamfers and fillets. There is no free-form CAD modelling.
- **Faces and shapes:** operations work on any of the six faces, and most of them on a plane tilted from a face. Shapes are made of lines, arcs and curves, drawn in the Shape Editor or imported from SVG or DXF.
- **Features:** bolt holes (simple, counterbored, countersunk, slotted) with ISO metric fastener tables, patterns with presets (for example heatsink fins), engraved patterns, text, and Clones (grid, arc, offset and mirror copies).
- **Design for manufacturing (DFM) checks** warn you about things your tools can't cut, such as sharp inside corners.
- **Reference models:** import an STL or STEP model, place it on the stock and recreate it with operations. DFYOM suggests operations for holes, pockets, outlines and even slopes, and compares the part or the simulated cut with the model.
- **Large parts** (experimental): split a part into pieces with joints.

More: [Design mode](docs/modes/design.md).

### Plan

- Setups follow from the faces you cut, one per direction, each with a work zero and alignment points.
- Tools come from your library, and a feeds-and-speeds calculator suggests values for your tool, material and machine.
- Toolpaths: offset clearing with islands, roughing with a bigger tool, profiles with lead-in arcs and G2/G3 moves, drilling, chamfers, evenly sloped floors, and low links between operations. Adaptive clearing is experimental.
- Workholding: toe clamps, vises, screws, blocks and fixture plates per setup. Toolpaths keep clear of the items you enter, and a collision with one blocks the export. The tool holder is checked too when its size is known.
- A simulation cuts the stock before any G-code is written, for setups from the top, from the bottom and on a tilted plane. Setups from the side are not simulated yet.
- G-code export for **GRBL 1.1**, with tool-change and setup instructions in the program. A program that would cut into the designed part is stopped with an error; continuing anyway is your decision.

More: [Plan mode](docs/modes/plan.md).

![Plan mode: one setup with eight operations and their toolpaths, plan checks on the right](docs/images/plan.png)

### Run

- **Simulation:** a built-in GRBL 1.1 emulator with a stock that is cut as the program runs. You can home, jog, zero, probe and run whole programs without hardware.
- **Real machine:** a GRBL 1.1 controller over USB serial, with homing switches. You can home, jog, go to a position, set the work zero, probe Z with a touch plate, probe edges and corners, and run with feed hold, overrides and tool-change prompts. After a lost connection, a guided recovery helps you find the zero again and resume.
- **Air pass** of a plan or a file, and an outline trace, before the first cut.
- **Machine setup help:** calibration cuts, a homing repeatability test, a work area check, and surface maps of the stock or the bed with Z compensation.
- **Quick cuts and external G-code:** face the stock, drill a hole or cut a line without a plan, or run a file made by another CAM program.
- **Laser** (experimental): marks with a diode laser beside the spindle.

More: [Run mode](docs/modes/run.md).

![Run mode: the program streaming to the virtual machine at 20× speed](docs/images/run.png)

### Agents (LLM-first)

The window and the agents use the same commands. An agent can create and edit designs, build plans, export G-code and run programs in the simulation, headless (`dfyom mcp`) or attached to the running app, where it sees your actions as you work. By default the MCP server offers a few tools with which an agent searches the commands and runs scripts of them; `--tools all` lists every command as a tool of its own. The command line has the same commands (`dfyom <command> <json>`, `dfyom batch`, `dfyom exec`).

On a **real** machine agents can only read, wait, pause and stop: starting motion always takes a person at the app. The app's own settings are not open to agents either. Details: [docs/architecture/llm-api.md](docs/architecture/llm-api.md).

### Known gaps

- Real hardware: one machine so far (see the status above). Laser marks, tiling and joints of split parts have not been proven on a machine.
- Only GRBL 1.1 controllers with homing are supported. grblHAL extras, FluidNC and other controllers are not.
- 2.5D machining, evenly sloped floors and tilted setups only: no curved 3D surfaces, no V-carving, no automatic nesting.
- No downloads or installers. You build the app yourself, for macOS or Linux; the builds are not signed.
- English only.

The plan for the first release: [alpha 0.7](docs/plans/alpha.md). Later work: [docs/roadmap.md](docs/roadmap.md).

<details>
<summary>Dark theme</summary>

![Plan mode in the dark theme](docs/images/plan-dark.png)

</details>

## Getting started

### Requirements

- **Node.js ≥ 22.12** (see `.nvmrc`) and npm.
- **macOS** or **Linux**. CI runs the test suite on Linux only, including the end-to-end tests of the app. **Windows** is untested and not packaged.
- For a real machine: a GRBL 1.1 controller on USB serial with homing switches.

### Build and run from source

```sh
git clone https://github.com/vsly-ar/dfyom.git
cd dfyom
npm install        # also enables the git hooks (.githooks/)
npm run dev        # start the app with hot reload
```

`npm run build` writes a production build to `out/`. `npm run package` builds the app for your own computer: `DFYOM.app` on macOS (Apple silicon), a folder with the program on Linux ([packaging](docs/conventions/packaging.md)).

### Try it without a machine

1. Create a project. Enter the size and material of the stock, then **Create part**.
2. In **Design**, add an operation, for example a pocket.
3. Your library starts empty. In **Plan**, add a machine (its travel and limits) and create the plan. **Add starter tools** gives you two flat end mills, a drill and a V-bit.
4. Generate the toolpaths and look at the plan's checks.
5. In **Run**, press **Simulate**. Home the simulated machine, then **Zero at stock corner**, then **Start run**. **Time scale** runs it faster than real time.

### Connect an agent

**Help → Connect an agent…** in the app shows the commands for your installation, with copy buttons. For example, in Claude Code:

```sh
claude mcp add --scope user dfyom -- <path-to>/dfyom mcp --connect   # attach to the running app
```

Use `mcp` without `--connect` for a headless instance with its own projects. Other MCP clients take the same command. When you run from source, the `dfyom` command is `node out/main/cli.js` after `npm run build`. See [Connect an agent](docs/architecture/llm-api.md#amendment-hardening-a4-launcher-and-connect-an-agent).

## Documentation

Start with the [vision](docs/vision.md) and the [principles](docs/principles.md). Each mode has an entry page: [Design](docs/modes/design.md), [Plan](docs/modes/plan.md) and [Run](docs/modes/run.md). The [docs index](docs/README.md) lists everything else.

## Contributing

Issues and pull requests are welcome: bug reports, machine reports (which controller, did it work?) and ideas.

- **Docs before code:** every feature is documented before it is built, and the doc changes in the same commit as the code ([documentation conventions](docs/conventions/documentation.md)).
- Run `npm run check` (typecheck, lint, format check, tests) before you commit. CI runs it too ([testing](docs/conventions/testing.md)).
- Fallible code follows the [error-handling conventions](docs/conventions/error-handling/README.md). Use [industry-standard CNC terms](docs/glossary.md).
- Leave the version alone: it changes only at a release, and other builds show their commit ([versioning](docs/conventions/versioning.md)).

## License

[GPL-3.0-or-later](LICENSE) – see [ADR 0014](docs/decisions/0014-gpl-3-or-later-license.md). The vendored 2D geometry module bundles MIT-licensed Rust crates: [vendor/cavalier-contours/THIRD-PARTY-NOTICES.txt](vendor/cavalier-contours/THIRD-PARTY-NOTICES.txt).
