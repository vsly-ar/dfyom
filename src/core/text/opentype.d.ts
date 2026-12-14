// The small part of opentype.js 2.x that src/core/text/outline-font.ts uses (the package ships no
// types). From cnc-code (the user's own project, D103): `src/core/text/opentype.d.ts`.
declare module 'opentype.js' {
  export interface PathCommand {
    type: 'M' | 'L' | 'C' | 'Q' | 'Z'
    x?: number
    y?: number
    x1?: number
    y1?: number
    x2?: number
    y2?: number
  }
  export class Glyph {
    constructor(o: { name: string; unicode?: number; advanceWidth: number; path: Path })
    /** 0 = .notdef (the character isn't in the font). */
    index: number
    advanceWidth?: number
    /** Outline in font units, Y up. */
    path: { commands: PathCommand[] }
  }
  export class Font {
    constructor(o: {
      familyName: string
      styleName: string
      unitsPerEm: number
      ascender: number
      descender: number
      glyphs: Glyph[]
    })
    unitsPerEm: number
    tables: { os2?: { sCapHeight?: number } }
    charToGlyph(c: string): Glyph
    getKerningValue(left: Glyph, right: Glyph): number
    /** The font as a file; only the test fixture (font.fixture.ts) builds fonts. */
    toArrayBuffer(): ArrayBuffer
  }
  export function parse(buffer: ArrayBuffer | Uint8Array, opt?: object): Font

  // Font building, used only by the test fixture.
  export class Path {
    commands: PathCommand[]
    moveTo(x: number, y: number): void
    lineTo(x: number, y: number): void
    quadraticCurveTo(x1: number, y1: number, x: number, y: number): void
    close(): void
  }
}
