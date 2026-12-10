#!/usr/bin/env node
'use strict'
/**
 * Everything an agent needs to know about one test or sheet row, from the project settings.
 * Agents run this instead of guessing folders, TC IDs, tags, roles or the login call.
 *
 *   npm run qa:context -- --tc <TC ID>
 *   npm run qa:context -- --rows <selector>      for example 2-5, or uat:2-5
 *   add --json for machine-readable output
 */
const fs = require('node:fs')
const path = require('node:path')
const { P, ROOT, rel, scanSpecs } = require('./lib/repo.cjs')
const { config, formatTitle, baseUrl } = require('./lib/config.cjs')
const areasLib = require('./lib/areas.cjs')
const { rowSelector, rowRef } = require('./lib/sheet.cjs')
const { readMap, nextTc } = require('./scenarios.cjs')

const { project, qa } = config()

/** What to do with a row, in plain words. */
function advice(row) {
  switch (row.status) {
    case 'linked':
      return 'An existing test covers this row. Keep it as it is until it fails; then qa-healer makes the smallest fix.'
    case 'weak':
      return 'An existing test exists but does not prove the row. After a yes, strengthen it in place (same TC ID, same file).'
    case 'spec_missing':
      return 'The map names a test that no longer exists. Write it again from the doc.'
    case 'removed_from_sheet':
      return 'The client removed this row. Do nothing unless a person asks.'
    default:
      return row.spec_file ? 'A test exists.' : 'No test yet: plan the doc, get it approved, then generate the spec.'
  }
}

function contextFor(row, areas, specs, mapRows) {
  const area = areasLib.areaById(areas, row.area)
  const spec = row.tc_id ? specs.find((s) => s.tcId === row.tc_id) : null
  const tcId = row.tc_id || (area ? nextTc(area.tc_prefix, specs, mapRows) : '')
  const tags = [...new Set([...project.tags.always, ...areasLib.list(area && area.tags)])]
  const roles = areasLib.list(area && area.roles)
  const seeds = roles.map((r) => `${project.playwright.seedsDir}/${r}.seed.ts`)
  return {
    row: row.scenario_key ? rowRef(row) : '',
    client_id: row.client_id || '',
    title: row.title,
    group: row.group,
    status: row.status,
    advice: advice(row),
    area: area ? area.area_id : '(no area: run npm run qa:scenarios -- suggest-areas)',
    tc_id: tcId,
    tc_id_is_new: !row.tc_id && Boolean(tcId),
    test_title: tcId ? formatTitle({ id: tcId, name: String(row.title || '').replace(/\s+/g, ' ').trim(), tags }) : '',
    tags,
    spec_file: spec ? spec.file : row.spec_file || '',
    spec_folder: area ? area.spec_folder : '',
    test_case_doc: row.test_case_doc || '',
    docs_folder: area ? `${project.folders.testCaseDocs}/${area.docs_folder}` : '',
    roles,
    seed_files: seeds.map((s) => ({ file: s, exists: fs.existsSync(path.join(ROOT, s)) })),
    login: `import { loginAs } from '<relative path to ${project.login.adapter.replace(/\.ts$/, '')}>'; await loginAs(page, '<role alias>')`,
    test_import: `import { test } from '<relative path to ${project.folders.support}/testWithStepScreenshots>'`,
    page_objects: (area && area.page_objects) || project.folders.pageObjects,
    test_data: project.folders.testData,
    flows: areasLib.list(area && area.flows),
    records: (project.records || []).map((r) => r.name),
    playwright_project: project.playwright.project,
    qa_url: baseUrl(qa),
    kind: project.kind,
  }
}

function print(c) {
  const line = (k, v) => v !== '' && v != null && (!Array.isArray(v) || v.length) && console.log(`  ${k.padEnd(16)} ${Array.isArray(v) ? v.join(', ') : v}`)
  console.log(`\n${c.tc_id || '(no TC ID)'}  ${c.row ? `[${c.row}] ` : ''}${c.title}`)
  line('Status', `${c.status || '-'}: ${c.advice}`)
  line('Area', c.area)
  line('TC ID', c.tc_id_is_new ? `${c.tc_id} (next free ID; record it in the doc)` : c.tc_id)
  line('Test title', c.test_title)
  line('Tags', c.tags)
  line('Spec file', c.spec_file || `(new) put it in ${c.spec_folder}/`)
  line('Test-case doc', c.test_case_doc || `(none yet) ${c.docs_folder}/`)
  line('Roles', c.roles)
  for (const s of c.seed_files) line('Seed', `${s.file}${s.exists ? '' : ' (MISSING: ask qa-setup to make it)'}`)
  line('Login', c.login)
  line('Test import', c.test_import)
  line('Page objects', c.page_objects)
  line('Test data', c.test_data)
  line('Flows', c.flows)
  line('Record IDs', c.records)
  line('Project', `${c.kind}; Playwright project "${c.playwright_project}"; QA ${c.qa_url || '(not set)'}`)
}

function main(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') args.json = true
    else if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[++i]
  }
  if (!args.tc && !args.rows) throw new Error('Usage: npm run qa:context -- --tc <TC ID> | --rows <selector> [--json]')
  const mapRows = readMap()
  const specs = scanSpecs()
  const areas = areasLib.loadAreas()
  let rows
  if (args.tc) {
    const ids = args.tc.split(',').map((s) => s.trim()).filter(Boolean)
    rows = ids.map((id) => mapRows.find((r) => r.tc_id === id) || { tc_id: id, title: (specs.find((s) => s.tcId === id) || {}).name || '', status: specs.some((s) => s.tcId === id) ? 'not_in_sheet' : 'unknown' })
  } else {
    const sources = new Set(mapRows.filter((r) => r.source).map((r) => r.source))
    if (!/:/.test(args.rows) && sources.size > 1) throw new Error(`There are ${sources.size} sheets (${[...sources].join(', ')}). Say which one: --rows <source>:${args.rows}`)
    const pick = rowSelector(args.rows)
    rows = mapRows.filter((r) => r.scenario_key && pick(r))
    if (!rows.length) throw new Error(`No rows match "${args.rows}" in ${rel(P.map)}.`)
  }
  const out = rows.map((r) => contextFor(r, areas, specs, mapRows))
  if (args.json) console.log(JSON.stringify(out, null, 2))
  else out.forEach(print)
  return 0
}

module.exports = { contextFor }

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
