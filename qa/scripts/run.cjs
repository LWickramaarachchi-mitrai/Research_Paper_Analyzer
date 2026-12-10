#!/usr/bin/env node
'use strict'
/**
 * Run tests the harness way: 1 worker, the QA address, a fresh evidence folder,
 * then record each result in the scenario map and the local run history.
 *
 *   npm run qa:run -- --tc <TC ID>[,<TC ID>]     by TC ID
 *   npm run qa:run -- --rows 2-5,10              by client sheet row; with several sheets: --rows <source>:2-5
 *   npm run qa:run -- --area <area id or group>   every test of one area in qa/knowledge/areas.csv
 *   npm run qa:run -- --tag smoke                 a tag, written WITHOUT "@" (PowerShell eats "@")
 *   add --headless to hide the browser, --dry-run to print the command only,
 *   --max-minutes N to change the cap for the whole run
 *
 * Evidence: <evidence folder>/<time>-<label>/ (PDF per test, Excel summary, Allure results).
 */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync, execFileSync } = require('node:child_process')
const { readCsvObjects, writeCsvObjects } = require('./lib/csv.cjs')
const { P, ROOT, rel, QUIET_ENV, writeFileFriendly, scanSpecs, configArgs } = require('./lib/repo.cjs')
const { config } = require('./lib/config.cjs')
const { rowSelector, rowRef } = require('./lib/sheet.cjs')
const areasLib = require('./lib/areas.cjs')
const docsync = require('./lib/docsync.cjs')
const { readResults, summarize } = require('./lib/allure.cjs')

const { project } = config()
/** Default cap for one qa:run, so an agent never waits forever on a stuck run. */
const DEFAULT_MAX_MINUTES = Number(project.runs.maxMinutes) || 90

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--headless' || a === '--dry-run') args[a.slice(2)] = true
    else if (a.startsWith('--')) args[a.slice(2)] = argv[++i]
  }
  return args
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Playwright --grep pattern that matches each TC ID as a whole word in a test title. */
function grepForTcIds(ids) {
  const list = ids.map((id) => escapeRe(String(id).trim())).filter(Boolean)
  if (!list.length) throw new Error('No TC IDs given.')
  return `(^|[\\s@(\\[|:])(${list.join('|')})(?=$|[\\s)\\]|:,;.]|\\s*[-–—])`
}

function grepForTag(tag) {
  const t = String(tag).replace(/^@/, '').trim()
  if (!/^[\w-]+$/.test(t)) throw new Error(`Bad tag "${tag}". Use letters, digits, _ or -, without "@".`)
  return `@${escapeRe(t)}(\\s|$)`
}

/** TC IDs for sheet rows. Rows without a test are reported, not run. */
function tcIdsForRows(mapRows, spec) {
  const sources = new Set(mapRows.filter((r) => r.source).map((r) => r.source))
  if (!/:/.test(spec) && sources.size > 1) throw new Error(`There are ${sources.size} sheets (${[...sources].join(', ')}). Say which one: --rows <source>:${spec}`)
  const pick = rowSelector(spec)
  const ids = []
  const missing = []
  for (const r of mapRows) {
    if (!r.scenario_key || !pick(r)) continue
    if (r.tc_id && r.spec_file) ids.push(r.tc_id)
    else missing.push(rowRef(r))
  }
  return { ids, missing }
}

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim()

/** The test folder for --area: an area_id or sheet group from qa/knowledge/areas.csv. */
function areaFolder(area, areas = areasLib.loadAreas(), exists = (r) => fs.existsSync(path.join(ROOT, r))) {
  const a = String(area || '').trim()
  if (!a || /\.\.|[\\/]/.test(a)) throw new Error(`Bad area "${area}". Give an area id or name, not a path.`)
  const hit = areas.find((x) => x.spec_folder && [x.area_id, x.match_group, x.docs_folder].some((v) => v && norm(v) === norm(a)))
  if (hit && exists(hit.spec_folder)) return path.join(...hit.spec_folder.split('/'))
  const known = areas.map((x) => x.area_id).filter(Boolean)
  throw new Error(`No such area: "${a}".${known.length ? ` Areas: ${known.join(', ')}.` : ' No areas yet: see qa/knowledge/areas.csv.'}`)
}

