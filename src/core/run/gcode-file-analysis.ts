/**
 * Everything a window derives from an external gCode file when it loads it (hardening DF93): the
 * prepared program (`prepareGcodeFile`), the preview's moves (`fileMoves`), the operations list
 * (`fileOperations`) and the resume points "Start at" offers. One pure, headless call, so the
 * window can run it off its main thread (the renderer's file worker; ≈ 0.6 s at 148 k lines).
 * Doc: docs/modes/run.md#run-an-external-g-code-file-df93
 */
import { fileMoves, prepareGcodeFile, type FileMoves, type PreparedGcodeFile } from './gcode-file'
import { fileOperations, type RunOperation } from './operations'
import { resumePoints, scanProgram, type ResumePoint } from './recovery'

/** A loaded file's prepared program and what the Run window shows of it. */
export interface GcodeFileAnalysis {
  readonly prepared: PreparedGcodeFile
  /** The 3D preview's moves (work coordinates). */
  readonly moves: FileMoves
  /** The operations list before a run (no times: they need the controller's rates). */
  readonly operations: readonly RunOperation[]
  /** "Start at" points of the prepared program. */
  readonly points: readonly ResumePoint[]
}

/** Prepares `text` and derives the preview, the operations and the resume points from it. */
export function analyseGcodeFile(text: string): GcodeFileAnalysis {
  const prepared = prepareGcodeFile(text)
  const { lines } = prepared
  return {
    prepared,
    moves: fileMoves(lines),
    operations: fileOperations(lines, new Float64Array(lines.length)),
    points: resumePoints(scanProgram(lines)),
  }
}
