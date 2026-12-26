import { expect, it } from 'vitest'
import { cacheFile } from './prettier.mjs'

it('keeps one cache file per checkout (DP9)', () => {
  expect(cacheFile('/a')).toBe(cacheFile('/a'))
  expect(cacheFile('/a')).not.toBe(cacheFile('/a/.claude/worktrees/b'))
})
