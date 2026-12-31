/**
 * The plan → post contract: a machining program of one setup, controller-neutral.
 * Doc: docs/architecture/grbl.md#input-boundary
 *
 * Plain float64 data: lengths in mm in the setup's WCS (Z0 = stock top), feeds in mm/min,
 * spindle speeds in rpm. The post converts units and owns every text detail.
 */
import {
  MOVE_ROLES,
  type DrillMove,
  type FeedRole,
  type MoveRole,
  type RapidRole,
  type ToolpathToolType,
  type Vec3,
} from '../toolpath/model'
import type { TouchOffPlace } from '../plan/touch-off'
import type { Overreach } from '../toolpath/overreach'
import { expandDrill, PECK_CLEARANCE } from '../toolpath/stats'

/** The tool snapshot as the header, tool-change marker and pause message show it. */
export interface ProgramTool {
  readonly name: string
  /** DF712: the tool's identity for Run's "tool in the spindle" (`spindleToolKey`); not written. */
  readonly key?: string
  /** mm */
  readonly diameter: number
  /** For the tool-change message's type word (grbl.md#pause-messages-hardening-df63). */
  readonly type: ToolpathToolType
  /** Tapered ball end mill only: the ball Ø (mm) and the angle per side (degrees), for its description. */
  readonly tipDiameter?: number
  readonly taperAngle?: number
  /**
   * The tool's stickout in the plan (mm), set or recommended (hardening DF945), for the header tool
   * line and the tool-change messages; absent = not written
   * (grbl.md#pause-messages-hardening-df63).
   */
  readonly stickout?: number
  /** The focus of the program's laser work counts from this tool's tip: its stickout is exact. */
  readonly stickoutExact?: true
  /**
   * DF132 H6: the tool's own holder (a library tool's override), as the header's holder line
   * ("ER16 nut dia 32 x 18 mm, body dia 65 mm"); absent = the machine's (`workholding.holder`).
   */
  readonly holder?: string
  /**
   * DF860: the tool's max feed and max plunge rate (mm/min), held on every block of its
   * operations by `toMachiningProgram`; not written. Absent: no cap.
   * Doc: docs/architecture/feeds-speeds.md#tool-max-feed-hardening-df860
   */
  readonly maxFeed?: number
  readonly maxPlunge?: number
}

/**
 * A tool run's Z reference surface and touch-off spot (hardening DF69,
 * docs/modes/z-reference.md#exported-gcode): the post writes the run's Z shifted by −`level`, so
 * the operator zeroes Z on the surface, and rapids to the spot before the tool change pause.
 */
export interface ProgramZRef {
  /** As the program writes it: "the top face", "Facing 1 floor". */
  readonly label: string
  /** The surface's Z in the setup frame (mm, ≤ 0). */
  readonly level: number
  /** Touch-off spot (mm, WCS); absent: the workholding leaves none on the surface (DF1592). */
  readonly at?: readonly [number, number]
  /** The setup's up face (Z0 of the setup frame): no instruction lines, no first-tool pause. */
  readonly top: boolean
  /**
   * DF1692: the first export operation of the one that cuts this floor, whole in this program
   * before the tool change, when the spot is clear of every cut of the plan (`ToolRunZRef.floor`).
   */
  readonly floorFrom?: number
  /**
   * DF996: on the up face beside a faced surface, which the pause must not be mistaken for:
   * `uncut` when nothing has cut the spot by then, `lower` how much lower the faced one is (mm).
   */
  readonly stockTop?: {
    readonly uncut?: true
    readonly faced: string
    readonly lower?: number
  }
}

/**
 * `toolChange`: tool `number` (1, 2, … in order of first use) goes in; the first block of every
 * program is one. `spindle`: start (or change) the spindle at `rpm`, or stop it. `arc`: XY plane,
 * `i`/`j` = center − start (mm); a Z change makes it a helix; `to` equal to the start in X and Y
 * is a full circle.
 *
 * Hardening DF225 R2 (docs/architecture/grbl.md#line-map-hardening-df225-r2): every motion block
 * carries the `role` of the move it came from and `op`, the index of the export operation it
 * belongs to; the other blocks carry `op` when they belong to one (the export sets it on all of
 * its blocks; absent = no operation, e.g. a hand-built program). The gCode does not depend on
 * either: they reach Run through the post's line map (`PostedProgram`).
 *
 * `drill` (DF225 P1, docs/architecture/grbl.md#post-processor-seam-hardening-df225-p1): a whole
 * drill cycle, semantic (the toolpath's `DrillMove`, role `drill`). A post without canned cycles
 * expands it with `drillBlocks`; stats, checks and the surface map read it through the same
 * function.
 */
