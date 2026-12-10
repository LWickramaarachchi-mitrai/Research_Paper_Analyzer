'use strict'
/**
 * Reads client scenario sheets (CSV or xlsx) in any layout.
 *
 * A layout says which column is which. Layouts live in qa/scenarios/sheet-map.json, and a script writes them
 * only after a person approves them in chat. A layout is recognised by its header names (in any order), so a
 * renamed file or moved columns still match. A sheet that matches no layout is reported, never guessed.
 *
 * Layout fields:
 *   id, source            a short name; source names the scenarios in the map (for example "uat")
 *   files                 optional file-name globs this layout is for, e.g. ["uat*.csv"]
 *   tab                   optional worksheet name (xlsx); blank = every tab whose header matches
 *   headerRow             optional 1-based row of the header; blank = find it by the "match" names
 *   match                 the header names that must all be present
 *   columns               { id, group, title, steps, expected, priority, role, preconditions, area, notes }
 *                         each is a header name, "col:C" (a column letter), or null
 *   fillDown              roles whose blank cells repeat the value above (for example ["group"])
 *   rowModel              "one-row" (one scenario per row) or "multi-row" (steps on the rows below)
 *   continuation          multi-row only: { when: "id-and-title-blank", append: ["steps", "expected"] }
 *   key                   "id-column" (the client's ID) or "text" (source + group + title)
 */
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { parseCsv } = require('./csv.cjs')

const ROLES = ['id', 'group', 'title', 'steps', 'expected', 'priority', 'role', 'preconditions', 'area', 'notes']
const norm = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()
const headerKey = (s) => norm(s).toLowerCase().replace(/[\s_]+/g, ' ').replace(/[^a-z0-9# .]/g, '').trim()

/** Header words for each column role. "exact" must equal the header; "contains" may appear inside it. */
const ROLE_WORDS = {
  id: { exact: ['id', 'test id', 'tc id', 'case id', 'test case id', 'scenario id', 'ref', 'reference', 'no', 'no.', '#', 's.no', 'sl no', 'sr no', 'uat id'], contains: [] },
  group: { exact: ['module', 'feature', 'area', 'group', 'category', 'section', 'epic', 'component', 'test case', 'automation test case', 'functionality'], contains: ['module', 'feature'] },
  title: { exact: ['scenario', 'test scenario', 'title', 'test case title', 'test case name', 'summary', 'name', 'test', 'test scenarios', 'automation test scenarios', 'scenarios', 'description'], contains: ['scenario', 'title'] },
  steps: { exact: ['steps', 'test steps', 'step', 'procedure', 'actions', 'test step'], contains: ['step'] },
  expected: { exact: ['expected result', 'expected', 'expected results', 'expected outcome', 'expected behaviour', 'expected behavior'], contains: ['expected'] },
  priority: { exact: ['priority', 'severity'], contains: ['priority'] },
  role: { exact: ['role', 'user', 'user role', 'actor', 'persona'], contains: ['role'] },
  preconditions: { exact: ['precondition', 'preconditions', 'pre-conditions', 'prerequisites', 'pre requisites'], contains: ['precondition', 'prerequisite'] },
  notes: { exact: ['notes', 'comments', 'remarks', 'note'], contains: [] },
  area: { exact: [], contains: [] },
}

/** Column letters to a 0-based index: "A" -> 0, "AA" -> 26. */
function letterIndex(letters) {
  let n = 0
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}
const indexLetter = (i) => (i < 26 ? String.fromCharCode(65 + i) : indexLetter(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)))

/** Every table in a file: [{ tab, rows: string[][] }]. CSV gives one table; xlsx one per worksheet. Merged cells repeat their value. */
async function readTables(file) {
  if (/\.xlsx$/i.test(file)) {
    const ExcelJS = require('exceljs')
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.readFile(file)
    return wb.worksheets.map((ws) => {
      const rows = []
      const width = ws.columnCount
      ws.eachRow({ includeEmpty: true }, (row, n) => {
        const cells = []
        for (let c = 1; c <= width; c++) {
          const cell = row.getCell(c)
          const source = cell.isMerged && cell.master ? cell.master : cell
          cells.push(norm(source.text))
        }
        rows[n - 1] = cells
      })
      return { tab: ws.name, rows: Array.from(rows, (r) => r || []) }
    })
  }
  if (/\.(csv|txt)$/i.test(file)) {
    const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '')
    return [{ tab: '', rows: parseCsv(text).map((r) => r.map(norm)) }]
  }
  throw new Error(`Can't read ${path.basename(file)}: use a .csv or .xlsx file.`)
}

