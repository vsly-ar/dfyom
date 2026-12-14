(Program: Laser offset test)
(Setup: Run mode laser calibration)
(Units: mm)
(Generator: DFYOM test)
G90 G94 G17 G21
G54
G0 Z60
M5
(DFYOM HEAD CHANGE 1: laser IR 2 W)
G90 G94 G17 G21
G54
G0 Z60
M4 S0
M5
(DFYOM HEAD CHANGE 2: spindle)
G90 G94 G17 G21
G54
G0 Z60
M5
M30
