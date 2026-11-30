/**
 * Affine transforms of the SVG import: the `transform` attribute (matrix, translate, scale, rotate,
 * skewX, skewY) and composition. Matrices are SVG's `[a, b, c, d, e, f]`:
 * `x' = a·x + c·y + e`, `y' = b·x + d·y + f`.
 * Doc: docs/architecture/shapes.md#svg-import
 */
import { None, Some, type Option } from '../../../shared/result'

import { compose, IDENTITY, type Affine } from '../common/affine'
export {
  apply,
  applyLinear,
  compose,
  determinant,
  IDENTITY,
  type Affine,
  type Pt,
} from '../common/affine'

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/
const deg = (a: number): number => (a * Math.PI) / 180

/**
 * Parses a `transform` attribute; None when it is malformed (SVG: the element is then drawn
 * without the transform; the importer warns). An empty list is the identity.
 */
export function parseTransform(src: string): Option<Affine> {
  let m: Affine = IDENTITY
  let s = src.trim()
  while (s.length > 0) {
    const head = /^([a-zA-Z]+)\s*\(/.exec(s)
    if (!head) return None
    const name = head[1]!
    s = s.slice(head[0].length)
    const args: number[] = []
    for (;;) {
      s = s.replace(/^[\s,]+/, '')
      if (s.startsWith(')')) {
        s = s.slice(1)
        break
      }
      const num = NUMBER.exec(s)
      if (!num) return None
      args.push(Number(num[0]))
      s = s.slice(num[0].length)
    }
    const t = transformOf(name, args)
    if (t.isNone()) return None
    m = compose(m, t.unwrap())
    s = s.replace(/^[\s,]+/, '')
  }
  return Some(m)
}

function transformOf(name: string, a: readonly number[]): Option<Affine> {
  const n = a.length
  switch (name) {
    case 'matrix':
      return n === 6 ? Some([a[0]!, a[1]!, a[2]!, a[3]!, a[4]!, a[5]!]) : None
    case 'translate':
      return n === 1 || n === 2 ? Some([1, 0, 0, 1, a[0]!, a[1] ?? 0]) : None
    case 'scale':
      return n === 1 || n === 2 ? Some([a[0]!, 0, 0, a[1] ?? a[0]!, 0, 0]) : None
    case 'rotate': {
      if (n !== 1 && n !== 3) return None
      const c = Math.cos(deg(a[0]!))
      const s = Math.sin(deg(a[0]!))
      const r: Affine = [c, s, -s, c, 0, 0]
      if (n === 1) return Some(r)
      const cx = a[1]!
      const cy = a[2]!
      return Some(compose(compose([1, 0, 0, 1, cx, cy], r), [1, 0, 0, 1, -cx, -cy]))
    }
    case 'skewX':
      return n === 1 ? Some([1, 0, Math.tan(deg(a[0]!)), 1, 0, 0]) : None
    case 'skewY':
      return n === 1 ? Some([1, Math.tan(deg(a[0]!)), 0, 1, 0, 0]) : None
    default:
      return None
  }
}