const filled = (cells) => (cells || []).filter((c) => norm(c)).length

/** Which role a header cell has, or null. */
function roleOfHeader(text) {
  const k = headerKey(text)
  if (!k) return null
  for (const role of ROLES) if (ROLE_WORDS[role].exact.includes(k)) return role
  for (const role of ROLES) if (ROLE_WORDS[role].contains.some((w) => k.includes(w))) return role
  return null
}

/** The most likely header row (0-based) in the first rows of a table. */
function findHeaderRow(rows, maxScan = 20) {
  let best = -1
  let bestScore = 0
  for (let i = 0; i < Math.min(rows.length, maxScan); i++) {
    const cells = rows[i] || []
    if (filled(cells) < 2) continue
    const roles = new Set(cells.map(roleOfHeader).filter(Boolean))
    const score = roles.size * 10 + (roles.has('title') ? 5 : 0) - i * 0.1
    if (score > bestScore) {
      best = i
      bestScore = score
    }
  }
  if (best >= 0) return best
  return rows.findIndex((r) => filled(r) >= 2)
}

/** A first guess of which header is which role: { role: headerText }. */
function guessColumns(headers) {
  const out = Object.fromEntries(ROLES.map((r) => [r, null]))
  headers.forEach((h, i) => {
    const role = roleOfHeader(h)
    if (role && !out[role]) out[role] = norm(h) || `col:${indexLetter(i)}`
  })
  // Two plain columns and no title found: the second is the title, the first the group (the classic sheet).
  const used = headers.map((h, i) => (norm(h) ? i : -1)).filter((i) => i >= 0)
  if (!out.title && used.length >= 2) {
    out.title = norm(headers[used[1]])
    if (!out.group) out.group = norm(headers[used[0]])
  }
  return out
}

/** Find a column by header name or "col:X". Returns -1 when absent. */
function colIndex(headers, ref) {
  if (!ref) return -1
  const m = /^col:([A-Z]+)$/i.exec(String(ref))
  if (m) return letterIndex(m[1])
  return headers.findIndex((h) => headerKey(h) === headerKey(ref))
}

/** Does this header row hold every "match" name of the layout? */
const headerMatches = (headers, layout) => (layout.match || []).length > 0 && layout.match.every((name) => headers.some((h) => headerKey(h) === headerKey(name)))

/** Simple file-name glob test (* and ?). */
function nameMatches(file, globs) {
  if (!globs || !globs.length) return true
  const base = path.basename(file).toLowerCase()
  return globs.some((g) => new RegExp(`^${String(g).toLowerCase().replace(/[.+^$()|[\]\\{}]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`).test(base))
}

/** Which layout fits which table of a file: [{ layout, table, headerIndex }]. */
function matchLayouts(file, tables, layouts) {
  const hits = []
  for (const table of tables) {
    for (const layout of layouts) {
      if (!nameMatches(file, layout.files)) continue
      if (layout.tab && layout.tab !== table.tab) continue
      // The approved header row first; if the client added rows above it, the header is found by its names.
      const scan = [...Array(Math.min(table.rows.length, 25)).keys()]
      const candidates = layout.headerRow ? [layout.headerRow - 1, ...scan.filter((i) => i !== layout.headerRow - 1)] : scan
      const headerIndex = candidates.find((i) => headerMatches(table.rows[i] || [], layout))
      if (headerIndex !== undefined) {
        hits.push({ layout, table, headerIndex })
        break
      }
    }
  }
  return hits
}

