/**
 * The words people use for what a function does, when neither its name nor its summary has them:
 * shop words, words of other CAD and CAM programs, plain words. `api_search` counts them almost
 * like the name. A key is a function name, or a prefix ending in `.` for all functions below it.
 * One place for them, so a summary can stay short (tools/list has a budget).
 * Doc: docs/architecture/llm-api.md#search
 */
export const SEARCH_WORDS: Readonly<Record<string, string>> = {
  // design: features
  'design.edgeBreak.add':
    'bevel chamfer round roundover rounding fillet radius break sharp edges corner deburr burr soften 45 degree',
  'design.edge.list': 'break sharp edges deburr burr bevel round outline rim',
  'design.chamfer.add': 'bevel edge',
  'design.hole.add':
    'countersink counterbore countersunk bolt screw thread threaded tapped tapping clearance through bore boring insert nut recess hex head slotted elongated hole M3 M4 M5 M6 M8',
  'design.drilling.add': 'drill hole bore boring through blind spot centre center pilot peck',
  'design.fastener.list':
    'screw bolt nut thread threaded tapped pilot clearance metric imperial M3 M4 M5 M6 M8 size chart',
  'design.pocket.add':
    'recess cavity hollow hollowed cutout depression slot groove mill inside clear area dogbone relief corner step rebate rabbet',
  'design.profile.add':
    'contour outline outside inside perimeter cutout cut out through free part tabs bridges holding tab onion skin dogbone relief boundary silhouette',
  'design.facing.add': 'surface surfacing flatten flat level plane skim face top flattening deck',
  'design.line.add':
    'groove slot engrave engraving scribe score vcarve v carve carving v-groove path open curve stroke single line kerf',
  'design.mark.add': 'spot centre center punch dimple scribe witness v carve mark drill start',
  'design.engraving.add':
    'engrave decorative decoration ornament motif texture vcarve v carve carving relief art logo pattern',
  'design.text.set':
    'write writing lettering letters label engrave engraving font words name plate number numbers vcarve v carve carving inscription sign',
  'design.text.fonts': 'font typeface lettering ttf otf',
  'design.surfaceFinish.add':
    'brushed perlage engine turning jewelling polish texture look grain satin decorative',
  'design.clones.add':
    'copy copies repeat array grid row rows matrix circular circle polar bolt mirror mirrored pattern duplicate multiple many instances several',
  'design.clones.': 'copy repeat array grid polar mirror instances',
  'design.pattern.add':
    'heatsink fins pins honeycomb grid array ventilation vent grille perforated lattice repeat rows cells circular',
  'design.duplicate': 'copy again clone',
  'design.joint.set': 'glue laminate layers stack tongue ridge groove interlock',
  'design.plane.set':
    'angled tilted incline inclined slope sloped 3+2 five axis 5 axis draft angle',
  'design.feature.remove': 'delete erase',
  'design.operation.remove':
    'delete erase pocket drilling profile facing chamfer line mark cut feature',
  'design.part.remove': 'delete erase body',
  'design.shape.remove': 'delete erase sketch',
  'design.operation.move': 'reorder order sequence before after rearrange',
  'design.feature.move': 'reorder order sequence before after rearrange',
  'design.operation.tool.set': 'cutter bit change choose select pick end mill',
  'design.tool.candidates': 'best cutter bit choose which suitable',
  // design: shapes, import, parts
  'design.shape.add':
    'sketch draw drawing contour curve polygon ellipse circle rectangle spline bezier arc polyline path rounded corners outline geometry star hexagon freeform mirror',
  'design.shape.item.update': 'sketch edit mirror offset repeat round corners geometry',
  'design.shape.import':
    'svg dxf vector drawing file load open read artwork logo illustrator inkscape autocad ai outline trace',
  'design.reference.import': 'stl step stp mesh model solid 3d cad file load open read body fusion',
  'design.reference.find': 'recognise recognize features detect holes pockets levels slice model',
  'design.reference.compare':
    'difference deviation original model check verify inspect accuracy simulation simulated',
  'design.part.add':
    'new body blank workpiece stock material start sheet panel board block size dimensions',
  'design.part.update':
    'resize size thickness blank workpiece general tolerance iso 2768 origin datum',
  'design.part.evaluate': 'check validate rebuild solid manufacturable dfm preview simulate',
  'design.measure': 'distance length angle dimension caliper coordinates point',
  'design.warning.list': 'problems errors issues manufacturable dfm check validate',
  'design.split.set':
    'pieces segments sections divide long large oversize big finger joint dovetail dowel pin key puzzle join assembly',
  'design.split.suggest': 'pieces segments sections divide long large oversize big too fit',
  'project.variable.': 'parameter parameters parametric formula expression equation constant',
  // plan
  'plan.create': 'cam job new machining process',
  'plan.operation.update':
    'roughing rough finishing finish spring pass ramp ramping helix helical plunge entry lead in out climb conventional direction stepover stepdown depth per pass layer cut doc woc peck pecking dwell stock to leave allowance adaptive trochoidal hsm clearing raster offset strategy speed feed rate rpm spindle stickout tabs parameters settings',
  'plan.pass.types':
    'roughing rough finishing finish spring ramp helix helical plunge entry lead in climb conventional direction stepover stepdown depth per pass layer peck dwell allowance stock to leave adaptive trochoidal clearing strategy options parameters settings',
  'plan.operation.feeds.get':
    'feed rate rpm spindle speed chipload chip load surface speed sfm doc woc horsepower power calculator plunge',
  'plan.operation.optimize': 'faster quicker reduce time shorten adaptive clearing stepover',
  'plan.operation.list': 'cam order sequence duration cycle time how long',
  'plan.operation.move': 'reorder order sequence before after rearrange',
  'feedsSpeeds.suggest':
    'feed feeds rate rpm spindle speed chipload chip load stepdown depth per pass surface sfm calculator material aluminium aluminum wood plywood mdf acrylic plastic brass steel',
  'plan.tool.suggest': 'best cutter bit which choose recommended job suitable',
  'plan.tool.assign': 'change cutter bit swap select choose end mill different',
  'plan.setup.': 'flip side second op orientation',
  'plan.setup.update':
    'origin datum work coordinate system wcs zero offset flip turn over second side safe height clearance retract orientation tiling tile rotate',
  'plan.setup.split': 'second side flip turn over two sided double workpiece',
  'plan.alignment.set': 'flip turn over second side two sided double register registration locate',
  'plan.aid.set': 'dowel pin pins registration flip second side two sided double locate marks',
  'plan.workholding.set':
    'clamp clamps clamping stock workpiece vise vice fixture hold holding down screw tape double sided vacuum collision obstacle spoilboard',
  'plan.toolpath.generate': 'tool path calculate compute generate gcode cam simulate simulation',
  'plan.toolpath.get': 'tool path moves preview time duration length how long take',
  'plan.export':
    'gcode g-code nc ngc tap cnc file output write save post process postprocess postprocessor program machining cycle time duration how long take estimate',
  'plan.warning.list':
    'problems errors issues collision crash check validate verify safe safety holder clash',
  // library
  'library.tool.add':
    'end mill endmill router bit cutter drill vbit v bit ball nose bull nose burr compression spiral flute',
  'library.tool.list':
    'end mill endmill router bit cutter drill vbit v bit ball nose available my tools inventory',
  'library.stock.add':
    'material blank workpiece sheet plate board panel plywood mdf wood timber hardwood softwood aluminium aluminum brass acrylic raw',
  'library.stock.list':
    'material blank workpiece sheet plate board panel plywood mdf wood timber hardwood softwood aluminium aluminum brass acrylic raw available',
  'library.machine.add': 'cnc router mill grbl travel work area envelope axis spindle laser size',
  'library.machine.get': 'cnc router mill travel work area envelope limits spindle laser size',
  'library.machine.update': 'cnc router travel work area envelope limits spindle laser size bed',
  'library.machine.list': 'cnc router mill available my machines',
  // the plan clamps a job (plan.workholding.set): shared words here would rank five of these first
  'library.workholding.': 'device own',
  'library.cuttingPreset.': 'feeds speeds recipe material settings favourite',
  // project, history, jobs
  'project.create': 'new file document start blank',
  'project.open': 'load file document existing',
  'project.save': 'write file store keep',
  'project.close': 'quit exit',
  'project.recovery.list': 'lost crash restore backup unsaved autosave',
  'history.undo': 'revert back rollback last change mistake',
  'job.wait': 'finish finished result done poll progress status',
  'job.pause': 'feed hold stop halt',
  'job.abort': 'cancel stop halt kill emergency',
  // run
  'run.job.start': 'cut cutting begin go stream send gcode program simulate simulation dry air',
  'run.workZero.set':
    'touch off touchoff origin zero axis axes x y z datum g54 g10 g92 wcs home work',
  'run.machine.probeZ': 'touch off touchoff plate zero z axis height probe probing',
  'run.machine.home': 'homing limit switches reference $h',
  'run.machine.jog': 'jogging move manually position axis step nudge',
  'run.machine.reset': 'emergency stop estop e-stop halt panic soft',
  'run.machine.unlock': 'alarm clear lock $x',
  'run.machine.resetUnlock': 'alarm clear limit switch hit',
  'run.console.send': 'mdi command terminal gcode send',
  'run.connection.open': 'connect usb serial port controller virtual simulator simulate',
  'run.override.set': 'slower faster feed rate spindle speed during',
  'run.job.continue': 'resume tool change m0 m6 next',
}
