---
title: Decorative finishes
section: Plan
aliases: texture, decorative raster, crosshatch, scallop, seed, tooled finish, spiral, radial, sunburst, perlée, perlage, engine turning, fluting
---

A decorative finish cuts a pattern into a pocket's floor or a faced surface: a hand-tooled texture, even rows (a raster), two crossing sets of rows (a crosshatch), a spiral, rays from a centre (a radial), overlapping turned spots (perlée) or parallel flutes. It is a [[plan-passes|pass]] of its own with its own tool, cut after the operation.

Add one with **Add pass** on a pocket that does not go through, or on a facing. Perlée is an operation of its own: a [[surface-finish|surface finish]], added in Design. A plan that already has a perlée pass keeps it.

## Tools

A decorative pass needs a rounded or pointed tool, so the rows blend into each other:

- **Texture**: a ball end mill or a [[tapered-ball-end-mill|tapered ball end mill]].
- **Decorative raster**: those, or a bull-nose end mill.
- **Crosshatch**, **Spiral**, **Radial**: those, or a V-bit.
- **Fluting**: a ball end mill (a core box bit is one), a V-bit or a tapered ball end mill.
- **Perlée**: a flat end mill first (spot facing), or a bull nose, a ball or a V-bit.

Elsewhere a flat end mill is refused: it leaves square steps. **Auto** picks the library tool of the first allowed type, the Ø nearest 6 mm.

## Depth

**Max depth** is the deepest the pattern cuts below the surface; **Min depth** is the shallowest, as a share of the max. Between them the depth wanders along the rows (raster, crosshatch) or from stroke to stroke (texture). At 100 % every row is cut at the max depth.

The pattern never cuts closer than 0.5 mm to the part's bottom: a deeper max depth is an error. Deeper than a ball's radius is a warning, as the cut then gets vertical sides.

Typical: texture 0.5 mm, min 60 %; crosshatch and radial 0.4 mm, raster and spiral 0.3 mm, min 100 %; perlée 0.1 mm (0.05 mm for a surface finish); fluting 1 mm.

## Pitch and scallop

**Pitch** is the distance between rows or strokes. Left empty, it follows from the **Scallop**, the ridge height left between two rows (half the max depth; a crosshatch's 80 %, for crisp diamonds), and the tool's profile at the depth. A pitch wider than the cut at the min depth leaves flat bands between the rows, and the plan warns.

The pattern keeps the tool clear of the pocket's walls and its floor fillet; **Edge margin** keeps it further in.

## Texture

A texture is a hand-tooled surface of overlapping scoops laid like bricks: each scoop bites in near its start and sweeps out flat, like a gouge cut, and every scoop is cut the same way, so the light catches them alike. Each row is shifted half a scoop against the next, so the scoops cover the whole floor.

**Stroke length** is the longest scoop, **Shortest stroke** the shortest as a share of it. **Overlap** is how far each scoop runs into the next one of its row; **Variation** makes each scoop's length, depth, turn (up to 20° at 100 %) and place wander. At 0 % variation the pattern is regular.

Left empty, the texture follows the tool: rows 1.3 × the half width of the deepest scoop apart, scoops 2.5 × their width long, 40 % overlap, 70 % shortest, 30 % variation. With a 6 mm ball at 0.5 mm that is rows 2.2 mm apart and scoops 8.3 mm long.

## Raster and crosshatch

A raster is parallel rows at the **Angle** from the machine's X axis (whatever the setup's rotation), cut back and forth. A crosshatch adds a second set of rows at the **Second angle** (default: the angle + 90°).

## Spiral

A spiral is one continuous groove from the centre out, its turns the **Pitch** apart (from the scallop when empty), like a record or a spun finish. Where the edge of the area cuts a turn, the groove tapers out to the surface, and scraps too short to taper (in the corners) are left out. **Angle** turns its start. With **Waves per turn**, the depth swells and falls between the min and max depth that many times a turn, and the swells line up turn after turn: a rosette. Waves leave the min depth at 50 % unless you set it. Without waves, a min depth under 100 % wanders with the seed.

## Radial

A radial is a sunburst: straight rays from the centre out past the edge, the first at the **Angle**. The rays are spaced by angle so they are at most the **Pitch** apart at the farthest point of the area; inward every other ray stops, at half the reach, a quarter, and so on, so rays are never closer than half that, and 6 to 11 of them reach the centre. **Hub radius** leaves a plain disc there. Each ray tapers in from the surface over three times its half width, so its start is clean; with a min depth under 100 % each ray gets its own depth from the seed. Left empty, the pitch leaves a scallop of 80 % of the max depth: distinct rays at the rim.

