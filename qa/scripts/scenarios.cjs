#!/usr/bin/env node
'use strict'
/**
 * Client scenario sheets → the scenario map → test-case docs, plus coverage.
 *
 *   npm run qa:scenarios -- inspect <file> [--source <name>] [--draft]
 *                          what a sheet looks like: header guess, column roles, 10 parsed rows.
 *                          --draft saves a draft layout in qa/state/sheets/ for a person to approve.
 *   npm run qa:scenarios -- approve-layout --draft <file> [--by <name>]
 *                          after a person's yes in chat: add the draft layout to qa/scenarios/sheet-map.json
 *   npm run qa:scenarios -- import [<file>]
 *                          read every sheet in qa/scenarios/source/ (or one file there) into qa/scenarios/scenario-map.csv
 *   npm run qa:scenarios -- link [--rows <sel>]
 *                          existing projects: list candidate existing tests per row in qa/state/link-candidates.csv
 *   npm run qa:scenarios -- link --approved <decisions.csv>
 *                          after a person's yes: apply the decisions (linked, weak, missing) to the map
 *   npm run qa:scenarios -- docs [--rows <sel>] [--overwrite]
 *                          Draft test-case docs for rows without one; gives each row its TC ID
 *   npm run qa:scenarios -- next-tc <prefix>           the next free TC ID in a series
 *   npm run qa:scenarios -- suggest-areas              draft areas.csv lines for rows with no area
 *   npm run qa:scenarios -- add-areas --approved <ids|all>
 *   npm run qa:scenarios -- workbook                   the coverage workbook (in the evidence folder)
 *   npm run qa:scenarios -- doc-sync [--tc A,B]        is each spec still in step with its doc?
 *   npm run qa:scenarios -- synced --tc A,B            after a spec was updated from its doc: record it
 *
 * Row selectors (--rows): "2-5,10" when there is one source, else "<source>:2-5" or "<source>:<tab>!3-4".
 * Hand-edited map columns (tc_id, flow, status, notes, defects, last_run_*) are kept on import.
 */
const fs = require('node:fs')
const path = require('node:path')
const { readCsvObjects, writeCsvObjects } = require('./lib/csv.cjs')
const { P, ROOT, rel, walk, scanSpecs, rolesInFile, readFrontMatter, slug, writeFileFriendly, isInside, stripComments } = require('./lib/repo.cjs')
const { config, formatTitle } = require('./lib/config.cjs')
const sheet = require('./lib/sheet.cjs')
const areasLib = require('./lib/areas.cjs')
const docsync = require('./lib/docsync.cjs')
const { ensureDefectsHome } = require('./defects.cjs')

const { project } = config()
const MAP_COLUMNS = [
  'source', 'scenario_key', 'tab', 'sheet_row', 'client_id', 'group', 'title', 'area', 'flow', 'tc_id', 'status', 'notes',
  'roles', 'tags', 'spec_file', 'test_case_doc', 'last_run_result', 'last_run_at', 'last_run_id', 'defects',
]
const MANUAL_COLUMNS = ['tc_id', 'flow', 'status', 'notes', 'defects', 'last_run_result', 'last_run_at', 'last_run_id']
const SHEET_STATE = path.join(P.state, 'sheets')
const SUGGESTIONS = path.join(P.state, 'area-suggestions.csv')
const LINK_CANDIDATES = path.join(P.state, 'link-candidates.csv')
const SOURCE_EXT = /\.(csv|xlsx)$/i

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim()
const today = () => new Date().toISOString().slice(0, 10)
const emptyRow = () => Object.fromEntries(MAP_COLUMNS.map((c) => [c, '']))

function ensureHome() {
  for (const d of [path.dirname(P.map), P.sources, P.testCaseDocs, SHEET_STATE]) fs.mkdirSync(d, { recursive: true })
  ensureDefectsHome()
}

const readMap = () => (fs.existsSync(P.map) ? readCsvObjects(P.map).rows : [])
function writeMap(rows) {
  if (!writeFileFriendly(P.map, () => writeCsvObjects(P.map, MAP_COLUMNS, rows))) {
    process.exitCode = 1
    return false
  }
  return true
}

/** The row selector for --rows, with a clear error when the source is ambiguous. */
function selector(spec, rows) {
  if (!spec) return null
  const sources = new Set(rows.filter((r) => r.source).map((r) => r.source))
  if (!/:/.test(spec) && sources.size > 1) throw new Error(`There are ${sources.size} sheets (${[...sources].join(', ')}). Say which one: --rows <source>:${spec}`)
  return sheet.rowSelector(spec)
}

/** Every sheet file in qa/scenarios/source/ (or the one named, which must be in there). */
function sourceFiles(file) {
  if (file) {
    const full = path.resolve(file)
    if (!fs.existsSync(full)) throw new Error(`No such sheet: ${file}. Save the client sheet in ${rel(P.sources)}/ and give its path.`)
    if (!isInside(P.sources, full)) throw new Error(`Put the sheet in ${rel(P.sources)}/ first, then import it from there.`)
    return [full]
  }
  return fs.existsSync(P.sources) ? fs.readdirSync(P.sources).filter((f) => SOURCE_EXT.test(f) && !f.startsWith('~$')).map((f) => path.join(P.sources, f)) : []
}

