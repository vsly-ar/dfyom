/**
 * The wire schemas of `plan.check` (setup-check.ts), checked against their types by `exactSchema`.
 * A toolpath gets the spot check once, however often the request holds it, and stays that object: it
 * comes from the host's own cache. Doc: docs/architecture/workers.md#zod-at-the-boundary
 */
import { z } from 'zod'
import { ResultWireSchema } from '../../shared/errors/schema'
import { exactSchema } from '../../shared/exact-schema'
import type { ResultWire } from '../../shared/result'
import { DIRECTIONS, type StockSize } from '../geometry/face'
import type { Placement } from '../geometry/model'
import type { TiltGeometry } from '../geometry/plane'
import { RegionSchema, Vec2Schema, Vec3Schema } from '../geometry/schemas'
import type { MaterialCheck } from '../toolpath/material-check'
import type { Toolpath } from '../toolpath/model'
import {
  FootprintSchema,
  TravelEditMoveSchema,
  ToolpathSpotSchema,
  ToolpathToolSchema,
} from '../toolpath/schemas'
import { MARGIN_SIDES } from '../toolpath/slope-finish'
import type { TiltGround, TiltTruth } from '../toolpath/tilt'
import type { SetupWcs, WcsRotation, WorkZero } from '../toolpath/wcs'
import type { AsCutStamp } from './in-process-stock'
import type { SetupCheckRequest, SetupCheckResult } from './setup-check'
import type { Prism } from './workholding/obstacles'

/** A number that may be infinite (`z.number()` refuses that): no floor, no limit. */
const Bound = z.custom<number>((v) => typeof v === 'number' && !Number.isNaN(v), 'a number')

const typed = <T>(name: string) =>
  z.custom<T>((v) => Object.prototype.toString.call(v) === `[object ${name}]`, `a ${name}`)
const Int32 = typed<Int32Array>('Int32Array')
const Float64 = typed<Float64Array>('Float64Array')

const seen = new WeakSet<object>()
const ToolpathRef = z.custom<Toolpath>((v) => {
  if (typeof v !== 'object' || v === null) return false
  if (seen.has(v)) return true
  if (!ToolpathSpotSchema.safeParse(v).success) return false
  seen.add(v)
  return true
}, 'malformed toolpath')

const Raw = z.strictObject({ off: z.number(), over: z.literal(true).exactOptional() })
const Role = z.enum([
  'approach',
  'retract',
  'traverse',
  'drill',
  'cut',
  'plunge',
  'ramp',
  'leadIn',
  'leadOut',
  'link',
])
const Direction = z.enum(DIRECTIONS)
const Rotation: z.ZodType<WcsRotation> = z.union([
  z.literal(0),
  z.literal(90),
  z.literal(180),
  z.literal(270),
])
const Zero: z.ZodType<WorkZero> = z.union([Vec2Schema, Vec3Schema])

const Stock = exactSchema<StockSize>()(
  z.strictObject({
    length: z.number(),
    width: z.number(),
    thickness: z.number(),
    shape: z.literal('roundBar').exactOptional(),
  }),
)
const Frame = exactSchema<Placement>()(
  z.strictObject({ origin: Vec3Schema, u: Vec3Schema, v: Vec3Schema, n: Vec3Schema }),
)
const Wcs = exactSchema<SetupWcs>()(
  z.strictObject({
    rotation: Rotation,
    size: Vec2Schema,
    zero: Zero.exactOptional(),
    lift: z.number().exactOptional(),
  }),
)
const Truth = exactSchema<TiltTruth>()(
  z.strictObject({
    key: z.string(),
    field: z.strictObject({
      frame: Frame,
      cell: z.number(),
      nu: z.number(),
      nv: z.number(),
      origin: Vec2Schema,
      h: z.union([typed<Float32Array>('Float32Array'), Float64]),
      raw: z.boolean(),
    }),
  }),
)
const Ground = exactSchema<TiltGround>()(
  z.strictObject({
    frame: Frame,
    part: Stock,
    turn: Wcs.optional(),
    zeroZ: z.number(),
    truth: Truth.exactOptional(),
  }),
)
const Tilt = exactSchema<TiltGeometry>()(
  z.strictObject({
    plane: z.strictObject({
      id: z.string(),
      face: Direction,
      hinge: z.custom<TiltGeometry['plane']['hinge']>((v) => typeof v === 'string'),
      angle: z.number(),
    }),
    frame: Frame,
    shift: Vec2Schema,
    stock: Stock,
    top: z.number(),
    part: Stock,
    turn: z.strictObject({ axis: Vec3Schema, angle: z.number(), pivot: Vec3Schema }),
  }),
)

