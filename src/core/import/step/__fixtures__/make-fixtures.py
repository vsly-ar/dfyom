# FreeCAD macro: generates DFYOM's own STEP test parts (docs/modes/import.md#testing, IM0).
# The committed .step files next to this macro are its output; regenerate with
#   /Applications/FreeCAD.app/Contents/Resources/bin/freecadcmd make-fixtures.py
# (run from this folder). All parts in mm, bottom face on Z = 0, centred on X/Y = 0 unless noted.
# Licence: GPL-3.0-or-later, as the rest of DFYOM.
import math
import os

import FreeCAD as App
import Part

V = App.Vector
OUT = os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else os.getcwd()


def rounded_rect(length, width, radius, height, z=0.0):
    """A rounded rectangle prism centred on X/Y = 0 from z to z + height (vertical edges filleted)."""
    box = Part.makeBox(length, width, height, V(-length / 2, -width / 2, z))
    vertical = [e for e in box.Edges if abs(e.Vertexes[0].Point.z - e.Vertexes[1].Point.z) > 1e-6]
    return box.makeFillet(radius, vertical)


def cylinder(diameter, height, x, y, z=0.0):
    return Part.makeCylinder(diameter / 2, height, V(x, y, z))


def save(shape, name):
    path = os.path.join(OUT, name)
    shape.exportStep(path)
    print("wrote", path, "solids", len(shape.Solids), "volume", round(shape.Volume, 3))


# tray: outline 100 x 60 R8, 20 thick; pocket 50 x 30 R5, 8 deep from the top; a 3 mm recess
# 30 x 20 R3 from the bottom; two through holes D6 at (+-40, 0) with a counterbore D10 x 3 from the top
tray = rounded_rect(100, 60, 8, 20)
tray = tray.cut(rounded_rect(50, 30, 5, 8, 12))
tray = tray.cut(rounded_rect(30, 20, 3, 3, 0))
for x in (-40, 40):
    tray = tray.cut(cylinder(6, 20, x, 0))
    tray = tray.cut(cylinder(10, 3, x, 0, 17))
save(tray.removeSplitter(), "tray.step")


# ring: outline 80 x 60 R10, 15 thick, opening 60 x 40 R5 through, outer top edge rounded R1.5
def outside_opening(e):
    b = e.BoundBox
    return max(abs(b.XMin), abs(b.XMax)) > 30 + 1e-6 or max(abs(b.YMin), abs(b.YMax)) > 20 + 1e-6


ring = rounded_rect(80, 60, 10, 15).cut(rounded_rect(60, 40, 5, 15)).removeSplitter()
outer_top = [
    e
    for e in ring.Edges
    if abs(e.BoundBox.ZMin - 15) < 1e-6 and abs(e.BoundBox.ZMax - 15) < 1e-6 and outside_opening(e)
]
ring = ring.makeFillet(1.5, outer_top)
save(ring, "ring.step")

# bevel: a 6 mm board standing on its 100 mm edge (X 100, Y 6, Z 40, as a divider in an assembly);
# the +X end is bevelled 20 deg through the 6 mm thickness (100 on the y = 0 face, 97.816 on y = 6)
t = 6.0
cut = t * math.tan(math.radians(20))
pts = [V(-50, 0, 0), V(50, 0, 0), V(50 - cut, t, 0), V(-50, t, 0), V(-50, 0, 0)]
bevel = Part.Face(Part.makePolygon(pts)).extrude(V(0, 0, 40))
save(bevel, "bevel.step")

# two bodies in one file: a box 40 x 30 x 10 left of the origin and a cylinder D20 x 10 right of it
box = Part.makeBox(40, 30, 10, V(-50, -15, 0))
cyl = cylinder(20, 10, 30, 0)
save(Part.makeCompound([box, cyl]), "two-bodies.step")