// ---- inspect and approve layouts ------------------------------------------------------------------

async function cmdInspect(args) {
  const file = args._[0]
  if (!file) throw new Error('Usage: qa:scenarios -- inspect <file> [--source <name>] [--draft]')
  const full = path.resolve(file)
  const source = slug(String(args.source || path.basename(file).replace(SOURCE_EXT, '').replace(/\d{4}[-_]?\d{2}[-_]?\d{2}/, '')), 20).toLowerCase() || 'sheet'
  if (!/^[a-z0-9][a-z0-9-]*$/.test(source)) throw new Error('--source must be lower case letters, digits and -, for example uat')
  const { layouts } = sheet.loadSheetMap(P.sheetMap)
  const tables = await sheet.inspect(full, { source, layouts })
  for (const t of tables) {
    console.log(`\n${path.basename(file)}${t.tab ? ` / tab "${t.tab}"` : ''}: ${t.rows} rows, header on row ${t.headerRow}, ${t.scenarios} scenarios`)
    console.log(t.matchedLayout ? `  Matches the approved layout "${t.matchedLayout}".` : '  No approved layout matches. Draft layout below.')
    console.log(`  Header: ${t.headers.map((h, i) => `${String.fromCharCode(65 + i)}="${h}"`).join(' ')}`)
    const cols = Object.entries(t.layout.columns).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(', ')
    console.log(`  Columns: ${cols} | fill down: ${(t.layout.fillDown || []).join(', ') || 'none'} | ${t.layout.rowModel} | key: ${t.layout.key}`)
    for (const s of t.sample) console.log(`  row ${s.sheet_row}: ${s.client_id ? `[${s.client_id}] ` : ''}${s.group ? `${s.group} | ` : ''}${s.title}${s.steps ? ` (steps: ${s.steps.split('\n').length})` : ''}`)
  }
  if (args.draft) {
    fs.mkdirSync(SHEET_STATE, { recursive: true })
    const drafts = tables.filter((t) => !t.matchedLayout)
    if (!drafts.length) return console.log('\nEvery tab already matches an approved layout. No draft written.')
    // One draft per file: tabs with the same header become one layout without a fixed tab.
    const layout = { ...drafts[0].layout, tab: drafts.length > 1 ? null : drafts[0].layout.tab }
    const out = path.join(SHEET_STATE, `${slug(layout.id, 40).toLowerCase()}.draft.json`)
    if (!isInside(SHEET_STATE, out)) throw new Error('The draft layout name is not valid.')
    fs.writeFileSync(out, `${JSON.stringify(layout, null, 2)}\n`)
    console.log(`\nDraft layout saved: ${rel(out)}. Show it to the person. After their yes:\n  npm run qa:scenarios -- approve-layout --draft ${rel(out)}`)
  }
}

function cmdApproveLayout(args) {
  if (!args.draft) throw new Error('Approve a layout only after a person said yes: qa:scenarios -- approve-layout --draft <qa/state/sheets/x.draft.json>')
  const draftFile = path.resolve(args.draft)
  if (!isInside(SHEET_STATE, draftFile)) throw new Error(`The draft must be in ${rel(SHEET_STATE)}/.`)
  const layout = JSON.parse(fs.readFileSync(draftFile, 'utf8'))
  const current = sheet.loadSheetMap(P.sheetMap)
  const errors = sheet.validateLayout(layout, current.layouts)
  if (errors.length) throw new Error(`Not added. Fix the draft (${rel(draftFile)}), then try again:\n  - ${errors.join('\n  - ')}`)
  layout.approved = { by: args.by || '', on: today() }
  fs.mkdirSync(path.dirname(P.sheetMap), { recursive: true })
  fs.writeFileSync(P.sheetMap, `${JSON.stringify({ layouts: [...current.layouts, layout] }, null, 2)}\n`)
  fs.rmSync(draftFile)
  console.log(`Layout "${layout.id}" added to ${rel(P.sheetMap)}. Now run: npm run qa:scenarios -- import`)
}

// ---- import ----------------------------------------------------------------------------------------

/** Fill the derived columns of one map row from the areas and the spec files. */
function deriveRow(row, areas, specsById) {
  const out = { ...row }
  if (row.title) {
    const a = areasLib.findArea(areas, row)
    out.area = a ? a.area_id : ''
  }
  const spec = row.tc_id ? specsById.get(row.tc_id) : null
  if (spec) {
    out.spec_file = spec.file
    out.tags = spec.tags.join(' ')
    out.roles = rolesInFile(spec.file).join('>')
  } else if (row.tc_id && ['linked', 'weak'].includes(out.status)) {
    out.spec_file = ''
    out.status = 'spec_missing'
  }
  out.test_case_doc = findTestCaseDoc(out) || ''
  return out
}

let docIndex = null
function findTestCaseDoc(row) {
  if (!docIndex) {
    docIndex = walk(P.testCaseDocs, (f) => f.endsWith('.md')).map((d) => ({ file: rel(d), fm: readFrontMatter(fs.readFileSync(d, 'utf8')) }))
  }
  const hit = docIndex.find((d) => (row.tc_id && d.fm.tc_id === row.tc_id) || (row.scenario_key && d.fm.scenario_key === row.scenario_key))
  return hit ? hit.file : null
}