const PrismSchema = exactSchema<Prism>()(
  z.strictObject({
    itemId: z.string(),
    footprint: FootprintSchema,
    zMin: Bound,
    zMax: z.number(),
  }),
)

const Seed = z.strictObject({ tool: ToolpathToolSchema, toolpath: ToolpathRef })
const Below = z.strictObject({ thickness: z.number(), cuts: z.array(Seed) })
const Claims = z.array(
  z.strictObject({ on: z.number(), floor: z.number(), margin: z.number(), cells: Int32 }),
)
const Heights = z.strictObject({ cells: Int32, heights: Float64, on: Float64 })
const Holder = z.strictObject({
  nutDiameter: z.number(),
  nutLength: z.number(),
  bodyDiameter: z.number(),
  above: z.number(),
})
const Pose = z.strictObject({ offset: Vec2Schema, above: z.number(), lowest: z.boolean() })

const Links = z.strictObject({
  ops: z.array(
    z.strictObject({
      toolpath: ToolpathRef,
      tool: ToolpathToolSchema,
      stickout: z.number().exactOptional(),
      pauseBefore: z.boolean(),
      holder: Holder.exactOptional(),
      cut: z.boolean().exactOptional(),
      unchecked: z.boolean().exactOptional(),
    }),
  ),
  settings: z.strictObject({
    retraction: z.enum(['full', 'minimum']),
    clearance: z.number(),
    margin: z.number(),
    clampHeight: z.number().exactOptional(),
    trustSetup: z.literal(true).exactOptional(),
    holder: Holder.exactOptional(),
    stock: Vec3Schema,
    rates: Vec3Schema.exactOptional(),
    planner: z
      .strictObject({
        acceleration: Vec3Schema,
        junctionDeviation: z.number(),
        arcTolerance: z.number(),
        blocks: z.number().exactOptional(),
        rxBytes: z.number().exactOptional(),
      })
      .exactOptional(),
    zero: Vec2Schema.exactOptional(),
    raw: Raw.exactOptional(),
    cell: z.number().exactOptional(),
    ground: Ground.exactOptional(),
    envelope: z.boolean().exactOptional(),
    rims: z.literal(true).exactOptional(),
  }),
  obstacles: z.strictObject({ prisms: z.array(PrismSchema), margin: z.number() }).exactOptional(),
  seed: z.array(Seed),
  claims: Claims,
  below: Below.exactOptional(),
})

const Floor = z.strictObject({
  rings: z.array(z.array(Vec2Schema)),
  plane: Vec3Schema,
  lowest: Bound,
  leave: z.number(),
  wall: z.number(),
  step: z.number(),
  scallop: z.number(),
  smear: z.number(),
  offWalls: z.literal(true).exactOptional(),
  others: z
    .array(
      z.strictObject({
        rings: z.array(z.array(Vec2Schema)),
        plane: z.tuple([z.number(), z.number(), z.number()]),
      }),
    )
    .exactOptional(),
  later: z.boolean(),
  last: z.boolean(),
  wcs: Wcs,
  face: z.strictObject({ at: Vec2Schema, length: z.number(), width: z.number() }),
  range: z
    .strictObject({
      axis: z.union([z.literal(0), z.literal(1)]),
      from: Bound,
      to: Bound,
      centre: z.tuple([Bound, Bound]),
    })
    .exactOptional(),
  margins: z.array(z.strictObject({ side: z.enum(MARGIN_SIDES), at: z.number() })),
  keepOut: z
    .strictObject({ footprints: z.array(FootprintSchema), margin: z.number() })
    .exactOptional(),
  valley: z
    .strictObject({
      at: z.array(Vec2Schema),
      ends: z.array(Vec2Schema),
      reach: z.number(),
      bite: z.number(),
    })
    .exactOptional(),
})