/** Build the Playwright arguments and a short label for the run folder. */
function buildRun(args, mapRows) {
  const pw = ['test', ...configArgs(), `--project=${project.playwright.project}`, '--workers=1']
  let label
  const notes = []
  const scope = {}
  if (args.tc) {
    const ids = args.tc.split(',')
    pw.push('--grep', grepForTcIds(ids))
    label = ids.length === 1 ? String(ids[0]).replace(/[^\w-]+/g, '_') : `${ids.length}-tests`
    scope.ids = ids
  } else if (args.rows) {
    const { ids, missing } = tcIdsForRows(mapRows, args.rows)
    if (missing.length) notes.push(`Sheet rows without a test (not run): ${missing.join(', ')}`)
    if (!ids.length) throw new Error('None of those rows has a test yet.')
    pw.push('--grep', grepForTcIds(ids))
    label = `rows-${args.rows.replace(/[^\w-]+/g, '_')}`
    scope.ids = ids
  } else if (args.area) {
    scope.folder = areaFolder(args.area)
    pw.push(scope.folder)
    label = `area-${args.area.replace(/[^\w-]+/g, '_')}`
  } else if (args.tag) {
    pw.push('--grep', grepForTag(args.tag))
    label = `tag-${args.tag.replace(/^@/, '')}`
    scope.tag = `@${args.tag.replace(/^@/, '')}`.toLowerCase()
  } else {
    throw new Error('Choose tests with --tc, --rows, --area or --tag (see the top of qa/scripts/run.cjs).')
  }
  return { pw, label, notes, scope }
}

/**
 * Tests in this run whose test-case doc changed after the spec was last updated.
 * Such a run would test the old steps, so the run prints a warning first.
 */
function staleTests(scope, specs = scanSpecs()) {
  const inScope = specs.filter((s) => s.tcId && (scope.ids ? scope.ids.includes(s.tcId)
    : scope.folder ? s.file.startsWith(`${scope.folder.split(path.sep).join('/')}/`)
      : scope.tag ? s.tags.map((t) => t.toLowerCase()).includes(scope.tag) : false))
  const docs = docsync.docsByTc()
  return [...new Map(inScope.map((s) => [s.tcId, s])).values()]
    .map((s) => docsync.syncState(s.tcId, docs, () => s.file))
    .filter((st) => st.state === 'changed')
}

/** Write each test's result into the scenario map rows with the same TC ID. */
function updateMap(mapRows, results, runId, at) {
  const byId = new Map(results.filter((r) => r.tcId).map((r) => [r.tcId, r]))
  let updated = 0
  for (const row of mapRows) {
    const r = byId.get(row.tc_id)
    if (!r) continue
    row.last_run_result = r.status
    row.last_run_at = at
    row.last_run_id = runId
    updated++
  }
  return updated
}