## Centre

A spiral's and a radial's centre is the middle of the area (the middle of its bounds). **Centre X** and **Centre Y** move it from there along the machine's X and Y.

## Perlée

Perlée (perlage, engine turning) is the watchmaker's finish of overlapping round spots. Each spot is one swirl at the max depth: down at its centre, out in a spiral where the spot is wider than the tool can clear in one turn, then a full circle round its rim, so its last marks run round its centre. The spots sit **Pitch** apart in rows at the **Angle**, the rows as far apart and every other one shifted half a pitch; they are cut row after row, each row the same way, so every spot's marks lie over the one before alike and the light makes the fish-scale pattern. The depth is the same everywhere: the pattern is in the tool marks.

**Spot Ø** is each spot's diameter; the pitch is half of it. Left empty, a flat end mill's spots are 2 × its Ø. Another tool's spots are 4 × the half width of its cut at the max depth (at least half its Ø): the tool goes down at the centre and rounds the rim once, so each spot is one clean dimple with its ring of marks (a 6 mm ball at 0.1 mm: 3.1 mm spots). A larger spot swirls out first, a turn every half width. A pitch wider than the spot leaves the floor between spots, and the plan warns. Keep perlée shallow: 0.05 to 0.1 mm is enough for the marks. With the spots no wider than a flat end mill, each is one print: the tool goes down and up.

The simulation shows full discs. The end of a flat end mill is ground hollow, so a real spot is a ring with arcs in it.

### Touch spots

**Spot** chooses how a spot is made. **Swirl** circles out as above. **Touch** goes straight down, waits for the **Dwell** and lifts: one print per spot, as wide as the tool, so there is no Spot Ø to set. It takes a flat end mill or a bull nose. Changing Spot sets depth and pitch back to what fits the other kind.

- **A ring, not a disc.** Only the outer part of a flat end mill touches. At 0.02 mm deep the ring is about 1.1 mm wide with a tool ground 1° hollow, 0.4 mm with 3°.
- **Depth** 0.02 mm, from 0.005 to 0.05. That is about the error of a touch-off, so do it with the tool that cut the face, without a tool change, or touch off again on the finished face.
- **Pitch** half the tool's Ø, from 0.3 to 1 ×. **Dwell** 0.3 s, up to 2: longer rubs and hardens the metal.
- **Tools that do not cut at their centre** are fine while the hollow keeps the centre off the metal. Deeper than that, DFYOM warns.
- **Chatter** on the way down shows in the rings: lower the plunge rate and the speed, and try a few spots on scrap first.

Each spot takes about a second. A 100 × 60 mm face is about 570 spots and 10 to 14 minutes with a 6 mm tool, 2,450 spots and 47 minutes with a 3 mm one. At an edge up to one pitch stays plain, as only whole spots are made.

## Fluting

Fluting is parallel grooves the **Pitch** apart at the **Angle**, each at the max depth and tapering in and out over the **Ramp length** at its ends, like the flutes of a column. Left empty, the pitch is 1.5 × the flute's width (a land of half a flute between them) and the ramp 3 × the width.

The **Presets** tab offers fluting at standard sizes for each material: a 1/8", 1/4" and 1/2" ball (pitch × depth 4 × 1, 8 × 2 and 16 × 4 mm) and a 90° and 60° V-bit (5 × 1.5 and 4 × 2 mm). Applying one sets the pitch, depth and ramp and the feeds for the tool.

## Feeds

With a decorative pass shown, the **Feeds** tab is its own: its tool's preset or the calculator, its level, spindle speed, feed and plunge rate. A value entered there is the pass's. The **Presets** tab ranks presets for the pass's type and tool; Save as preset keeps a pattern you like with its params.

## Seed

A texture's, a wandering depth's or a radial's ray depths' randomness grows from the **Seed**: the same seed cuts the same pattern again, on any computer. Left empty, each pass gets its own seed; enter another to try a different pattern.

## Limits

The operation drawing shades the pattern under the toolpath (its relief, on a grid of about 0.1 mm, with the sheen of the last tool marks at each spot), so the look shows before you simulate. The simulation and the 3D view lay the same relief over the floor once the pass is cut; the material itself is simulated at the simulation's cell (about 0.25 mm), so very fine strokes read as a rough surface there. Decorative passes cannot be shared yet.