/** Merge freshly read scenarios into the map. Returns { rows, added, removed }. Hand-edited columns are kept. */
function mergeScenarios(scenarios, existingRows, areas, specs) {
  const specsById = new Map(specs.filter((s) => s.tcId).map((s) => [s.tcId, s]))
  const byKey = new Map(existingRows.filter((r) => r.scenario_key).map((r) => [r.scenario_key, r]))
  const seen = new Set()
  const added = []
  const rows = []
  for (const s of scenarios) {
    const prev = byKey.get(s.key)
    const base = emptyRow()
    if (prev) {
      for (const c of MANUAL_COLUMNS) base[c] = prev[c] ?? ''
      seen.add(s.key)
    } else {
      base.status = 'new'
      added.push(s)
    }
    const fromSheet = { source: s.source, scenario_key: s.key, tab: s.tab || '', sheet_row: s.sheet_row, client_id: s.client_id, group: s.group, title: s.title }
    rows.push(deriveRow({ ...base, ...fromSheet }, areas, specsById))
  }
  const removed = []
  for (const r of existingRows) {
    if (!r.scenario_key) rows.push(deriveRow({ ...emptyRow(), ...r }, areas, specsById))
    else if (!seen.has(r.scenario_key)) {
      removed.push(r)
      rows.push(deriveRow({ ...r, status: 'removed_from_sheet' }, areas, specsById))
    }
  }
  // Tests that no row points to are listed as not_in_sheet (each once).
  const mapped = new Set(rows.map((r) => r.tc_id).filter(Boolean))
  for (const s of specs) {
    if (s.tcId && !mapped.has(s.tcId)) {
      mapped.add(s.tcId)
      rows.push(deriveRow({ ...emptyRow(), tc_id: s.tcId, title: s.name, status: 'not_in_sheet' }, areas, specsById))
    }
  }
  return { rows, added, removed }
}

async function cmdImport(args) {
  ensureHome()
  const files = sourceFiles(args._[0])
  if (!files.length) throw new Error(`No sheet found. Save the client sheet (.csv or .xlsx) in ${rel(P.sources)}/, then run the import again.`)
  const { layouts } = sheet.loadSheetMap(P.sheetMap)
  const { scenarios, unknown } = await sheet.readSources(files, layouts)
  if (unknown.length) {
    console.log(`These sheets match no approved layout, so they were not imported:`)
    for (const f of unknown) console.log(`  ${rel(f)}  ->  npm run qa:scenarios -- inspect "${rel(f)}" --draft`)
    console.log('A person approves each new layout in chat first. The other sheets are imported now.')
    process.exitCode = 2
    if (!scenarios.length) return
  }
  // Keep rows of sheets that were not read this time (another file, or an unknown layout).
  const readSourcesNow = new Set(scenarios.map((s) => s.source))
  const existing = readMap()
  const keep = existing.filter((r) => r.scenario_key && !readSourcesNow.has(r.source))
  const { rows, added, removed } = mergeScenarios(scenarios, existing.filter((r) => !keep.includes(r)), areasLib.loadAreas(), scanSpecs())
  if (!writeMap([...keep, ...rows])) return
  const noArea = rows.filter((r) => r.title && r.scenario_key && !r.area)
  const noTest = rows.filter((r) => r.scenario_key && r.status !== 'removed_from_sheet' && !r.tc_id)
  console.log(`Scenario map updated: ${rel(P.map)}`)
  console.log(`  scenarios: ${scenarios.length} | new: ${added.length} | removed from sheet: ${removed.length} | without a test: ${noTest.length} | without an area: ${noArea.length}`)
  for (const a of added.slice(0, 40)) console.log(`  NEW     ${sheet.rowRef(a)}: ${a.title}`)
  for (const r of removed) console.log(`  REMOVED ${r.tc_id || ''} ${r.title}`)
  if (noArea.length) writeSuggestions(rows, areasLib.loadAreas())
  if (project.kind === 'existing' && added.length) console.log('\nExisting project: run "npm run qa:scenarios -- link" to find the existing tests for the new rows.')
}

// ---- link rows to existing tests (existing projects) ----------------------------------------------

const STOP = new Set('a an the of to and or with in on for is are be as by from that this it at verify verifies check checks test tests should can user users'.split(' '))
const words = (t) => new Set(norm(t).replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter((w) => w && !STOP.has(w) && w.length > 1))
function similarity(a, b) {
  const A = words(a)
  const B = words(b)
  if (!A.size || !B.size) return 0
  let both = 0
  for (const w of A) if (B.has(w)) both++
  return both / Math.min(A.size, B.size)
}