/** CI packs running now, from the GitHub CLI. known is false when gh is missing or not logged in. */
function ciStatus() {
  try {
    const out = execFileSync('gh', ['run', 'list', '--status', 'in_progress', '--limit', '5', '--json', 'name'], { cwd: ROOT, timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'], env: QUIET_ENV, windowsHide: true })
    return { known: true, running: JSON.parse(out.toString('utf8')).map((r) => r.name) }
  } catch {
    return { known: false, running: [] }
  }
}

const ciPacksRunning = () => ((project.ci.workflows || []).length ? ciStatus().running : [])

/**
 * Run the chosen tests and record the results. Used by main() and by qa:full.
 * Returns { code, runId, reportsDir, results, notes }; reportsDir is relative to the repo root.
 */
function runTests(args) {
  const map = fs.existsSync(P.map) ? readCsvObjects(P.map) : { headers: [], rows: [] }
  const { pw, label, notes, scope } = buildRun(args, map.rows)
  const stale = staleTests(scope)
  if (stale.length) notes.push(`WARNING: ${stale.length} test(s) have a test-case doc that changed after the spec was last updated, so this run tests the old steps: ${stale.map((s) => `${s.tcId} (${s.doc})`).join(', ')}. Update the spec first: ask qa-lead, or see npm run qa:scenarios -- doc-sync.`)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const runId = `${stamp}-${label}`.slice(0, 80)
  const reportsDir = path.join(...project.folders.evidence.split('/'), runId.replace(/[^\w-]+/g, '_'))
  if (!require('./lib/repo.cjs').isInside(P.runArtifacts, path.join(ROOT, reportsDir))) throw new Error('The run folder would be outside the evidence folder.')
  const env = { ...process.env, QA_HARNESS_RUN: '1', WORKERS: '1', REPORTS_DIR: reportsDir }
  if (args.headless) env.HEADLESS = 'true'
  // Stop the whole run after N minutes (teardown still writes the evidence), so an agent never waits forever.
  const maxMinutes = Number(args['max-minutes'] || process.env.PW_GLOBAL_TIMEOUT_MIN || DEFAULT_MAX_MINUTES)
  env.PW_GLOBAL_TIMEOUT_MIN = String(maxMinutes > 0 ? maxMinutes : DEFAULT_MAX_MINUTES)

  for (const n of notes) console.log(n)
  console.log(`Run folder: ${reportsDir}`)
  console.log(`Command: node ${rel(P.playwrightCli)} ${pw.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`)
  if (args['dry-run']) return { code: 0, runId, reportsDir, results: [], notes, dryRun: true }

  const busy = ciPacksRunning()
  if (busy.length) console.log(`WARNING: CI is running now (${busy.join(', ')}). The QA accounts and data are shared; results may clash.`)

  const r = spawnSync(process.execPath, [P.playwrightCli, ...pw], { cwd: ROOT, env, stdio: 'inherit' })

  const results = summarize(readResults(path.join(ROOT, reportsDir, 'allure-results')))
  const at = new Date().toISOString()
  if (map.headers.length && results.length) {
    const n = updateMap(map.rows, results, runId, at)
    if (n && writeFileFriendly(P.map, () => writeCsvObjects(P.map, map.headers, map.rows))) console.log(`Scenario map: ${n} row(s) updated.`)
  }
  if (results.length) {
    try {
      fs.mkdirSync(P.state, { recursive: true })
      fs.appendFileSync(P.history, `${JSON.stringify({ runId, at, source: 'local', results: results.map(({ tcId, status, durationSec }) => ({ tcId, status, durationSec })) })}\n`)
    } catch (error) {
      console.error(`Could not update the run history (${error.code || error.message}); results are still in ${reportsDir}.`)
    }
  }
  console.log('\nResults:')
  for (const t of results) console.log(`  ${t.status.padEnd(8)} ${t.tcId || '(no TC ID)'}  ${t.durationSec ?? '?'} s`)
  const pdfDir = path.join(ROOT, reportsDir, 'pdf-reports')
  if (fs.existsSync(pdfDir)) {
    console.log('\nEvidence PDFs:')
    for (const f of fs.readdirSync(pdfDir)) console.log(`  ${path.join(reportsDir, 'pdf-reports', f)}`)
  }
  return { code: r.status ?? 1, runId, reportsDir, results, notes }
}

function main(argv) {
  return runTests(parseArgs(argv)).code
}

module.exports = { grepForTcIds, grepForTag, tcIdsForRows, buildRun, staleTests, updateMap, parseArgs, runTests, areaFolder, ciStatus, DEFAULT_MAX_MINUTES }

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