export type Block = (
  | {
      readonly kind: 'toolChange'
      readonly number: number
      readonly tool: ProgramTool
      /** The run's Z reference (DF69); absent = Z0 on the up face, no spot. */
      readonly zRef?: ProgramZRef
      /** DF1562: Z0 is on the setup's plane: no surface in it is level (`ToolRunZRef.onPlane`). */
      readonly onPlane?: { readonly below?: number }
      /**
       * DF978: where to touch off on the up face, for Run; the post does not write it
       * (docs/modes/z-reference.md#the-place-on-the-stock-top-df978).
       */
      readonly place?: TouchOffPlace
      readonly op?: number
    }
  | { readonly kind: 'spindle'; readonly rpm: number | 'off'; readonly op?: number }
  | { readonly kind: 'rapid'; readonly to: Vec3; readonly role: RapidRole; readonly op: number }
  | {
      readonly kind: 'feed'
      readonly to: Vec3
      readonly feed: number
      /**
       * The laser's `S` (DF234 LZ4): every feed while the laser is the head, and no other. 0: a
       * dark feed, a fill's overscan (LZ6).
       */
      readonly power?: number
      readonly role: FeedRole
      readonly op: number
    }
  | {
      readonly kind: 'arc'
      readonly to: Vec3
      readonly i: number
      readonly j: number
      readonly cw: boolean
      readonly feed: number
      readonly role: FeedRole
      readonly op: number
    }
  | DrillBlock
  /**
   * DF1359: the tool waits where the feed before it ended (a touch spot at its depth); `G4`.
   * Doc: docs/modes/surface-finish.md#the-dwell-move
   */
  | { readonly kind: 'dwell'; readonly seconds: number; readonly op: number }
  | { readonly kind: 'comment'; readonly text: string; readonly op?: number }
  /**
   * A stop the plan asks for before its operation (the skin pass, docs/modes/onion-skin.md#plan):
   * spindle off, up to the clearance height, then the program waits with `text`.
   */
  | {
      readonly kind: 'pause'
      readonly text: string
      readonly op?: number
      /** Up to the tool-change position (`toolChangeAt`) before it waits. */
      readonly lift?: boolean
      /** The program stays at this height or above from here on, as from a `head` block on. */
      readonly z?: number
    }
  /**
   * The working head changes (DF234 LZ4, docs/architecture/grbl.md#laser-marks): output off, up to
   * `z`, then the marker line `n` (`grbl/head-change.ts`). Between `head: 'laser'` and `'spindle'`
   * stand only rapids, feeds with a `power` and a constant Z, comments and air.
   */
  | {
      readonly kind: 'head'
      readonly head: 'laser' | 'spindle'
      readonly n: number
      /** The laser's name. */
      readonly name?: string
      /** mm: the tip stays at or above this Z around the change and to the program's end. */
      readonly z: number
      readonly op?: number
    }
  /** The laser's air assist; only while the laser is the head. */
  | { readonly kind: 'air'; readonly on: 'M7' | 'M8' | 'off'; readonly op?: number }
) & {
  /** Plan workbench PW7: the index of its pass in the export's passes (`ProgramExport.passes`). */
  readonly pass?: number
}

/** A drill cycle in the program (DF225 P1): the toolpath's `DrillMove` and its operation. */
export type DrillBlock = DrillMove & { readonly op: number }

/** A block that moves the tool along one line or arc. */
export type MotionBlock = Extract<Block, { kind: 'rapid' | 'feed' | 'arc' }>

const MM_PER_INCH = 25.4

/** How far above the last peck depth a peck cycle rapids back (mm): 0.02″ in inch programs. */
export function peckClearance(units: 'mm' | 'in'): number {
  return units === 'in' ? 0.02 * MM_PER_INCH : PECK_CLEARANCE
}

/**
 * A `drill` block as the rapid and feed blocks it runs (`expandDrill`, role `drill`, the block's
 * `op`): the one expansion the GRBL post writes and the stats, checks and surface map read
 * (docs/architecture/grbl.md#input-boundary, drill expansion).
 */