const textKey = (s) => norm(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/**
 * The scenarios in one table: [{ source, key, tab, sheet_row, client_id, group, title, steps, expected, priority, role, preconditions, area, notes }].
 * sheet_row is the 1-based row number, for people only. The key stays the same when rows move.
 */
function parseTable(table, headerIndex, layout) {
  const headers = table.rows[headerIndex] || []
  const idx = Object.fromEntries(ROLES.map((r) => [r, colIndex(headers, (layout.columns || {})[r])]))
  const fillDown = new Set(layout.fillDown || [])
  const multi = layout.rowModel === 'multi-row'
  const append = new Set((layout.continuation && layout.continuation.append) || ['steps', 'expected'])
  const last = {}
  const out = []
  let current = null
  for (let i = headerIndex + 1; i < table.rows.length; i++) {
    const cells = table.rows[i] || []
    if (!filled(cells)) continue
    const rec = Object.fromEntries(ROLES.map((r) => [r, idx[r] >= 0 ? norm(cells[idx[r]]) : '']))
    if (multi && current && !rec.id && !rec.title) {
      for (const r of append) if (rec[r]) current[r].push(rec[r])
      continue
    }
    for (const r of fillDown) {
      if (rec[r]) last[r] = rec[r]
      else rec[r] = last[r] || ''
    }
    if (!rec.title) continue
    current = { ...rec, steps: rec.steps ? [rec.steps] : [], expected: rec.expected ? [rec.expected] : [], sheet_row: i + 1 }
    out.push(current)
  }
  const seen = new Map()
  return out.map((s) => {
    const base = layout.key === 'id-column' && s.id
      ? `${layout.source}:${s.id}`
      : `${layout.source}:${crypto.createHash('sha1').update(`${textKey(s.group)}|${textKey(s.title)}`).digest('hex').slice(0, 10)}`
    const n = (seen.get(base) || 0) + 1
    seen.set(base, n)
    return {
      source: layout.source,
      key: n > 1 ? `${base}~${n}` : base,
      tab: table.tab,
      sheet_row: String(s.sheet_row),
      client_id: s.id,
      group: s.group,
      title: s.title,
      steps: s.steps.join('\n'),
      expected: s.expected.join('\n'),
      priority: s.priority,
      role: s.role,
      preconditions: s.preconditions,
      area: s.area,
      notes: s.notes,
    }
  })
}

/** The approved layouts. */
function loadSheetMap(file) {
  if (!fs.existsSync(file)) return { layouts: [] }
  const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''))
  return { layouts: Array.isArray(data.layouts) ? data.layouts : [] }
}

/** Problems with a layout before it is approved. Returns plain messages (empty = fine). */
function validateLayout(layout, others = []) {
  const errors = []
  if (!/^[a-z0-9][a-z0-9-]*$/.test(String(layout.id || ''))) errors.push('id must be lower case letters, digits and -')
  if (!/^[a-z0-9][a-z0-9-]*$/.test(String(layout.source || ''))) errors.push('source must be lower case letters, digits and -')
  if (!Array.isArray(layout.match) || !layout.match.length) errors.push('match needs at least one header name')
  if (!layout.columns || !layout.columns.title) errors.push('columns.title is required')
  if (layout.rowModel && !['one-row', 'multi-row'].includes(layout.rowModel)) errors.push('rowModel must be one-row or multi-row')
  if (layout.key && !['id-column', 'text'].includes(layout.key)) errors.push('key must be id-column or text')
  if (layout.key === 'id-column' && !(layout.columns || {}).id) errors.push('key id-column needs columns.id')
  for (const role of Object.keys(layout.columns || {})) if (!ROLES.includes(role)) errors.push(`unknown column role "${role}"`)
  if (others.some((o) => o.id === layout.id)) errors.push(`a layout with id "${layout.id}" already exists`)
  return errors
}

