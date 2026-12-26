// Docs lint helpers: enforce docs/conventions/documentation.md (index, status line, links).
// The checks themselves run as a Vitest test: scripts/docs-lint.test.mjs.
// The backlog, its details and the log: docs/plans/hardening.md.
//
//   node scripts/docs-lint.mjs               the problems of the plans, exit 1 if there are any
//   node scripts/docs-lint.mjs --next-id [n] the next free DF id, or the next n
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const STATUS_VALUES = ['stub', 'draft', 'accepted', 'implemented']
/** ADRs may also be superseded/deprecated instead of edited (documentation.md rule 6). */
export const ADR_STATUS_VALUES = [...STATUS_VALUES, 'proposed', 'superseded', 'deprecated']

/** All `*.md` files below `dir`, as absolute paths, sorted. */
export function listMarkdown(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => join(e.parentPath, e.name))
    .sort()
}

function stripFences(md) {
  return md.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '')
}

/** Remove fenced code blocks and inline code spans so their contents are not parsed as links. */
export function stripCode(md) {
  return stripFences(md).replace(/`[^`\n]*`/g, '')
}

/** Link targets of inline links `[t](target "title")` and reference definitions `[t]: target`. */
export function extractLinks(md) {
  const text = stripCode(md)
  const links = []
  for (const m of text.matchAll(/\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)/g))
    links.push(m[1] ?? m[2])
  for (const m of text.matchAll(/^\s{0,3}\[[^\]]+\]:\s+<?(\S+?)>?(?:\s|$)/gm)) links.push(m[1])
  return links
}

/** GitHub heading anchor slug (github-slugger rules, applied to the rendered heading text). */
export function slug(heading) {
  const text = heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1') // links/images -> text
    .replace(/`([^`]*)`/g, '$1') // code spans -> text
    .replace(/(^|\W)[*_]{1,3}(\S(?:.*?\S)?)[*_]{1,3}(?=\W|$)/g, '$1$2') // emphasis markers
    .replace(/<[^>]+>/g, '') // inline HTML tags
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-')
}

/** Anchors GitHub generates for all ATX headings of a document (duplicates get -1, -2, …). */
export function anchors(md) {
  const seen = new Map()
  const result = new Set()
  for (const m of stripFences(md).matchAll(/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = slug(m[1])
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    result.add(n === 0 ? base : `${base}-${n}`)
  }
  return result
}

/** The `Status:` value near the top of a doc (first 5 lines), or undefined. */
export function statusOf(md) {
  const head = md.split('\n').slice(0, 5).join('\n')
  return /^Status:\s*\**([a-z]+)\**/m.exec(head)?.[1]
}

const isExternal = (target) => /^[a-z][a-z0-9+.-]*:/i.test(target)

/**
 * Broken relative links of one markdown file: missing files, and `#anchors` that match
 * no heading in the target markdown file (anchors into non-markdown files are not checked).
 * `read` and `anchorsOf` can be memoized by a caller checking many files.
 */
export function brokenLinks(
  file,
  read = (f) => readFileSync(f, 'utf8'),
  anchorsOf = (f) => anchors(read(f)),
) {
  const problems = []
  for (const target of extractLinks(read(file))) {
    if (isExternal(target)) continue
    const [rawPath, fragment] = target.split('#', 2)
    const path = decodeURIComponent(rawPath ?? '')
    const resolved = path === '' ? file : resolve(dirname(file), path)
    let stat
    try {
      stat = statSync(resolved)
    } catch {
      problems.push(`${target}: file not found`)
      continue
    }
    if (fragment === undefined || fragment === '' || !stat.isFile() || !resolved.endsWith('.md'))
      continue
    if (!anchorsOf(resolved).has(decodeURIComponent(fragment).toLowerCase()))
      problems.push(
        `${target}: no heading for #${fragment} in ${relative(dirname(file), resolved) || 'this file'}`,
      )
  }
  return problems
}

// --- The plans: next.md, the backlog (hardening.md, backlog/<area>.md) and the log (archive/) ---

/** The areas of the backlog, in the order of the page; each has a section and a details file. */
export const AREAS = ['Design', 'Plan', 'Toolpaths', 'Run', 'Laser', 'App', 'Tests']

/** The first words a gate may have (hardening.md#gate). */
const GATE =
  /^(alpha [0-7]|stage \d[a-c]?|machine|check|decision|open|any|later|on request|blocked)(,|$)/

/** Rows up to this id may have the severity `S?`: they come from before every row had one. */
const LAST_UNRATED = 1435

/** Bytes a plan page may have. The log has no limit: it is searched, not read. */
export const SIZE_LIMITS = {
  'next.md': 6_000,
  'hardening.md': 40_000,
  'backlog/*.md': 40_000,
}
/** A row is one short line; its detail is in backlog/. */
const MAX_ROW = 260

const ROW = /^- \[([^\]]+)\]\(([^)]+)\) · (S[1-4?]) · ([^·]+) · ([^·]+) · (\S.*)$/
const dfNumber = (id) => (id.startsWith('DF') ? Number(id.slice(2)) : undefined)

