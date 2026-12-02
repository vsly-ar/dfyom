(Program: Quick cut: hole dia 10 mm, 3 mm deep, helix)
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
G1 X12 F1200
Z0 F300
G3 X8 Z-0.25 I-2 J0 F480
X12 Z-0.5 I2 J0
X8 Z-0.75 I-2 J0
X12 Z-1 I2 J0
X8 Z-1.25 I-2 J0
X12 Z-1.5 I2 J0
X8 Z-1.75 I-2 J0
X12 Z-2 I2 J0
X8 Z-2.25 I-2 J0
X12 Z-2.5 I2 J0
X8 Z-2.75 I-2 J0
X12 Z-3 I2 J0
X8 I-2 J0
X12 I2 J0
G1 X10
G0 Z5
M5
M30
