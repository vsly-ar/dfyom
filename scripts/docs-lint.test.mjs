// Docs lint: rules from docs/conventions/documentation.md, enforced in `npm test`.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ADR_STATUS_VALUES,
  STATUS_VALUES,
  anchors,
  brokenLinks,
  detailLinks,
  extractLinks,
  listMarkdown,
  nextId,
  planProblems,
  readPlans,
  slug,
  statusOf,
} from './docs-lint.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const DOCS = join(ROOT, 'docs')
const INDEX = join(DOCS, 'README.md')
const DECISIONS = join(DOCS, 'decisions')
const docs = listMarkdown(DOCS)
const read = (f) => readFileSync(f, 'utf8')
const rel = (f) => relative(ROOT, f)

/** Absolute paths (files and folders) that a markdown file links to. */
const linkTargets = (file) =>
  new Set(
    extractLinks(read(file))
      .filter((t) => !/^[a-z][a-z0-9+.-]*:/i.test(t) && !t.startsWith('#'))
      .map((t) => resolve(dirname(file), decodeURIComponent(t.split('#')[0]))),
  )

/**
 * A doc is indexed when docs/README.md links it, links a folder containing it (e.g.
 * `decisions/`), or links its folder's README.md which in turn links it.
 */
function isIndexed(file, indexLinks) {
  if (indexLinks.has(file)) return true
  for (let d = dirname(file); d.startsWith(DOCS) && d !== DOCS; d = dirname(d))
    if (indexLinks.has(d)) return true
  const folderReadme = join(dirname(file), 'README.md')
  return (
    folderReadme !== file &&
    existsSync(folderReadme) &&
    isIndexed(folderReadme, indexLinks) &&
    linkTargets(folderReadme).has(file)
  )
}