/** The part of a page below `## <heading>`, up to the next heading of that level. */
function section(md, heading) {
  const start = md.indexOf(`\n## ${heading}\n`)
  if (start < 0) return ''
  const end = md.indexOf('\n## ', start + 1)
  return md.slice(start, end < 0 ? undefined : end)
}

/** The `### <id>` blocks of a details or log page: `{ ids, part, heading, body }`. */
export function parseEntries(md) {
  return stripFences(md)
    .split(/^### /m)
    .slice(1)
    .map((block) => {
      const [heading, ...rest] = block.split('\n')
      const [, names, part] = /^(.*?)(?: \((part[^)]*)\))?$/.exec(heading.trim())
      return {
        ids: names.split(', '),
        part,
        heading: heading.trim(),
        body: rest.join('\n').split(/^## /m)[0].trim(),
      }
    })
}

/**
 * What is wrong with the plans. `next` and `backlog` are the texts of next.md and hardening.md,
 * `details` and `log` map a file name (`design.md`, `log-2026-12.md`) to its text.
 */
export function planProblems({ next, backlog, details, log }) {
  const problems = []
  const tooBig = (name, text, limit) => {
    const size = Buffer.byteLength(text)
    if (size > limit) problems.push(`${name}: ${size} bytes, the limit is ${limit}`)
  }
  tooBig('next.md', next, SIZE_LIMITS['next.md'])
  tooBig('hardening.md', backlog, SIZE_LIMITS['hardening.md'])
  for (const [name, text] of Object.entries(details))
    tooBig(`backlog/${name}`, text, SIZE_LIMITS['backlog/*.md'])

  // The rows: one line each, complete, under their area, sorted
  const rows = new Map()
  let heading = ''
  let last
  for (const line of section(backlog, 'Open items').split('\n')) {
    if (line.startsWith('### ')) {
      heading = line.slice(4).trim()
      last = undefined
      if (!AREAS.includes(heading)) problems.push(`hardening.md: no area is called ${heading}`)
      continue
    }
    if (line.trim() === '' || line.startsWith('## ')) continue
    const m = ROW.exec(line)
    if (!m) {
      problems.push(
        `hardening.md: not a row "- [id](link) · severity · area · gate · title": ${line.slice(0, 80)}`,
      )
      continue
    }
    const [, id, link, severity, area, gate, title] = m
    const n = dfNumber(id)
    if (line.length > MAX_ROW)
      problems.push(`${id}: the row has ${line.length} characters, the limit is ${MAX_ROW}`)
    if (rows.has(id)) problems.push(`${id}: twice in the backlog`)
    rows.set(id, area)
    if (area !== heading) problems.push(`${id}: area ${area} in the section ${heading}`)
    if (severity === 'S?' && n > LAST_UNRATED) problems.push(`${id}: needs a severity S1–S4`)
    if (!GATE.test(gate)) problems.push(`${id}: unknown gate "${gate}"`)
    if (/^done\b/i.test(gate) || /^(done|closed|dropped)\b/i.test(title))
      problems.push(`${id}: done rows belong in the log`)
    const wanted = `backlog/${heading.toLowerCase()}.md#${slug(id)}`
    if (link !== wanted) problems.push(`${id}: links to ${link}, not to ${wanted}`)
    if (n !== undefined) {
      if (last !== undefined && n < last) problems.push(`${id}: not sorted by id`)
      last = n
    }
  }

  // The details: one per row, not done
  const detailed = new Set()
  for (const [name, text] of Object.entries(details))
    for (const { ids, heading: title, body } of parseEntries(text)) {
      const id = ids[0]
      if (ids.length > 1 || id !== title) problems.push(`backlog/${name}: "${title}" is no id`)
      if (detailed.has(id)) problems.push(`${id}: two details in backlog/`)
      detailed.add(id)
      if (!rows.has(id)) problems.push(`${id}: a detail in backlog/${name} without a row`)
      if (body === '') problems.push(`${id}: its detail is empty`)
      if (/^(\*\*)?(done|closed|dropped) \d{4}-\d\d-\d\d/im.test(body))
        problems.push(`${id}: its detail says it is done; move it to the log`)
    }
  for (const id of rows.keys()) if (!detailed.has(id)) problems.push(`${id}: no detail in backlog/`)

  // The log: an id once, unless an entry says that it is a part
  const logged = new Set()
  const parts = new Set()
  for (const [name, text] of Object.entries(log))
    for (const { ids, part, heading: title, body } of parseEntries(text)) {
      if (part && parts.has(title)) problems.push(`${title}: twice in the log`)
      parts.add(title)
      for (const id of ids) {
        if (part) continue
        if (logged.has(id)) problems.push(`${id}: twice in the log`)
        logged.add(id)
        if (rows.has(id))
          problems.push(`${id}: open in the backlog and in ${name}; head that entry "(part)"`)
        if (dfNumber(id) > LAST_UNRATED && !/^(done|closed|dropped) \d{4}-\d\d-\d\d/m.test(body))
          problems.push(`${id}: its entry in ${name} does not say "done YYYY-MM-DD"`)
      }
    }
  return problems
}

/** The first DF id above every id the texts name: also those only mentioned are taken. */
export function nextId(texts) {
  let max = 0
  for (const text of texts)
    for (const m of text.matchAll(/\bDF(\d+)\b/g)) max = Math.max(max, Number(m[1]))
  return max + 1
}

/** Reads what `planProblems` needs from `docs/plans`. */
export function readPlans(plans) {
  const read = (f) => readFileSync(f, 'utf8')
  const pages = (dir, wanted) =>
    Object.fromEntries(
      listMarkdown(join(plans, dir))
        .filter((f) => wanted.test(basename(f)))
        .map((f) => [basename(f), read(f)]),
    )
  return {
    next: read(join(plans, 'next.md')),
    backlog: read(join(plans, 'hardening.md')),
    details: pages('backlog', /./),
    log: pages('archive', /^log-\d{4}-\d\d\.md$/),
  }
}

/**
 * Links to a detail in backlog/ from a doc that is not part of the backlog: they break when the
 * item is done. `targets` are the link targets of `file`.
 */
export function detailLinks(file, plans, targets) {
  const backlog = join(plans, 'backlog')
  if (file === join(plans, 'hardening.md') || file.startsWith(backlog)) return []
  return targets.filter(
    (t) =>
      !isExternal(t) &&
      resolve(dirname(file), decodeURIComponent(t.split('#')[0])).startsWith(join(backlog, '/')) &&
      t.includes('.md'),
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const docs = join(import.meta.dirname, '..', 'docs')
  const [flag, count = '1'] = process.argv.slice(2)
  if (flag === '--next-id') {
    const first = nextId(listMarkdown(docs).map((f) => readFileSync(f, 'utf8')))
    const n = Math.max(1, Number(count) || 1)
    console.log(n === 1 ? `DF${first}` : `DF${first}–DF${first + n - 1}`)
  } else {
    const problems = planProblems(readPlans(join(docs, 'plans')))
    for (const p of problems) console.error(p)
    process.exitCode = problems.length > 0 ? 1 : 0
  }
}