export function drillBlocks(
  b: DrillBlock,
  units: 'mm' | 'in',
): Extract<Block, { kind: 'rapid' | 'feed' }>[] {
  return expandDrill(b, peckClearance(units)).map((m) =>
    m.kind === 'rapid'
      ? { kind: 'rapid', to: m.to, role: m.role, op: b.op }
      : { kind: 'feed', to: m.to, feed: m.feed, role: m.role, op: b.op },
  )
}

/**
 * A line's role in a line map (`PostedProgram.role`, `ProgramExport.lineRoles`): `NO_ROLE` for a line
 * that does not move, else 1 + the role's index in `MOVE_ROLES`.
 */
export const NO_ROLE = 0

/** The line-map code of `role` (1 + its index in `MOVE_ROLES`). */
export function roleCode(role: MoveRole): number {
  return MOVE_ROLES.indexOf(role) + 1
}

/** The role of a line-map code; undefined for `NO_ROLE` or an unknown code. */
export function roleOfCode(code: number): MoveRole | undefined {
  return code === NO_ROLE ? undefined : MOVE_ROLES[code - 1]
}

/**
 * The post's output with its line map (DF225 R2, docs/architecture/grbl.md#line-map-hardening-df225-r2):
 * per line the index of the block it was written for (−1 for the header, the footer and the
 * post's own lines before a tool-change marker, so a `toolChange` block's first line is its
 * marker) and its role code (`NO_ROLE` for a line that does not move; the post's own moves get
 * the role they mean: the lifts `retract`, the move to the touch-off spot `traverse`).
 */
export interface PostedProgram {
  /** gCode lines without line ends. */
  readonly lines: string[]
  readonly block: Int32Array
  readonly role: Uint8Array
}

/**
 * How the stock sits for the program's setup (hardening DF58), for the header comments:
 * docs/architecture/grbl.md#setup-header-hardening-df58. Built by `setupHeader` (plan side).
 */
export interface SetupHeader {
  /** Position in machining order (1, 2, …) and the plan's setup count. */
  readonly number: number
  readonly count: number
  /** Part faces up (machine +Z), towards the operator (−Y) and on the right (+X): "bottom". */
  readonly up: string
  readonly front: string
  readonly right: string
  /** The move from setup 1's orientation ("flip about X"); absent for setup 1. */
  readonly fromFirst?: string
  /** The part corner at the work zero, besides the up face: "back left". */
  readonly corner: string
  /** Stock extents along machine X, Y, Z (mm). */
  readonly stock: Vec3
  /**
   * The work zero's offset from that corner along machine X, Y (mm; alignment phase 1,
   * docs/modes/alignment.md#export); absent = at the corner (the header as before).
   */
  readonly zero?: readonly [number, number]
  /** The alignment point the zero is on, by name. */
  readonly zeroOn?: string
  /**
   * Stock and part PF4: the part frame's corner the zero is on ("front left", as it lies on the
   * machine) and the part's name; `zero` then says how far it lies from the stock corner, so the
   * operator touches the stock corner and moves by the frame's position.
   */
  readonly zeroPart?: { readonly part: string; readonly corner: string }
  /**
   * Tiling (DF184): the tile's place in its group and the push before it (mm along the setup
   * axis, the stock moving towards −axis); docs/modes/tiling.md#run-t5.
   */
  readonly tile?: {
    readonly index: number
    readonly count: number
    readonly axis: 'x' | 'y'
    readonly push: number
  }
  /** Alignment points in cycle order: name and WCS X, Y (mm); absent or empty = none. */
  readonly alignment?: readonly { readonly name: string; readonly at: readonly [number, number] }[]
  /** DF832: the laser module is off while this setup is milled (docs/modes/module-clearance.md). */
  readonly moduleOff?: true
  /**
   * How far the program's tools reach past the stock sides (mm, hardening DF59); absent = no
   * reach lines.
   */
  readonly overreach?: Overreach
  /**
   * The setup's clamp height and the links' margin above it (mm, hardening DF64): the clamp line
   * replaces the clearance in the DF59 note; absent = clamps below the clearance height.
   */
  readonly clamp?: { readonly height: number; readonly margin: number }
  /** The setup's workholding has a base (spoilboard) under the stock. */
  readonly base?: true
  /** DF1588: how far the cuts go below the stock's bottom (mm); set by the export, without `base`. */
  readonly belowStock?: number
  /**
   * DF1157: a trusted setup: rapids go down beside the stock; its line replaces the clamp note.
   * Doc: docs/modes/safe-links.md#nothing-but-the-setup-df1157
   */
  readonly trusted?: true
  /**
   * The setup's workholding (docs/modes/workholding.md#program-and-run): one line per item
   * ("Toe clamp 1: front X125 grip 10 top Z12", program units) and the margin the program keeps
   * (mm); absent = none modelled (the DF59 clamp note stays).
   */
  readonly workholding?: {
    readonly items: readonly string[]
    readonly margin: number
    /**
     * DF132 H3: the machine's holder ("ER11 nut dia 19 x 12 mm, body dia 52 mm"); absent = none,
     * or (H6) every tool has its own (`ProgramTool.holder`).
     */
    readonly holder?: string
  }
  /**
   * Stock model SM-10c: a tilted setup (3+2): the plane's name, its angle (degrees), the edge of
   * the base face it turns about ("front edge of the top face") and the fixture word; the work
   * zero is then the front-left corner of the stock's footprint seen along the tilted tool axis,
   * Z0 on the plane, `top` (mm) below the stock's highest point. Absent = an axis setup.
   * Doc: docs/architecture/grbl.md#setup-header-hardening-df58
   */
  readonly tilt?: {
    readonly plane: string
    readonly angle: number
    readonly hinge: string
    readonly fixture: string
    readonly top: number
    /**
     * DF1562: how far Z0 lies below the highest point that earlier cuts left (`top`: of the whole
     * stock box); `unknown`: nothing known stands above the plane. Absent: `top`.
     */
    readonly left?: number | 'unknown'
    /** Hardening DF291: the footprint's side the hinge edge lies on (the fixture's low side). */
    readonly side: 'front' | 'back' | 'left' | 'right'
    /** DF291: the zero corner is this end of the hinge edge (absent: not on it). */
    readonly zeroEnd?: 'left' | 'front'
  }
}

