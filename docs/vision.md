# Vision

Status: accepted

**DFYOM – Design For Your Own Manufacturing** is a desktop app for people who own one or more CNC machines for subtractive manufacturing. It is made for **hobbyists and small businesses**, such as a shop running prosumer routers, rather than for CAM experts. It lets them design parts they can actually make, then plan and automate the manufacturing process.

## Three modes

1. **Design** – design parts that can be made on the machines you actually have. You start from stock and cutting operations, not from free-form CAD. → [modes/design.md](modes/design.md)
2. **Plan** – turn designed parts into concrete setups, tool changes and passes for specific machines and tools. Optimize, simulate and export G-code. → [modes/plan.md](modes/plan.md)
3. **Run** – run the G-code on the machine or in a simulation, with probing and calibration. The direction goes beyond it: sensors, external devices, automation ([not built yet](roadmap.md#run-devices-and-automation)). → [modes/run.md](modes/run.md)

## LLM agents as first-class users

What a person can do with a project, an LLM agent can do too, through MCP or a command line: design, plan, export and run in the simulation. Setting a real machine in motion is left to a person ([principles.md §1](principles.md#1-safety)). Agents and people can work on the same project at the same time. → [principles.md §2](principles.md#2-llm-first)

## Project model

- One project can contain **multiple parts** and **multiple plans**.
- Stock, tools, machines and workholding devices come from **libraries** (see [glossary.md](glossary.md)).

## How it is built

- Stack: Electron + TypeScript + React ([decisions/0001-electron-typescript-react.md](decisions/0001-electron-typescript-react.md)).
- Principles that shape every feature: [principles.md](principles.md).