/** The step titles (test.step names) inside one test, for docs written from existing tests. */
function stepTitles(specFile, line) {
  try {
    const src = stripComments(fs.readFileSync(path.join(ROOT, specFile), 'utf8')).split('\n').slice(line - 1).join('\n')
    const end = src.search(/\n\s*test(?:\.\w+)?\(\s*['"`]/)
    const body = end > 0 ? src.slice(0, end) : src
    return [...body.matchAll(/test\.step\(\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g)].map((m) => m[2])
  } catch {
    return []
  }
}

/** Candidate existing tests for each row without a link: by the client's ID, a TC ID in the title, then by title words. */
function linkCandidates(rows, specs, areas) {
  const out = []
  for (const r of rows) {
    if (!r.scenario_key || r.tc_id || r.status === 'removed_from_sheet') continue
    const area = areasLib.areaById(areas, r.area)
    const scored = specs
      .filter((s) => s.tcId)
      .map((s) => {
        let score = similarity(r.title, s.name)
        let why = `title words ${Math.round(score * 100)}%`
        if (r.client_id && s.title.includes(r.client_id)) [score, why] = [1, `the test title holds the client ID ${r.client_id}`]
        if (String(r.title).includes(s.tcId)) [score, why] = [1, `the row names ${s.tcId}`]
        if (area && area.spec_folder && s.file.startsWith(`${area.spec_folder.replace(/\/$/, '')}/`)) score += 0.1
        return { s, score, why }
      })
      .filter((x) => x.score >= 0.34)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
    out.push({ row: r, candidates: scored })
  }
  return out
}

function cmdLink(args) {
  ensureHome()
  const rows = readMap()
  if (args.approved) return applyLinks(args.approved, rows)
  const pick = selector(args.rows, rows)
  const specs = scanSpecs()
  const found = linkCandidates(pick ? rows.filter(pick) : rows, specs, areasLib.loadAreas())
  const lines = []
  for (const { row, candidates } of found) {
    const best = candidates[0]
    lines.push({
      scenario_key: row.scenario_key,
      row: sheet.rowRef(row),
      title: row.title,
      candidate_tc: best ? best.s.tcId : '',
      candidate_file: best ? `${best.s.file}:${best.s.line}` : '',
      why: best ? best.why : 'no similar test',
      other_candidates: candidates.slice(1).map((c) => `${c.s.tcId} (${c.why})`).join('; '),
      decision: best && best.score >= 0.99 ? 'linked' : best ? 'check' : 'missing',
      note: '',
    })
  }
  fs.mkdirSync(P.state, { recursive: true })
  writeCsvObjects(LINK_CANDIDATES, ['scenario_key', 'row', 'title', 'candidate_tc', 'candidate_file', 'why', 'other_candidates', 'decision', 'note'], lines)
  const count = (d) => lines.filter((l) => l.decision === d).length
  console.log(`Link candidates for ${lines.length} rows: ${count('linked')} sure, ${count('check')} to check, ${count('missing')} with no similar test.`)
  console.log(`Saved in ${rel(LINK_CANDIDATES)}.`)
  console.log('Next: read each candidate test. Set decision to linked (it covers the row), weak (it exists but does not prove the row) or missing.')
  console.log('Show the table to the person. After their yes: npm run qa:scenarios -- link --approved ' + rel(LINK_CANDIDATES))
}

function applyLinks(file, rows) {
  const full = path.resolve(file)
  if (!isInside(P.state, full)) throw new Error(`The decisions file must be in ${rel(P.state)}/.`)
  const decisions = readCsvObjects(full).rows
  const specs = new Map(scanSpecs().filter((s) => s.tcId).map((s) => [s.tcId, s]))
  const used = new Set(rows.filter((r) => r.scenario_key && r.tc_id).map((r) => r.tc_id))
  const problems = []
  let changed = 0
  for (const d of decisions) {
    const r = rows.find((x) => x.scenario_key === d.scenario_key)
    if (!r) {
      problems.push(`${d.scenario_key}: no such row in the map`)
      continue
    }
    if (d.decision === 'check') {
      problems.push(`${d.row}: still "check". Decide linked, weak or missing.`)
      continue
    }
    if (d.decision === 'missing') {
      r.status = 'missing'
    } else if (['linked', 'weak'].includes(d.decision)) {
      if (!specs.has(d.candidate_tc)) {
        problems.push(`${d.row}: ${d.candidate_tc || '(blank)'} is not a test in this project`)
        continue
      }
      if (used.has(d.candidate_tc) && r.tc_id !== d.candidate_tc) {
        problems.push(`${d.row}: ${d.candidate_tc} is already linked to another row`)
        continue
      }
      used.add(d.candidate_tc)
      r.tc_id = d.candidate_tc
      r.status = d.decision
      // Drop the separate not_in_sheet row of that test.
      const orphan = rows.findIndex((x) => !x.scenario_key && x.tc_id === d.candidate_tc)
      if (orphan >= 0) rows.splice(orphan, 1)
    } else {
      problems.push(`${d.row}: unknown decision "${d.decision}"`)
      continue
    }
    if (d.note) r.notes = [r.notes, d.note].filter(Boolean).join(' ')
    changed++
  }
  const areas = areasLib.loadAreas()
  const specsById = new Map([...specs])
  const updated = rows.map((r) => deriveRow(r, areas, specsById))
  if (!writeMap(updated)) return
  console.log(`Applied ${changed} link decision(s) to ${rel(P.map)}.`)
  for (const p of problems) console.log(`  NOT APPLIED ${p}`)
  if (problems.length) process.exitCode = 1
}

// ---- TC IDs and docs -------------------------------------------------------------------------------

function nextTc(prefix, specs = scanSpecs(), mapRows = readMap()) {
  const p = String(prefix)
  if (!p) throw new Error('next-tc needs a prefix, for example TC_REQ_')
  const used = [
    ...specs.map((s) => s.tcId),
    ...mapRows.map((r) => r.tc_id),
    ...walk(P.testCaseDocs, (f) => f.endsWith('.md')).map((d) => readFrontMatter(fs.readFileSync(d, 'utf8')).tc_id),
  ].filter((id) => id && id.startsWith(p))
  const nums = used.map((id) => Number(id.slice(p.length))).filter((n) => Number.isInteger(n))
  const next = (nums.length ? Math.max(...nums) : 0) + 1
  return `${p}${String(next).padStart(project.tcId.digits, '0')}`
}

const yamlText = (s) => JSON.stringify(String(s || '').replace(/\s+/g, ' ').trim())

/** A Draft test-case doc. Sheet steps and expected results prefill the table; existing tests add their step titles. */
function renderDoc(row, area, extra = {}) {
  const tags = [...new Set([...project.tags.always, ...areasLib.list(area && area.tags)])]
  const roles = areasLib.list(area && area.roles)
  const fromSheet = (extra.steps || '').split('\n').map((s) => s.replace(/^\s*\d+[.)]\s*/, '').trim()).filter(Boolean)
  const expected = (extra.expected || '').split('\n').map((s) => s.trim()).filter(Boolean)
  const fromSpec = extra.specSteps || []
  let table
  // One expected result per step when the sheet gives one per step; otherwise it belongs to the last step.
  const perStep = expected.length === fromSheet.length
  if (fromSheet.length) table = fromSheet.map((s, i) => [s, perStep ? expected[i] : i === fromSheet.length - 1 ? expected.join(' ') || '(the planner confirms)' : '(the planner confirms)'])
  else if (fromSpec.length) table = fromSpec.map((s) => [s, '(the planner writes the check this step makes)'])
  else table = [['(The planner writes each step from the live app)', '(One exact, checkable result per step)']]
  const steps = table.map(([a, e], i) => `| ${String(i + 1).padStart(2, '0')} | ${a.replace(/\|/g, '/')} | ${e.replace(/\|/g, '/')} |`).join('\n')
  const id = row.tc_id || 'TBD'
  return `---
tc_id: ${id}
source: ${row.source || ''}
scenario_key: ${yamlText(row.scenario_key)}
sheet_row: ${yamlText(sheet.rowRef(row))}
client_id: ${yamlText(row.client_id)}
sheet_scenario: ${yamlText(row.title)}
area: ${area ? area.area_id : ''}
flow: ${row.flow || ''}
roles: [${roles.join(', ')}]
tags: ${yamlText(tags.join(' '))}
priority: ${extra.priority || 'Medium'}
status: Draft
approved_by: ""
approved_on: ""
spec_file: ${yamlText(row.spec_file)}
replaces: ""
waiting_for: ""
fixme: ""
---

# ${id} - ${String(row.title).replace(/\s+/g, ' ').trim()}

## Purpose

Proves "${String(row.title).replace(/\s+/g, ' ').trim()}"${row.group ? ` (${row.group})` : ''}, from the client sheet ${sheet.rowRef(row)}.

## Preconditions

- Users (role aliases only): ${roles.map((r) => `\`${r}\``).join(', ') || '(the planner picks the role)'}
- Data: see \`qa/knowledge/test-data.md\`${extra.preconditions ? `\n- From the sheet: ${extra.preconditions}` : ''}

## Steps

| # | Action | Expected result |
|---|---|---|
${steps}

## Final check

The planner confirms every step in the live app before this doc is approved.

## Notes

- Draft written by \`qa:scenarios docs\`.${fromSheet.length ? ' The steps come from the client sheet.' : ''}
${row.spec_file ? `- Existing test: \`${row.spec_file}\`${row.status === 'weak' ? ' (marked weak: the planner writes the full check, and the test is strengthened in place after a yes)' : ''}.` : '- No test exists yet.'}
`
}

async function cmdDocs(args) {
  ensureHome()
  const rows = readMap()
  const pick = selector(args.rows, rows)
  const areas = areasLib.loadAreas()
  const specs = scanSpecs()
  const specsById = new Map(specs.filter((s) => s.tcId).map((s) => [s.tcId, s]))
  // The sheet's own steps and expected results, when it has them.
  const detail = new Map()
  try {
    const { scenarios } = await sheet.readSources(sourceFiles(), sheet.loadSheetMap(P.sheetMap).layouts)
    for (const s of scenarios) detail.set(s.key, s)
  } catch {
    // No sheet to read: docs still get the skeleton.
  }
  let created = 0
  let skipped = 0
  const noArea = []
  for (const row of rows) {
    if (!row.scenario_key || row.status === 'removed_from_sheet') continue
    if (pick && !pick(row)) continue
    const area = areasLib.areaById(areas, row.area)
    if (!area) {
      noArea.push(sheet.rowRef(row))
      skipped++
      continue
    }
    if (!row.tc_id) row.tc_id = nextTc(area.tc_prefix, specs, rows)
    if (!new RegExp(`^(?:${project.tcId.regex})$`).test(row.tc_id)) {
      console.log(`  SKIP ${sheet.rowRef(row)}: "${row.tc_id}" doesn't fit the TC ID pattern ${project.tcId.regex}`)
      skipped++
      continue
    }
    const name = `${slug(row.tc_id, 40)}-${slug(row.title.replace(/^verify\s+/i, ''), 70)}.md`
    const target = row.test_case_doc ? path.join(ROOT, row.test_case_doc) : path.join(P.testCaseDocs, ...String(area.docs_folder).split('/'), name)
    if (!isInside(P.testCaseDocs, target)) {
      console.log(`  SKIP ${sheet.rowRef(row)}: the doc path would be outside ${rel(P.testCaseDocs)}/`)
      skipped++
      continue
    }
    if (fs.existsSync(target)) {
      const fm = readFrontMatter(fs.readFileSync(target, 'utf8'))
      if (!args.overwrite || fm.status === 'Approved' || fm.status === 'Automated') {
        skipped++
        continue
      }
    }
    const spec = specsById.get(row.tc_id)
    const d = detail.get(row.scenario_key) || {}
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, renderDoc(row, area, { ...d, specSteps: spec ? stepTitles(spec.file, spec.line) : [] }))
    row.test_case_doc = rel(target)
    if (!row.status || row.status === 'new') row.status = spec ? 'linked' : 'missing'
    created++
  }
  writeMap(rows)
  console.log(`Test-case docs: ${created} written, ${skipped} skipped (existing, approved, or no area). Folder: ${rel(P.testCaseDocs)}`)
  if (noArea.length) console.log(`  No area for: ${noArea.join(', ')}. Run: npm run qa:scenarios -- suggest-areas`)
}