const Material = z.strictObject({
  stock: Vec2Schema,
  origin: Vec2Schema,
  radius: z.number(),
  entry: z.strictObject({ clearance: z.number(), margin: z.number() }),
  ground: Ground.exactOptional(),
  below: Below.exactOptional(),
  raw: Raw.exactOptional(),
  earlier: z.array(Seed),
  claims: z.strictObject({ claims: Claims, support: z.array(Seed) }).exactOptional(),
  ops: z.array(
    z.strictObject({
      tool: ToolpathToolSchema,
      shank: z.number().exactOptional(),
      toolpath: ToolpathRef,
      skip: z.boolean().exactOptional(),
      runs: z.literal(true).exactOptional(),
      before: Heights.exactOptional(),
      touch: z.literal(true).exactOptional(),
      measure: z.boolean().exactOptional(),
      uncut: z
        .strictObject({
          places: z.array(z.strictObject({ at: Vec3Schema, into: Vec2Schema, later: z.string() })),
          planned: z.number(),
        })
        .optional(),
      floors: z.array(Floor).exactOptional(),
      cuts: z.boolean().exactOptional(),
      meets: z.literal(true).exactOptional(),
    }),
  ),
  olds: z.map(
    z.number(),
    z.union([z.literal('unknown'), z.strictObject({ sure: Heights, perhaps: Heights })]),
  ),
  rims: z.literal(true).exactOptional(),
  program: z.array(z.boolean()),
})

const Stamp = exactSchema<AsCutStamp>()(
  z.strictObject({
    unit: z.string(),
    direction: z.enum(['+z', '-z']),
    region: z.union([z.literal('face'), RegionSchema]),
    floor: z.number(),
    on: z.number(),
  }),
)

const HolderCheck = z.strictObject({
  stock: Stock,
  entries: z.array(
    z.strictObject({
      planOperationId: z.string(),
      setup: z.strictObject({
        direction: Direction,
        rotation: Rotation,
        zero: Zero.exactOptional(),
      }),
      cut: z.boolean(),
      check: z.boolean(),
      tool: ToolpathToolSchema,
      toolpath: ToolpathRef,
      stickout: z.number(),
      envelope: z.array(
        z.strictObject({
          part: z.enum(['shank', 'nut', 'body']),
          radius: z.number(),
          zFrom: z.number(),
          zTo: Bound.exactOptional(),
        }),
      ),
      pose: Pose.exactOptional(),
    }),
  ),
  stamps: z.array(Stamp),
  tilt: Tilt.exactOptional(),
  truth: Truth.exactOptional(),
})

const Moves = z.strictObject({
  operations: z.array(
    z.strictObject({
      planOperationId: z.string(),
      tool: z.strictObject({
        diameter: z.number(),
        shankDiameter: z.number().exactOptional(),
        stickout: z.number().exactOptional(),
        holder: z
          .strictObject({
            nutDiameter: z.number(),
            nutLength: z.number(),
            bodyDiameter: z.number(),
            name: z.string().exactOptional(),
          })
          .exactOptional(),
        usable: z.strictObject({ min: Bound, max: Bound }).exactOptional(),
        recommended: z.number().exactOptional(),
      }),
      toolpath: ToolpathRef,
      stickoutNeeded: z.number().exactOptional(),
    }),
  ),
  zero: Vec2Schema,
  prisms: z.array(PrismSchema),
  margin: z.number(),
  clearanceZ: z.number(),
  fixturePlate: z.strictObject({ itemId: z.string(), stockBottom: z.number() }).exactOptional(),
})

export const SetupCheckRequestSchema = exactSchema<SetupCheckRequest>()(
  z.strictObject({
    links: Links.exactOptional(),
    material: Material.exactOptional(),
    holder: HolderCheck.exactOptional(),
    moves: Moves.exactOptional(),
  }),
)

// ── Result ────────────────────────────────────────────────────────────────────────────────

const LinksResult = z.strictObject({
  links: z.array(
    z.strictObject({
      index: z.number(),
      from: z.number(),
      exit: Vec3Schema,
      entry: Vec3Schema,
      level: Bound,
      floor: Bound,
      low: z.boolean(),
      fullSeconds: z.number(),
      seconds: z.number(),
      fullLength: z.number(),
      length: z.number(),
      withClampSeconds: z.number().exactOptional(),
      edit: z
        .strictObject({ trim: z.number(), tail: z.array(Vec3Schema), head: z.array(Vec3Schema) })
        .exactOptional(),
    }),
  ),
  summary: z.strictObject({
    count: z.number(),
    low: z.number(),
    atClearance: z.number(),
    seconds: z.number(),
    savedSeconds: z.number(),
    savedLength: z.number(),
    raised: z.number(),
    raisedSeconds: z.number(),
    raisedLength: z.number(),
  }),
  clampHeightUnknown: z
    .strictObject({ links: z.number(), savedSeconds: z.number() })
    .exactOptional(),
  collisions: z.array(
    z.strictObject({
      index: z.number(),
      from: Vec3Schema,
      to: Vec3Schema,
      needed: Bound,
      travel: z
        .strictObject({
          role: Role,
          rapid: z.boolean(),
          material: Bound,
          raw: Raw.exactOptional(),
        })
        .exactOptional(),
    }),
  ),
  raised: z.array(
    z.strictObject({
      index: z.number(),
      from: Vec3Schema,
      to: Vec3Schema,
      level: Bound,
      seconds: z.number(),
      length: z.number(),
      edit: z.strictObject({
        start: z.number(),
        count: z.number(),
        moves: z.array(TravelEditMoveSchema),
      }),
    }),
  ),
})

