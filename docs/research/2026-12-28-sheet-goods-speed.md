# Spindle speed in sheet goods

Status: draft (research note, 2026-12-28) · Task: DF1597 ([open Plan items](../plans/backlog/plan.md)) · Rules: [feeds-speeds.md](../architecture/feeds-speeds.md#feed-clamp-and-chip-load-hardening-df56) (DF56, DF993, DF1589)

**Question:** where the machine's feed limit holds, DF56 lowers the spindle speed to keep the chart's slotting chip. A 6 mm two-flute end mill then runs at 7874 rpm (2000 mm/min) or 11,811 rpm (3000 mm/min) on a 24,000 rpm spindle. Is that right for hobby machines?

## Answer

**Right down to half the spindle's top speed, too low below it.** DF56 treats one group of charts as a hard minimum, while another maker chart for plywood prints about 60 % of that chip.

**Recommendation:** in sheet goods, use the metals' rule ([DF993](../architecture/feeds-speeds.md#the-speed-of-end-mills-and-locked-feeds-hardening-df993), `torqueSpeed`): a held feed lowers the speed no further than half the spindle's top speed, while the chip stays at 0.04 mm per tooth or more (or half the chart's minimum, if that is less). At 2000 mm/min the 6 mm tool goes from 7874 to 12,000 rpm. At 3000 mm/min it hardly changes.

## What the sources say

Two-flute carbide, chip per tooth. The charts assume 18,000 rpm and a depth of 1 × D unless noted; Amana marks its charts "Industrial".

| Source                                                                | For                 | 1/8" (3 mm)                            | 1/4" (6 mm)                            |
| --------------------------------------------------------------------- | ------------------- | -------------------------------------- | -------------------------------------- |
| Onsrud, MDF, 52-200 [1]                                               | industrial          | .005–.007" (0.127–0.178 mm)            | .006–.008" (0.152–0.203 mm)            |
| Amana ball nose, MDF [2] (DFYOM's data)                               | industrial          | .005–.007"                             | .006–.008"                             |
| Amana spiral plunge, plywood / MDF [3]                                | industrial          | .004" / .005"                          | .005" / .006" (0.127 / 0.152 mm)       |
| **Amana compression, plywood / MDF [5]**, but see [4]                 | industrial          | **.0011"** / .0022" (0.028 / 0.056 mm) | **.0031"** / .0061" (0.079 / 0.155 mm) |
| Freud solid carbide, plywood / MDF [6]                                | CNC, no class given | .003–.005" / .004–.007"                | .006–.009" / .013–.017"                |
| Shapeoko guide, soft wood and hard plastics [7]                       | hobby               | .001–.0025" (0.025–0.063 mm)           | .001–.005" (0.025–0.127 mm)            |
| Carbide 3D chart for the Shapeoko 3, MDF, 17,000 rpm, 2032 mm/min [8] | hobby               | –                                      | 0.040 mm with 3 flutes (derived)       |
| Beginner table, plywood and MDF, 16,000 / 18,000 rpm [9]              | hobby               | 0.035 mm (derived)                     | 0.047 mm (derived)                     |

[8] is quoted in a forum by a Carbide 3D employee; the three flutes come from a search summary (two would give 0.060 mm). No Datron, Vortex or CMT table was found.

- **Speed:** 18,000 rpm is the charts' reference, not a requirement. Onsrud: "the customer can vary it based on their machine" [10]. ShopBot passes on its advice to "Decrease RPM until finish deteriorates" [11].
- **Hobby speeds:** published settings are 16,000–18,000 rpm [8, 9]; a Onefinity user cuts wood at 12,000–14,000 [12].
- **Thin chips:** makers and guides agree that they heat and dull the edge [6, 7, 11]. None gives a measurement. The guide's "absolute lower limit" is 0.001" (0.025 mm), half that for 1/8" and smaller [7].
- **Wear:** in laminated particle board at a fixed 0.05 mm chip, tool life in minutes fell with cutting speed to the power 2.08 [13]. That was at 477–1074 m/min; a 6 mm tool at 12,000 rpm runs 226. No study was found that varies the chip at a fixed feed.

## Torque

**Cutting load.** DFYOM's unit power for wood is aluminium's, a deliberate upper bound. Measured MDF forces [14] (31.4 N/mm² × chip thickness + 3.36 N/mm of edge) give about a tenth: 26 W and 0.03 Nm for the 6 mm slot at 2000 mm/min, 1.8 mm deep, against the app's 246 W and 0.30 Nm.

**VFD spindle** (constant torque). A 1.5 kW, 24,000 rpm spindle has about 0.48 Nm at any speed (80 % efficiency), an assumed 500 W, 12,000 rpm one 0.32 Nm. Neither stalls at 7874 rpm at these depths.

**Trim router.** The Shapeoko guide puts the real output near 450 W at best [7], about 0.14 Nm at 30,000 rpm. No torque curve was found; that brushed routers lose torque at low speed rests on users' reports [12]. A Makita starts at 10,000 rpm, a DeWalt at 16,000 [7]; DFYOM respects that only if the machine has a minimum speed entered.

So stalling is a weak argument on a VFD spindle and a plausible, unmeasured one on a router. The firmer gain: 0.083 instead of 0.127 mm lowers the force per tooth, and so deflection, by about 18 % (derived from [14]).

## What each rule gives

From the app's code (`suggestCutting`, slot, two flutes, `extrusion` rigidity; alternatives by a locked speed or changed data). Each cell: rpm (chip in mm) for DF56 now → at least half the top speed → at least two thirds, both with the 0.04 mm limit. One value: all three agree. The feed is the limit unless given.

| Tool, spindle | 1000 mm/min                                    | 2000                                           | 3000                                             | 5000                      |
| ------------- | ---------------------------------------------- | ---------------------------------------------- | ------------------------------------------------ | ------------------------- |
| 3, 12,000     | 6562 (0.076) → same → 8000 (0.063)             | 12,000 (0.076), feed 1829                      | as 2000                                          | as 2000                   |
| 3, 24,000     | 6562 (0.076) → 12,000 (0.042) → 13,123 (0.038) | 13,123 (0.076) → same → 16,000 (0.063)         | 18,000 (0.076), feed 2743                        | as 3000                   |
| 6, 12,000     | 3937 (0.127) → 6000 (0.083) → 8000 (0.063)     | 7874 (0.127) → same → 8000 (0.125)             | 11,811 (0.127)                                   | 12,000 (0.127), feed 3048 |
| 6, 24,000     | 3937 (0.127) → 12,000 (0.042) → 12,500 (0.040) | 7874 (0.127) → 12,000 (0.083) → 16,000 (0.063) | 11,811 (0.127) → 12,000 (0.125) → 16,000 (0.094) | 18,000 (0.127), feed 4572 |
| 6.35, 12,000  | 3281 (0.152) → 6000 (0.083) → 8000 (0.063)     | 6562 (0.152) → same → 8000 (0.125)             | 9843 (0.152)                                     | 12,000 (0.152), feed 3658 |
| 6.35, 24,000  | 3281 (0.152) → 12,000 (0.042) → 12,500 (0.040) | 6562 (0.152) → 12,000 (0.083) → 16,000 (0.063) | 9843 (0.152) → 12,000 (0.125) → 16,000 (0.094)   | 16,404 (0.152)            |

**Smaller target chip** (Amana's 0.028 / 0.079 mm): 6 and 6.35 mm run at 6350, 12,700, 18,000 and 18,000 rpm on the 24,000 rpm spindle, but never feed faster than 2835 mm/min (1890 on 12,000 rpm); 3 mm never faster than 1006 (671).

The DF1589 section calls 0.127 mm the 1/4" value. In the code it is the 6 mm one (1/8" column); 6.35 mm gets 0.152 mm.

Power and torque, 6 mm, 24,000 rpm spindle, app / measured-based:

| Limit, rule        | Power (W) | Torque (Nm) |
| ------------------ | --------- | ----------- |
| 1000, now          | 123 / 13  | 0.30 / 0.03 |
| 1000, half         | 123 / 28  | 0.10 / 0.02 |
| 2000, now          | 246 / 26  | 0.30 / 0.03 |
| 2000, half         | 246 / 34  | 0.20 / 0.03 |
| 3000, now and half | 369 / 40  | 0.30 / 0.03 |

## Why half

- **Keep DF56:** best for tool life, but 3281–3937 rpm at 1000 mm/min is outside every published setting found.
- **Two thirds:** nearer the hobby tables, but more edge wear and heat.
- **Smaller target chip:** slows machines that are not feed-limited (4572 to 2835 mm/min) and changes far more programs.
- **Half:** gives 0.083 mm at 2000 mm/min, next to Amana's 0.079 mm for plywood, and is already the metals' rule.

**Risks.** Raising the speed risks burning and wear: at 2000 mm/min 52 % more edge passes per metre and about 30 % more cutting power, which ends as heat (26 to 34 W). If the wear law [13] held here (an extrapolation), tool life per metre would fall to about 0.4 ×. At 1000 mm/min the speed triples, the largest risk. Keeping it means more deflection and possibly a stalled router.

## What would change

- **Plans:** calculated feeds of contour-milling operations in sheet goods on a feed-limited machine: only the speed rises. Recommended presets adapted to such a machine follow if they share the rule. Entered and locked speeds stay.
- **Golden programs:** none expected. Their calculated sheet-goods speeds are 18,000 rpm, so DF56 did not act (read from the files, no tests run). The smaller chip would change at least the seven `split-*` programs.
- **Finishing:** at 12,000 rpm and 2000 mm/min a 0.2 mm pass cuts 0.0299 mm, just under DF1589's 0.03 mm warning. DF993's `keepChip` avoids this by finishing at 7874 rpm with its own `S`. A manually set spindle cannot change speed between passes, so that case needs a decision first.
- **Solid wood, plastic, metals:** no change. The recorded [hardwood cut](2026-11-24-hardwood-tearout.md) (6350 and 9525 rpm) had other likely causes of tearout and does not test this.

## How sure

- About 80 % that the default should not fall below half speed.
- About 60 % on half rather than two thirds, and on 0.04 mm.
- **Unknown:** no sheet-goods cut of ours is recorded, no router torque curve was found, and nobody measured burning against chip size. A test cut would help most: 6 mm, plywood and MDF, 2000 mm/min, at 7900, 12,000 and 16,000 rpm.

## Sources

1. Onsrud, [MDF](https://www.woodweb.com/knowledge_base_images/zp/Chipload_MDF.pdf)
2. Amana, [ball nose](https://www.amanatool.com/pub/media/productattachments/Spiral-Ball-Nose-Speed-Chart-v6.pdf)
3. Amana, [spiral plunge](https://www.amanatool.com/pub/media/productattachments/Solid-Carbide-Spiral-Plunge-2-3-Flute-v19.pdf)
4. Amana, [Baltic plywood compression](https://www.amanatool.com/pub/media/productattachments/Solid-Carbide-Spektra-Compression-Spirals-for-Baltic-Plywood_v3.pdf): .004–.005" at 1/4"
5. Amana, [compression](https://cdn.shopify.com/s/files/1/1558/5651/files/Solid-Carbide-Compression-Spirals-v12.pdf)
6. Freud, [CNC feeds](https://www.freudtools.com/public/assets/freud/downloadables/freudtools-router-bit-feed-and-speed-for-cnc-20170822.pdf)
7. [Shapeoko CNC A to Z](https://shapeokoenthusiasts.gitbook.io/shapeoko-cnc-a-to-z/feeds-and-speeds-basics)
8. [Carbide 3D forum](https://community.carbide3d.com/t/mdf-real-speeds-and-feeds/6172)
9. [CNC Dad](https://cnc-dad.pages.dev/blog/feeds-and-speeds-for-beginners/), a blog
10. Onsrud, [laminated plywood](https://www.woodweb.com/knowledge_base_images/zp/Chipload_Plywood.pdf)
11. ShopBot, [feeds and speeds](https://fabacademy.org/2022/labs/fct/students/ricardo-marques/images/week08/FeedsandSpeeds.pdf)
12. [Onefinity forum](https://forum.onefinitycnc.com/t/feeds-and-speeds-realistic-expectations-for-the-onefinity/10275)
13. Chladil et al. 2019, [BioResources 14(2)](https://bioresources.cnr.ncsu.edu/wp-content/uploads/2019/03/BioRes_14_2_3495_Chladil_SSKD_Cutting_Condit_Tool_Wear_Machining_Wood_Mater_15112.pdf)
14. [Specific cutting forces of engineered wood](https://pmc.ncbi.nlm.nih.gov/articles/PMC6315737/), 80 mm cutter, 0.04–0.09 mm mean chips
