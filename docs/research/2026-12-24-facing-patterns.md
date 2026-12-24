# Decorative facing patterns: what sources say

Status: draft (research note, 2026-12-24) · Task: hardening DF1355 ([plan](../plans/hardening.md)) · Used by: [facing patterns proposal](../plans/proposal-facing-patterns.md)

What was looked up on the web for crosshatch and ring finishes, perlage with an end mill, and brushing with the spindle off. Each row says how far to trust it: **read** (the page was opened), **extract** (only a search result's summary was seen), **derived** (our geometry, no source).

## Findings

| Topic                                           | Finding                                                                                                                                                                                                                        | Trust         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| Perlage, tool                                   | Done with an abrasive stick, a rubber head or a brush with compound, not with an end mill ([CNCCookbook][cookbook], [Carbide 3D forum][c3d-turning])                                                                           | read          |
| Perlage, spacing                                | Plunges overlap by half the cutter's diameter ([CNCCookbook][cookbook]); step 0.4–0.5 × Ø ([Industrial Monitor Direct][imd-turning])                                                                                           | read; extract |
| Perlage, dwell                                  | 1–3 s at low speed, on a surface polished first ([Industrial Monitor Direct][imd-turning]): for abrasives                                                                                                                      | extract       |
| Perlage with an end mill                        | Nobody showed a finished result. Forum: about 0.1 mm deep, and a router spindle is "a little too fast" ([Carbide 3D forum][c3d-turning])                                                                                       | read          |
| Dish angle                                      | The end face of a flat end mill is ground hollow, often around 1°, so the corners cut first ([EngineeringTechnology.org][dish]; term: [Mitsubishi Materials][mmc])                                                             | extract       |
| What a dished end leaves                        | A plunge shallower than the dish cuts a ring, not a disc; its width is depth / tan(dish)                                                                                                                                       | derived       |
| Centre cutting                                  | End mills that do not cut at the centre are not for plunging ([McMaster-Carr][mcmaster])                                                                                                                                       | extract       |
| Tram                                            | Marks from both the front and the rear edge mean a square spindle; reversing the direction separates tram from deflection ([Hobby-Machinist][tram])                                                                            | read          |
| Steps between rows                              | Come from spindle tilt ([Industrial Monitor Direct][imd-steps]); back-cutting is reduced by tilting the spindle, about 0.10 mm per 1000 mm ([Sandvik Coromant][sandvik])                                                       | read          |
| Brush pressure                                  | The wire tips do the work: lightest pressure ([Brush Research][brm])                                                                                                                                                           | read          |
| Brush speed                                     | Never above the maximum safe free speed ([Brush Research][brm]; [MSC][msc])                                                                                                                                                    | read; extract |
| Brush wire                                      | No carbon steel on aluminium or stainless: it leaves particles that rust ([The Fabricator][fabricator]). Brush Research warns only of a stainless brush used on carbon steel first and then on stainless                       | extract; read |
| Brushed look                                    | Needs long, even strokes in one direction ([Carbide 3D forum][c3d-brushed])                                                                                                                                                    | extract       |
| Brush dragged with the spindle off              | **No source found.** Press, feed and look have to come from a test cut                                                                                                                                                         | –             |
| Press, bristle bend and load of a dragged brush | Estimated from bending one steel wire: sideways reach √(5/3 · press · length), strain in 0.2 mm wire about 1 % at a press of 25 % of a 20 mm length, load from the wire's buckling force × the wires in a 30 % full Ø 12 brush | derived       |

## What this means

- The perlage recipes are for abrasives that polish. An end mill cuts or rubs, so only the spacing carries over, not the dwell.
- Row steps, rear-edge marks and the dish are properties of one machine and one tool. The app can compute their size for an assumed lean or dish; it cannot know them.

[cookbook]: https://www.cnccookbook.com/guilloche-rose-engines-jeweling-engine-turning-artistic-machining
[c3d-turning]: https://community.carbide3d.com/t/how-to-do-engine-turning-with-carbide-create/23647
[c3d-brushed]: https://community.carbide3d.com/t/shapeoko-to-create-brushed-aluminum-effect/68328
[imd-turning]: https://industrialmonitordirect.com/blogs/knowledgebase/engine-turning-metal-jeweling-process-guide
[imd-steps]: https://industrialmonitordirect.com/blogs/knowledgebase/resolving-001-inch-overlap-steps-on-a-2-inch-cnc-face-mill
[dish]: https://engineeringtechnology.org/?p=7132
[mmc]: https://www.mmc-carbide.com/permanent/courses/83/parts-names-and-functions.html
[mcmaster]: https://www.mcmaster.com/products/end-mills/
[tram]: https://www.hobby-machinist.com/goto/post?id=731408
[sandvik]: https://www.sandvik.coromant.com/en-gb/knowledge/milling/troubleshooting-milling
[brm]: https://www.brushresearch.com/blogs/brm-official-blog/surface-finishing-tips-for-steel-wire-wheel-brushes
[msc]: https://www.mscdirect.com/basicsof/abrasive-brushes
[fabricator]: https://www.thefabricator.com/article/finishing/5-tips-for-better-finishing-with-steel-brushes