// ---- areas -----------------------------------------------------------------------------------------

const abbreviate = (text) => {
  const w = String(text).toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean)
  return !w.length ? 'AREA' : w.length === 1 ? w[0].slice(0, 6) : w.map((x) => x[0]).join('').slice(0, 5)
}
const mostCommon = (values) => {
  const counts = new Map()
  for (const v of values.filter(Boolean)) counts.set(v, (counts.get(v) || 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || ''
}

/** The shared prefix of a list of TC IDs ("REQ-TC-01","REQ-TC-07" -> "REQ-TC-"). */
function idPrefix(ids) {
  if (!ids.length) return ''
  let p = ids[0]
  for (const id of ids) while (!id.startsWith(p)) p = p.slice(0, -1)
  return p.replace(/\d+$/, '')
}

/** Draft areas.csv lines for rows with no area: one per sheet group (or per source when there are no groups). */
function suggestAreas(rows, areas, specs = scanSpecs()) {
  const usedIds = new Set(areas.map((a) => a.area_id))
  const usedPrefixes = new Set(areas.map((a) => a.tc_prefix))
  const groups = new Map()
  for (const r of rows.filter((x) => x.scenario_key && !x.area && x.status !== 'removed_from_sheet')) {
    const k = `${r.source}|${norm(r.group)}`
    if (!groups.has(k)) groups.set(k, { source: r.source, group: r.group, rows: [] })
    groups.get(k).rows.push(r)
  }
  const roles = (project.login.roles || []).map((r) => r.alias)
  const out = []
  for (const g of groups.values()) {
    const name = g.group || g.source
    let id = slug(name, 30).toLowerCase() || 'area'
    for (let n = 2; usedIds.has(id); n++) id = `${slug(name, 26).toLowerCase()}-${n}`
    usedIds.add(id)
    // Existing projects: the folder and ID series of the tests linked to these rows, when there are any.
    const linked = g.rows.map((r) => specs.find((s) => s.tcId && s.tcId === r.tc_id)).filter(Boolean)
    const folder = linked.length ? mostCommon(linked.map((s) => path.posix.dirname(s.file))) : `${project.playwright.testDir}/${slug(name, 30)}`
    let prefix = linked.length ? idPrefix(linked.map((s) => s.tcId)) : ''
    if (!prefix && project.kind === 'existing') prefix = idPrefix(specs.filter((s) => s.tcId).map((s) => s.tcId))
    if (!prefix) {
      const stem = abbreviate(name)
      prefix = `TC_${stem}_`
      for (let n = 2; usedPrefixes.has(prefix); n++) prefix = `TC_${stem}${n}_`
    }
    usedPrefixes.add(prefix)
    out.push({
      id: String(out.length + 1),
      rows: g.rows.length,
      area_id: id,
      status: 'Draft',
      source: g.source,
      match_group: g.group,
      match_title: '',
      match_area_value: '',
      spec_folder: folder,
      docs_folder: slug(name, 40),
      tc_prefix: prefix,
      tags: `@${id.replace(/-/g, '')}`,
      roles: mostCommon(g.rows.map((r) => r.roles && r.roles.split('>')[0])) || roles[0] || '',
      page_objects: '',
      flows: '',
      notes: `Suggested on ${today()} for ${g.rows.length} row(s) of "${name}".`,
    })
  }
  return out
}

function writeSuggestions(rows, areas) {
  const suggestions = suggestAreas(rows, areas)
  if (!suggestions.length) {
    if (fs.existsSync(SUGGESTIONS)) fs.rmSync(SUGGESTIONS)
    return suggestions
  }
  fs.mkdirSync(P.state, { recursive: true })
  writeCsvObjects(SUGGESTIONS, ['id', 'rows', ...areasLib.AREA_COLUMNS], suggestions)
  console.log('\nSuggested areas for the rows with no area. Nothing is added until a person approves:')
  for (const a of suggestions) console.log(`  [${a.id}] ${a.rows} row(s) | "${a.match_group || a.source}" -> ${a.spec_folder} | ${a.tc_prefix} | ${a.tags} | role ${a.roles || '(none)'}`)
  console.log(`  Saved in ${rel(SUGGESTIONS)}. To change one, edit that file.`)
  console.log('  After a person approves: npm run qa:scenarios -- add-areas --approved <ids, for example 1,2, or all>')
  return suggestions
}

function cmdAddAreas(args) {
  if (!args.approved) throw new Error('Add areas only after a person approves them: npm run qa:scenarios -- add-areas --approved <ids|all>')
  if (!fs.existsSync(SUGGESTIONS)) throw new Error('No suggestions yet. Run: npm run qa:scenarios -- suggest-areas')
  const draft = readCsvObjects(SUGGESTIONS).rows
  const ids = args.approved === 'all' ? draft.map((d) => d.id) : String(args.approved).split(',').map((x) => x.trim()).filter(Boolean)
  const missing = ids.filter((id) => !draft.some((d) => d.id === id))
  if (missing.length) throw new Error(`No suggestion with id ${missing.join(', ')}. See ${rel(SUGGESTIONS)}.`)
  const areas = areasLib.loadAreas()
  const accepted = []
  const problems = []
  for (const d of draft.filter((x) => ids.includes(x.id))) {
    const line = Object.fromEntries(areasLib.AREA_COLUMNS.map((c) => [c, d[c] ?? '']))
    line.status = 'Approved'
    line.notes = `${line.notes} Approved ${today()}.`
    const errors = areasLib.validateArea(line, [...areas, ...accepted])
    if (errors.length) problems.push(`  [${d.id}] ${d.area_id}: ${errors.join('; ')}`)
    else accepted.push(line)
  }
  if (problems.length) throw new Error(`Nothing was added. Fix these in ${rel(SUGGESTIONS)}, then try again:\n${problems.join('\n')}`)
  fs.mkdirSync(path.dirname(P.areas), { recursive: true })
  if (!writeFileFriendly(P.areas, () => areasLib.saveAreas([...areas, ...accepted]))) return
  for (const a of accepted) {
    fs.mkdirSync(path.join(ROOT, a.spec_folder), { recursive: true })
    fs.mkdirSync(path.join(P.testCaseDocs, ...a.docs_folder.split('/')), { recursive: true })
    console.log(`Added area ${a.area_id}: ${a.spec_folder} (${a.tc_prefix})`)
  }
  const all = areasLib.loadAreas()
  const specsById = new Map(scanSpecs().filter((s) => s.tcId).map((s) => [s.tcId, s]))
  writeMap(readMap().map((r) => deriveRow(r, all, specsById)))
  const left = draft.filter((d) => !ids.includes(d.id))
  if (left.length) writeCsvObjects(SUGGESTIONS, ['id', 'rows', ...areasLib.AREA_COLUMNS], left)
  else fs.rmSync(SUGGESTIONS)
}

// ---- workbook, doc-sync ----------------------------------------------------------------------------

async function cmdWorkbook(args) {
  const ExcelJS = require('exceljs')
  const rows = readMap()
  const specs = scanSpecs()
  const wb = new ExcelJS.Workbook()
  const header = (ws) => {
    ws.getRow(1).font = { bold: true }
    ws.views = [{ state: 'frozen', ySplit: 1 }]
  }
  const s1 = wb.addWorksheet('Scenarios')
  s1.columns = [
    { header: 'Sheet', key: 'ref', width: 16 },
    { header: 'Client ID', key: 'client_id', width: 12 },
    { header: 'Group', key: 'group', width: 28 },
    { header: 'Scenario', key: 'title', width: 70 },
    { header: 'Area', key: 'area', width: 16 },
    { header: 'TC ID', key: 'tc_id', width: 16 },
    { header: 'Status', key: 'status', width: 18 },
    { header: 'Last result', key: 'last_run_result', width: 12 },
    { header: 'Last run', key: 'last_run_at', width: 22 },
    { header: 'Defects', key: 'defects', width: 20 },
    { header: 'Spec', key: 'spec_file', width: 60 },
    { header: 'Test-case doc', key: 'test_case_doc', width: 60 },
  ]
  rows.forEach((r) => s1.addRow({ ...r, ref: r.scenario_key ? sheet.rowRef(r) : '' }))
  header(s1)

  const s2 = wb.addWorksheet('Coverage')
  s2.columns = [
    { header: 'Area', key: 'area', width: 24 },
    { header: 'Rows', key: 'rows', width: 8 },
    { header: 'With a test', key: 'tested', width: 12 },
    { header: 'Weak tests', key: 'weak', width: 12 },
    { header: 'Last run passed', key: 'passed', width: 16 },
    { header: 'Last run failed', key: 'failed', width: 16 },
  ]
  const groups = new Map()
  for (const r of rows.filter((x) => x.scenario_key && x.status !== 'removed_from_sheet')) {
    const k = r.area || '(no area)'
    const g = groups.get(k) || { area: k, rows: 0, tested: 0, weak: 0, passed: 0, failed: 0 }
    g.rows++
    if (r.tc_id && r.spec_file) g.tested++
    if (r.status === 'weak') g.weak++
    if (r.last_run_result === 'passed') g.passed++
    if (['failed', 'broken', 'timedOut'].includes(r.last_run_result)) g.failed++
    groups.set(k, g)
  }
  groups.forEach((g) => s2.addRow(g))
  header(s2)

  const s3 = wb.addWorksheet('Not in sheet')
  s3.columns = [
    { header: 'TC ID', key: 'tcId', width: 22 },
    { header: 'Test', key: 'name', width: 80 },
    { header: 'File', key: 'file', width: 80 },
  ]
  const inMap = new Set(rows.filter((r) => r.scenario_key).map((r) => r.tc_id))
  specs.filter((s) => s.tcId && !inMap.has(s.tcId)).forEach((s) => s3.addRow(s))
  header(s3)

  // The workbook only ever goes into the evidence folder.
  const home = path.join(P.runArtifacts, 'traceability')
  const out = args.out ? path.resolve(args.out) : path.join(home, `Coverage-${today()}.xlsx`)
  if (!isInside(P.runArtifacts, out) || !/\.xlsx$/i.test(out)) throw new Error(`--out must be an .xlsx file inside ${rel(P.runArtifacts)}/.`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  await wb.xlsx.writeFile(out)
  console.log(`Coverage workbook: ${rel(out)}`)
}

function cmdDocSync(args) {
  const docs = docsync.docsByTc()
  const specs = scanSpecs()
  const specFor = (tc) => (specs.find((s) => s.tcId === tc) || {}).file || ''
  const ids = args.tc ? args.tc.split(',').map((s) => s.trim()).filter(Boolean) : [...docs.keys()].sort()
  const states = ids.map((tc) => docsync.syncState(tc, docs, specFor))
  const changed = states.filter((s) => s.state === 'changed')
  for (const s of states) {
    if (s.state === 'changed') console.log(`CHANGED  ${s.tcId}  ${s.doc} -> ${s.spec}: ${s.why}. ${docsync.SYNC_FIX}${s.tcId}`)
    else if (args.tc) console.log(`${s.state === 'ok' ? 'OK      ' : 'SKIP    '} ${s.tcId}  ${s.why}`)
  }
  console.log(changed.length
    ? `\ndoc-sync: ${changed.length} spec(s) out of date. Don't rerun them before they are updated.`
    : `\ndoc-sync: every checked spec is in step with its doc (${states.filter((s) => s.state === 'ok').length} checked).`)
}

function cmdSynced(args) {
  if (!args.tc) throw new Error('synced needs --tc <TC IDs>')
  const docs = docsync.docsByTc()
  for (const tc of args.tc.split(',').map((s) => s.trim()).filter(Boolean)) {
    const doc = docs.get(tc)
    if (!doc) console.log(`SKIP  ${tc}: no test-case doc with this TC ID`)
    else console.log(`OK    ${tc}: ${doc} marked in step with its spec (spec_synced: ${docsync.markSynced(doc)})`)
  }
}

function parseArgs(rest) {
  const args = { _: [] }
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (['--overwrite', '--draft-only'].includes(a)) args[a.slice(2)] = true
    else if (a === '--draft' && (!rest[i + 1] || rest[i + 1].startsWith('--'))) args.draft = true
    else if (a.startsWith('--')) args[a.slice(2)] = rest[++i]
    else args._.push(a)
  }
  return args
}

async function main(argv) {
  const [cmd, ...rest] = argv
  const args = parseArgs(rest)
  switch (cmd) {
    case 'inspect':
      return cmdInspect(args)
    case 'approve-layout':
      return cmdApproveLayout(args)
    case 'import':
      return cmdImport(args)
    case 'link':
      return cmdLink(args)
    case 'docs':
      return cmdDocs(args)
    case 'next-tc':
      return console.log(nextTc(args._[0] || ''))
    case 'suggest-areas':
      ensureHome()
      if (!writeSuggestions(readMap(), areasLib.loadAreas()).length) console.log('Every row has an area. Nothing to suggest.')
      return undefined
    case 'add-areas':
      return cmdAddAreas(args)
    case 'workbook':
      return cmdWorkbook(args)
    case 'doc-sync':
      return cmdDocSync(args)
    case 'synced':
      return cmdSynced(args)
    default:
      console.log('Usage: npm run qa:scenarios -- <inspect <file> [--draft] | approve-layout --draft <file> | import [file] | link [--approved <file>] | docs [--rows sel] | next-tc <prefix> | suggest-areas | add-areas --approved <ids|all> | workbook | doc-sync [--tc A,B] | synced --tc A,B>')
      process.exitCode = cmd ? 1 : 0
  }
  return undefined
}

module.exports = { MAP_COLUMNS, mergeScenarios, linkCandidates, similarity, nextTc, renderDoc, suggestAreas, idPrefix, stepTitles, readMap, formatTitle }

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