/** A draft layout for a table, from the guessed header. A person approves (or changes) it before use. */
function draftLayout(file, table, headerIndex, source) {
  const headers = table.rows[headerIndex] || []
  const columns = guessColumns(headers)
  const nextRows = table.rows.slice(headerIndex + 1, headerIndex + 30)
  const ci = (role) => colIndex(headers, columns[role])
  const blanksBelow = (role) => ci(role) >= 0 && nextRows.some((r) => filled(r) && !norm(r[ci(role)]))
  const multi = ci('steps') >= 0 && nextRows.some((r) => filled(r) && !norm(r[ci('title')]) && norm(r[ci('steps')]))
  const ids = ci('id') >= 0 ? nextRows.map((r) => norm(r[ci('id')])).filter(Boolean) : []
  const idsUnique = ids.length > 0 && new Set(ids).size === ids.length
  return {
    id: `${source}-v1`,
    source,
    files: [path.basename(file).replace(/\d{4}[-_]?\d{2}[-_]?\d{2}/, '*')],
    tab: table.tab || null,
    headerRow: headerIndex + 1,
    match: Object.values(columns).filter((v) => v && !/^col:/.test(v)),
    columns,
    fillDown: ['group', 'area'].filter((r) => blanksBelow(r) && !multi),
    rowModel: multi ? 'multi-row' : 'one-row',
    continuation: multi ? { when: 'id-and-title-blank', append: ['steps', 'expected'] } : undefined,
    key: idsUnique ? 'id-column' : 'text',
  }
}

/** What a sheet looks like, for a person or an agent: header guesses and sample rows per table. */
async function inspect(file, { source = 'sheet', sampleRows = 10, layouts = [] } = {}) {
  const tables = await readTables(file)
  const matched = matchLayouts(file, tables, layouts)
  return tables.map((table) => {
    const hit = matched.find((m) => m.table === table)
    const headerIndex = hit ? hit.headerIndex : findHeaderRow(table.rows)
    const layout = hit ? hit.layout : draftLayout(file, table, headerIndex, source)
    const scenarios = headerIndex >= 0 ? parseTable(table, headerIndex, layout) : []
    return {
      tab: table.tab,
      rows: table.rows.length,
      headerRow: headerIndex + 1,
      headers: table.rows[headerIndex] || [],
      matchedLayout: hit ? hit.layout.id : null,
      layout,
      scenarios: scenarios.length,
      sample: scenarios.slice(0, sampleRows),
    }
  })
}

/** Read every approved sheet: { scenarios, unknown: [file], tablesWithoutLayout: [{file, tab}] }. */
async function readSources(files, layouts) {
  const scenarios = []
  const unknown = []
  for (const file of files) {
    const tables = await readTables(file)
    const hits = matchLayouts(file, tables, layouts)
    if (!hits.length) {
      unknown.push(file)
      continue
    }
    for (const h of hits) scenarios.push(...parseTable(h.table, h.headerIndex, h.layout).map((s) => ({ ...s, file: path.basename(file) })))
  }
  return { scenarios, unknown }
}

/**
 * Parse a row selector: "2-5,10" (one source), "uat:2-5", or "uat:Approvals!3-4".
 * Returns a test function for a map row { source, tab, sheet_row }.
 */
function rowSelector(spec) {
  if (!spec) return null
  const parts = String(spec).split(',').map((s) => s.trim()).filter(Boolean)
  let ctx = { source: null, tab: null }
  const tests = []
  for (const part of parts) {
    const m = /^(?:([a-z0-9-]+):)?(?:([^!]+)!)?(\d+)(?:-(\d+))?$/i.exec(part)
    if (!m) throw new Error(`Bad row list "${spec}". Use 2-5,10 or <source>:2-5 (for example uat:2-5).`)
    if (m[1]) ctx = { source: m[1].toLowerCase(), tab: null }
    if (m[2]) ctx = { ...ctx, tab: m[2] }
    const a = Number(m[3])
    const b = Number(m[4] || m[3])
    const { source, tab } = ctx
    tests.push((r) => (!source || r.source === source) && (!tab || r.tab === tab) && Number(r.sheet_row) >= Math.min(a, b) && Number(r.sheet_row) <= Math.max(a, b))
  }
  return (r) => tests.some((t) => t(r))
}

/** A short reference for people: "uat:12" or "uat:Approvals!4". */
const rowRef = (r) => `${r.source}:${r.tab ? `${r.tab}!` : ''}${r.sheet_row}`

module.exports = {
  ROLES,
  norm,
  headerKey,
  readTables,
  findHeaderRow,
  guessColumns,
  roleOfHeader,
  colIndex,
  letterIndex,
  matchLayouts,
  parseTable,
  loadSheetMap,
  validateLayout,
  draftLayout,
  inspect,
  readSources,
  rowSelector,
  rowRef,
}