describe('docs lint', () => {
  it('lists every doc in docs/README.md (directly, via a folder link, or via a folder README)', () => {
    const indexLinks = linkTargets(INDEX)
    const unindexed = docs.filter((f) => f !== INDEX && !isIndexed(f, indexLinks)).map(rel)
    expect(unindexed).toEqual([])
  })

  it('has a valid Status line near the top of every doc', () => {
    const bad = docs
      .filter((f) => f !== INDEX)
      .filter((f) => {
        const allowed = f.startsWith(DECISIONS) ? ADR_STATUS_VALUES : STATUS_VALUES
        return !allowed.includes(statusOf(read(f)))
      })
      .map((f) => `${rel(f)}: ${statusOf(read(f)) ?? 'missing'}`)
    expect(bad).toEqual([])
  })

  it('shows the same status in the docs/README.md map as in the doc itself', () => {
    const mismatches = []
    for (const m of read(INDEX).matchAll(
      /^\|[^|]*\|\s*\[[^\]]*\]\(([^)#]+)\)[^|]*\|\s*(\S+)\s*\|$/gm,
    )) {
      const [, target, listed] = m
      const file = resolve(DOCS, target)
      if (!STATUS_VALUES.includes(listed) || !file.endsWith('.md')) continue
      const actual = statusOf(read(file))
      if (actual !== listed) mismatches.push(`${target}: index says ${listed}, doc says ${actual}`)
    }
    expect(mismatches).toEqual([])
  })

  it('has only resolvable relative links and #anchors', () => {
    const files = [...docs, join(ROOT, 'README.md'), join(ROOT, 'CLAUDE.md')].filter(existsSync)
    // each target's headings once: re-slugging a big doc per link took seconds (timed out under load)
    const anchorsByFile = new Map()
    const anchorsOf = (f) => {
      if (!anchorsByFile.has(f)) anchorsByFile.set(f, anchors(read(f)))
      return anchorsByFile.get(f)
    }
    const broken = files.flatMap((f) =>
      brokenLinks(f, read, anchorsOf).map((p) => `${rel(f)}: ${p}`),
    )
    expect(broken).toEqual([])
  })

  it('keeps the plans short, complete and without an id used twice (docs/plans/hardening.md)', () => {
    expect(planProblems(readPlans(join(DOCS, 'plans')))).toEqual([])
  })

  it('links open items by the backlog page, not by a detail that leaves when it is done', () => {
    const plans = join(DOCS, 'plans')
    const bad = docs.flatMap((f) =>
      detailLinks(f, plans, extractLinks(read(f))).map((t) => `${rel(f)}: ${t}`),
    )
    expect(bad).toEqual([])
  })
})

describe('docs lint helpers', () => {
  it('slugs headings like GitHub', () => {
    expect(slug('v0.1 – 2.5D basics to the virtual machine')).toBe(
      'v01--25d-basics-to-the-virtual-machine',
    )
    expect(slug('4. Explicit errors (Result, Option, AppError, invariant models)')).toBe(
      '4-explicit-errors-result-option-apperror-invariant-models',
    )
    expect(slug('Pre-alpha exception: no data preservation yet')).toBe(
      'pre-alpha-exception-no-data-preservation-yet',
    )
    expect(slug('Using `fail` and [links](x.md) with **bold**')).toBe(
      'using-fail-and-links-with-bold',
    )
    expect(slug('snake_case stays')).toBe('snake_case-stays')
  })

  it('numbers duplicate headings and ignores code fences', () => {
    const a = anchors('# A\n## A\n```md\n# Not a heading\n```\n## A\n')
    expect([...a]).toEqual(['a', 'a-1', 'a-2'])
  })

  it('extracts inline and reference links but not code', () => {
    const md = '[a](x.md#h) [b](<y z.md> "t") `[c](no.md)`\n```\n[d](no.md)\n```\n[e]: ref.md\n'
    expect(extractLinks(md)).toEqual(['x.md#h', 'y z.md', 'ref.md'])
  })
})

describe('docs lint of the plans', () => {
  const row = (id, rest = 'S3 · Run · later · A title', area = 'run') =>
    `- [${id}](backlog/${area}.md#${id.toLowerCase()}) · ${rest}`
  const detail = (...ids) =>
    `# D\n\n## Items\n\n${ids.map((i) => `### ${i}\n\nText`).join('\n\n')}\n`
  const page = (...lines) =>
    `# B\n\n## Gate\n\n- **any**\n\n## Open items\n\n### Run\n\n${lines.join('\n\n')}\n\n## The log\n\n- [x](y)\n`
  const plans = (over = {}) => ({
    next: '# N\n',
    backlog: page(row('DF5'), row('DF7')),
    details: { 'run.md': detail('DF5', 'DF7') },
    log: { 'log-2026-12.md': '# L\n\n## Entries\n\n### DF6\n\nText\n\ndone 2026-12-01: x\n' },
    ...over,
  })
  const withRow = (line) => plans({ backlog: page(row('DF5'), line) })

  it('accepts a complete backlog', () => {
    expect(planProblems(plans())).toEqual([])
  })

  it.each([
    ['a missing gate', row('DF7', 'S3 · Run · A title'), /not a row/],
    ['a missing severity', row('DF7', 'Run · later · A title'), /not a row/],
    ['an unknown gate', row('DF7', 'S3 · Run · soon · A title'), /unknown gate "soon"/],
    ['a done row', row('DF7', 'S3 · Run · done 2026-12-26 · A title'), /belong in the log/],
    ['another area', row('DF7', 'S3 · Plan · later · A title'), /area Plan in the section Run/],
    ['a link elsewhere', row('DF7', undefined, 'plan'), /not to backlog\/run\.md#df7/],
    ['a long row', row('DF7', `S3 · Run · later · ${'x'.repeat(260)}`), /the limit is 260/],
  ])('refuses %s', (_, line, message) => {
    expect(planProblems(withRow(line)).join('\n')).toMatch(message)
  })

  it('refuses S? only for new ids', () => {
    const rows = page(row('DF7', 'S? · Run · later · Old'), row('DF1436', 'S? · Run · later · New'))
    const details = { 'run.md': detail('DF7', 'DF1436') }
    expect(planProblems(plans({ backlog: rows, details }))).toEqual([
      'DF1436: needs a severity S1–S4',
    ])
  })

  it('refuses an id used twice, in the backlog, its details or the log', () => {
    expect(planProblems(withRow(row('DF5')))).toContain('DF5: twice in the backlog')
    const twice = { 'run.md': detail('DF5', 'DF7', 'DF7') }
    expect(planProblems(plans({ details: twice }))).toContain('DF7: two details in backlog/')
    const log = { 'log-2026-11.md': detail('DF6'), 'log-2026-12.md': detail('DF6') }
    expect(planProblems(plans({ log }))).toEqual(['DF6: twice in the log'])
  })

  it('lets a log entry of an open item stand only as a part', () => {
    const log = (h) => plans({ log: { 'log-2026-12.md': detail(h) } })
    expect(planProblems(log('DF5')).join()).toMatch(/DF5: open in the backlog and in log-2026-12/)
    expect(planProblems(log('DF5 (part)'))).toEqual([])
  })

  it('asks for a detail per row, a row per detail, and an order by id', () => {
    const details = { 'run.md': detail('DF5', 'DF8') }
    expect(planProblems(plans({ details }))).toEqual([
      'DF8: a detail in backlog/run.md without a row',
      'DF7: no detail in backlog/',
    ])
    expect(planProblems(plans({ backlog: page(row('DF7'), row('DF5')) }))).toEqual([
      'DF5: not sorted by id',
    ])
  })

  it('refuses a detail that says it is done, and a new log entry that does not', () => {
    const details = { 'run.md': `${detail('DF5', 'DF7')}\ndone 2026-12-26: built\n` }
    expect(planProblems(plans({ details })).join()).toMatch(/DF7: its detail says it is done/)
    const log = { 'log-2026-12.md': detail('DF1436') }
    expect(planProblems(plans({ log })).join()).toMatch(/DF1436: .* does not say "done/)
  })

  it('refuses a page over its size', () => {
    expect(planProblems(plans({ next: 'x'.repeat(6001) }))).toEqual([
      'next.md: 6001 bytes, the limit is 6000',
    ])
  })

  it('finds the next free id above every one named', () => {
    expect(nextId(['DF9 and DF12', 'DF100–DF104 reserved'])).toBe(105)
  })

  it('finds links to details from outside the backlog', () => {
    const targets = ['../plans/backlog/run.md#df5', '../plans/hardening.md', '../plans/backlog/']
    expect(detailLinks('/d/modes/run.md', '/d/plans', targets)).toEqual([targets[0]])
    expect(detailLinks('/d/plans/hardening.md', '/d/plans', ['backlog/run.md#df5'])).toEqual([])
  })
})
