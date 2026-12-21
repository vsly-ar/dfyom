X-4.5 F1200
G0 Z2
Z10
M5
Z25
(Stop the spindle)
M0 ;Stop the spindle
(DFYOM HEAD CHANGE 1: laser IR 2 W)
G90 G94 G17 G21
G54
G0 Z25
M4 S0
(Focus height: stickout 30 mm exact, Flat 6)
(Witness mark 1)
(Laser 60% S600, 300 mm/min, 1 pass)
X55 Y2
Z14.5
G1 Y-2 F300 S600
G0 Z25 S0
(Witness mark 2)
(Laser 60% S600, 300 mm/min, 1 pass)
X135 Y54
Z14.5
G1 Y58 S600
G0 Z25 S0
(Witness mark 3)
(Laser 25% S250, 600 mm/min, 2 passes)
X73 Y8
Z14.5
G1 X77 F600 S250
G0 X75 Y6 S0
G1 Y10 S250
G0 X77 Y8 S0
Z14.4
G1 X73 S250
G0 X75 Y10 S0
G1 Y6 S250
G0 Z25 S0
M5
(DFYOM HEAD CHANGE 2: spindle)
G90 G94 G17 G21
G54
G0 Z25
M5
M30