const MaterialResult = exactSchema<MaterialCheck>()(
  z.strictObject({
    hits: z.array(
      z.strictObject({
        index: z.number(),
        kind: z.enum(['travel', 'cut']),
        role: Role,
        rapid: z.boolean(),
        at: Vec3Schema,
        material: Bound,
        limit: Bound,
        beside: z.literal(true).exactOptional(),
        raw: Raw.exactOptional(),
        later: z.string().exactOptional(),
        deep: z.strictObject({ depth: z.number(), planned: z.number() }).exactOptional(),
        flutes: z.number().exactOptional(),
        unsure: z.literal(true).exactOptional(),
        rim: z.strictObject({ depth: z.number(), moves: z.number() }).exactOptional(),
      }),
    ),
    engagements: z.array(
      z.strictObject({
        index: z.number(),
        role: Role,
        at: Vec3Schema,
        volume: z.number(),
        moves: z.number(),
      }),
    ),
    standing: z.array(
      z.strictObject({
        index: z.number(),
        kind: z.enum(['clearing', 'floor', 'noCut', 'valley', 'foot']),
        blocks: z.boolean(),
        height: z.number(),
        at: Vec3Schema,
        end: z.strictObject({ height: z.number(), at: Vec3Schema }).exactOptional(),
        excess: z.number(),
        area: z.number(),
        box: z.tuple([Vec2Schema, Vec2Schema]).readonly(),
        patches: z.array(z.tuple([Vec2Schema, Vec2Schema]).readonly()),
        width: z.number().exactOptional(),
      }),
    ),
    air: z.array(z.number()).exactOptional(),
    rims: z
      .strictObject({
        unknown: z.array(z.number()),
      })
      .exactOptional(),
    deepest: z
      .map(z.number(), z.strictObject({ max: z.number(), moves: z.map(z.string(), z.number()) }))
      .exactOptional(),
  }),
)

const HolderResult = z.strictObject({
  hits: z.array(
    z.strictObject({
      part: z.enum(['shank', 'nut', 'body']),
      depth: z.number(),
      partZ: z.number(),
      material: z.number(),
      tipZ: z.number(),
      planOperationId: z.string(),
      at: Vec2Schema,
      moveIndex: z.number(),
      moves: z.number(),
      neededStickout: z.number().exactOptional(),
    }),
  ),
  checked: z.set(z.string()),
  swept: z.boolean(),
  module: z.array(
    z.strictObject({
      planOperationId: z.string(),
      pose: Pose,
      inside: z.boolean(),
      at: Vec2Schema,
      nozzleZ: z.number(),
      top: z.number(),
      lift: z.number(),
      box: z.literal(true).exactOptional(),
    }),
  ),
})

const CollisionSchema = z.strictObject({
  kind: z.enum(['rapid', 'link', 'cut', 'holder']),
  planOperationId: z.string(),
  itemId: z.string(),
  moveIndex: z.number(),
  at: Vec3Schema,
  lowestZ: z.number(),
  gap: z.number(),
  part: z.enum(['nut', 'body']).exactOptional(),
  partZ: z.number().exactOptional(),
  needed: z.number().exactOptional(),
})

const MovesResult = z.strictObject({
  check: z.strictObject({
    collisions: z.array(CollisionSchema),
    collisionCount: z.number(),
    close: z.array(CollisionSchema),
    breakthrough: z.array(CollisionSchema),
    minGap: z.number().nullable(),
  }),
  terms: z.map(
    z.string(),
    z.strictObject({
      term: z.number(),
      itemId: z.string(),
      part: z.enum(['nut', 'body']),
      moveIndex: z.number(),
      at: Vec3Schema,
    }),
  ),
})

export const SetupCheckResultSchema: z.ZodType<SetupCheckResult> = z.strictObject({
  links: LinksResult.exactOptional(),
  material: (
    z.union([
      z.strictObject({ ok: z.literal(true), value: MaterialResult }),
      ResultWireSchema.refine((w) => !w.ok),
    ]) as z.ZodType<ResultWire<MaterialCheck>>
  ).exactOptional(),
  holder: HolderResult.exactOptional(),
  moves: MovesResult.exactOptional(),
})
