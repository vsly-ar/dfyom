(Program: Quick cut: line 30 mm)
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
X0 Y0
Z1
G1 Z0 F300
X30 Z-1 F1200
X0 Z-2
X30
G0 Z5
M5
M30