export interface MachiningProgram {
  /** Plan name (header comment). */
  readonly name: string
  /**
   * A split piece's line after the plan name ("Piece 3 of 8 of Enclosure 1", split parts 4a,
   * docs/modes/split-parts.md#plan-export-and-run-per-piece); absent for a plain part.
   */
  readonly piece?: string
  readonly setupName: string
  /** The setup instructions of the header; absent = only the setup name. */
  readonly setup?: SetupHeader
  /** Text units (the machine's `programUnits`); block values stay mm. */
  readonly units: 'mm' | 'in'
  /** The machine's `spindle.control`: `manual` pauses for the user to set the speed. */
  readonly spindleControl: 'gcode' | 'manual'
  /** Stock top in the WCS (0) + the setup's `clearanceHeight`: start, end, tool changes. */
  readonly clearanceZ: number
  /**
   * Hardening DF169: where every tool change that pauses waits, machine coordinates (mm, G53):
   * Z, and X Y when the machine sets them; absent = no G53 move (hand-built programs)
   * (docs/architecture/grbl.md#tool-change-position-hardening-df166).
   */
  readonly toolChangeAt?: { readonly z: number; readonly xy?: readonly [number, number] }
  /**
   * An air pass (docs/modes/run-air-pass.md): the blocks are already lifted by `lift` (mm) and have
   * no spindle block; the post then writes `M5` before any move and lets feeds run with it off.
   */
  readonly airPass?: { readonly lift: number }
  /**
   * The laser's part as a file of its own (DF234 LZ6, docs/architecture/grbl.md#split-files): the
   * one `head` block is the first and writes no marker; the header names the settings to send by
   * hand before and after the file.
   */
  readonly laserFile?: {
    readonly before: readonly string[]
    readonly after: readonly string[]
    /** The tool comes out of the spindle first. */
    readonly toolOut: boolean
    /** The laser module is mounted again first (it was off for the milling). */
    readonly moduleOn?: true
    /** What Z0 is on since the milling's last tool (DF69); absent = the up face. */
    readonly zRef?: ProgramZRef
    /**
     * DF831: nothing is milled before it: the tool that takes Z0 and its stickout (mm), from
     * whose tip the focus counts; absent = the milling file's last tool.
     */
    readonly zero?: { readonly name: string; readonly stickout: number } | 'leg'
  }
  /**
   * DF831: a setup that mills nothing: what takes Z0 (`tool`: tool 1, put in only for it; `leg`:
   * the laser's leg, no tool); the spindle never starts. Absent: a milling program.
   */
  readonly zeroBy?: 'tool' | 'leg'
  readonly blocks: readonly Block[]
}
