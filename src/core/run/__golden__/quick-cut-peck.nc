(Program: Quick cut: hole dia 6 mm, 7 mm deep, peck)
(Setup: Run mode quick cut)
(Units: mm)
(Tool 1: 6 mm end mill, dia 6 mm)
(Generator: DFYOM test)
G90 G94 G17 G21
G54
G0 Z5
(DFYOM TOOL CHANGE 1: 6 mm end mill, 6 mm flat)
M3 S18000
G4 P3
X10 Y10
Z1
G1 Z-3 F300
G0 Z1
Z-2.5
G1 Z-6
G0 Z1
Z-5.5
G1 Z-7
G0 Z5
M5
M30
