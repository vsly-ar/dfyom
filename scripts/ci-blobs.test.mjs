import { describe, expect, it } from 'vitest'
import { blobProblem } from './ci-blobs.mjs'

describe('ci-blobs: one Vitest blob report per shard', () => {
  it('accepts a complete set', () => {
    expect(blobProblem(['blob-2-3.json', 'blob-1-3.json', 'blob-3-3.json'])).toBeUndefined()
    expect(blobProblem(['blob-1-1.json'])).toBeUndefined()
  })

  it('names what is missing or odd', () => {
    expect(blobProblem([])).toBe('no blob reports')
    expect(blobProblem(['blob-1-4.json', 'blob-3-4.json'])).toBe(
      'missing the blob report of shard 2, 4 of 4',
    )
    expect(blobProblem(['blob-1-2.json', 'blob-1-3.json'])).toMatch(/different shard counts/)
    expect(blobProblem(['blob-1-1.json', 'notes.txt'])).toMatch(/notes\.txt/)
  })
})
