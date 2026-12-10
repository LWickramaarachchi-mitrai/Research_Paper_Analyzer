#!/usr/bin/env node
'use strict'
/**
 * A full run in one command: import the client sheet (optional), run the chosen tests with evidence,
 * explain each failure, build the coverage workbook, and print one summary.
 *
 *   npm run qa:full -- --tc <TC ID>[,<TC ID>]   one test, or several, by TC ID
 *   npm run qa:full -- --rows 2-5,10            client sheet rows; with several sheets: --rows <source>:2-5
 *   npm run qa:full -- --area <area>            every test of one area in qa/knowledge/areas.csv
 *   npm run qa:full -- --tag smoke              a tag, written WITHOUT "@" (PowerShell eats "@")
 *   npm run qa:full -- --all                    every client sheet row that has a test
 *
 *   add --sheet <file>  to import the client sheet first (qa:scenarios import, then docs)
 *   add --dry-run       to show the plan and the number of tests, and change nothing
 *   add --headless      to hide the browser
 *   add --max-minutes N to change the time limit (runs.maxMinutes; runs.maxMinutesAll for --all, --area and --tag)
 *
 * It never writes, fixes or deletes tests, and never drafts defects. Rows without a test are listed
 * for qa-lead; failures are explained for qa-healer or /raise-defect.
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { readCsvObjects } = require('./lib/csv.cjs')
const { P, ROOT, QUIET_ENV } = require('./lib/repo.cjs')
const { config } = require('./lib/config.cjs')
const { rowRef } = require('./lib/sheet.cjs')
const run = require('./run.cjs')

const { project } = config()
const SUGGESTIONS = path.join(P.state, 'area-suggestions.csv')
/** Time limit for a big selection (--all, --area, --tag) when --max-minutes is not given. */
const BIG_RUN_MAX_MINUTES = Number(project.runs.maxMinutesAll) || 240
const SELECTORS = ['tc', 'rows', 'area', 'tag', 'all']
const FLAGS = ['all', 'headless', 'dry-run']
const OPTIONS = ['tc', 'rows', 'area', 'tag', 'sheet', 'max-minutes']

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const name = a.startsWith('--') ? a.slice(2) : ''
    if (FLAGS.includes(name)) args[name] = true
    else if (OPTIONS.includes(name)) {
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`${a} needs a value.`)
      args[name] = value
      i++
    } else {
      throw new Error(`Unknown option "${a}". See the top of qa/scripts/full.cjs.`)
    }
  }
  return args
}

/** "uat:2, uat:5" from map rows (for messages). */
const refs = (rows) => rows.map(rowRef).join(', ')
const live = (r) => r.scenario_key && r.status !== 'removed_from_sheet'

function checkSelector(args) {
  const chosen = SELECTORS.filter((k) => args[k])
  if (chosen.length !== 1) {
    const got = chosen.length ? chosen.map((k) => `--${k}`).join(', ') : 'none'
    throw new Error(`Choose exactly one of --tc, --rows, --area, --tag or --all (got: ${got}).`)
  }
}

/**
 * Turn the full-run options into qa:run options.
 * Returns { runArgs, scope, rows }: rows are the map rows in scope (for --rows and --all only).
 */
function plan(args, mapRows) {
  checkSelector(args)
  const big = Boolean(args.all || args.area || args.tag)
  const runArgs = {
    headless: args.headless,
    'dry-run': args['dry-run'],
    'max-minutes': args['max-minutes'] || (big ? String(BIG_RUN_MAX_MINUTES) : undefined),
  }
  let scope
  let rows = []
  if (args.all) {
    rows = mapRows.filter(live)
    if (!rows.length) throw new Error('The scenario map has no sheet rows. Save the client sheet in qa/scenarios/source/ and import it.')
    const ids = [...new Set(rows.filter((r) => r.tc_id && r.spec_file).map((r) => r.tc_id))]
    if (!ids.length) throw new Error('No sheet row has a test yet. Ask qa-lead to automate the rows first.')
    runArgs.tc = ids.join(',')
    scope = `the full sheet (${rows.length} rows, ${ids.length} with a test)`
  } else if (args.rows) {
    runArgs.rows = args.rows
    run.tcIdsForRows(mapRows, args.rows) // checks the selector and says which sheet to name
    const { rowSelector } = require('./lib/sheet.cjs')
    const pick = rowSelector(args.rows)
    rows = mapRows.filter((r) => live(r) && pick(r))
    scope = `sheet rows ${args.rows}`
  } else if (args.tc) {
    runArgs.tc = args.tc
    scope = `TC ${args.tc}`
  } else if (args.area) {
    runArgs.area = args.area
    scope = `area "${args.area}"`
  } else {
    runArgs.tag = args.tag
    scope = `tag ${args.tag}`
  }
  return { runArgs, scope, rows }
}

/** Map rows in scope that have no test. */
const rowsWithoutTest = (rows) => rows.filter((r) => !(r.tc_id && r.spec_file))

/** Counts per status, and the TC IDs that failed or broke. */
function tally(results) {
  const counts = { passed: 0, failed: 0, skipped: 0, other: 0 }
  const failedIds = []
  for (const r of results) {
    if (r.status === 'passed') counts.passed++
    else if (r.status === 'failed' || r.status === 'broken') {
      counts.failed++
      failedIds.push(r.tcId || r.name)
    } else if (r.status === 'skipped') counts.skipped++
    else counts.other++
  }
  return { counts, failedIds }
}

const readMapRows = () => (fs.existsSync(P.map) ? readCsvObjects(P.map).rows : [])
const heading = (text) => console.log(`\n=== ${text} ===`)
const nodeScript = (script, args) =>
  spawnSync(process.execPath, [path.join(__dirname, script), ...args], { cwd: ROOT, stdio: 'inherit', windowsHide: true }).status ?? 1

/**
 * How many tests a selection would run, from Playwright's own list (no browser, no QA access).
 * The list writes report files, so they go to a temporary folder that is removed afterwards.
 */
function countTests(runArgs, mapRows) {
  const { pw } = run.buildRun(runArgs, mapRows)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-full-list-'))
  try {
    const r = spawnSync(process.execPath, [P.playwrightCli, ...pw, '--list'], {
      cwd: ROOT, encoding: 'utf8', env: { ...QUIET_ENV, QA_HARNESS_RUN: '1', WORKERS: '1', REPORTS_DIR: tmp }, timeout: 300000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    if (r.status !== 0) {
      const line = `${r.stdout || ''}\n${r.stderr || ''}`.split('\n').find((l) => /Error/.test(l))
      return { error: line ? line.trim() : `Playwright exit code ${r.status}` }
    }
    const m = `${r.stdout || ''}`.match(/Total:\s+(\d+)\s+tests?\s+in\s+(\d+)\s+files?/)
    return m ? { tests: Number(m[1]), files: Number(m[2]) } : { error: 'no "Total:" line in the list' }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

function main(argv) {
  const args = parseArgs(argv)
  checkSelector(args)
  const dry = Boolean(args['dry-run'])
  if (args.sheet && !fs.existsSync(path.resolve(ROOT, args.sheet))) throw new Error(`No such sheet file: ${args.sheet}`)
  const total = args.sheet ? 4 : 3
  let n = 0

  // 1. Import the client sheet (optional).
  if (args.sheet) {
    heading(`Step ${++n} of ${total}: import the client sheet`)
    if (dry) {
      console.log(`Would run: npm run qa:scenarios -- import ${args.sheet}`)
      console.log('Would run: npm run qa:scenarios -- docs')
      console.log('(Dry run: the plan below uses the current scenario map.)')
    } else {
      if (nodeScript('scenarios.cjs', ['import', args.sheet]) !== 0) throw new Error('The sheet import failed; nothing was run. See the message above.')
      if (nodeScript('scenarios.cjs', ['docs']) !== 0) throw new Error('Creating the Draft docs failed; nothing was run. See the message above.')
    }
  }

  // 2. Run the tests.
  heading(`Step ${++n} of ${total}: run the tests`)
  const mapRows = readMapRows()
  const p = plan(args, mapRows)
  const noTest = rowsWithoutTest(p.rows)
  console.log(`Scope: ${p.scope}`)
  console.log(`Time limit: ${p.runArgs['max-minutes'] || run.DEFAULT_MAX_MINUTES} minutes (change with --max-minutes).`)
  let res = null
  let runError = ''
  try {
    if (dry) {
      const count = countTests(p.runArgs, mapRows)
      console.log(count.error ? `Could not count the tests: ${count.error}` : `Tests that would run: ${count.tests} in ${count.files} file(s).`)
      const ci = run.ciStatus()
      if (!ci.known) console.log("CI: could not check (the GitHub CLI gh is missing or not logged in). Don't start during the nightly CI window.")
      else console.log(ci.running.length ? `CI is running now: ${ci.running.join(', ')}. Don't start until it finishes: the QA accounts and data are shared.` : 'CI: no pack is running now.')
    }
    res = run.runTests(p.runArgs)
  } catch (error) {
    runError = error.message
    console.log(`Not run: ${runError}`)
  }
  const results = res ? res.results : []
  const { counts, failedIds } = tally(results)

  // 3. Explain the failures.
  heading(`Step ${++n} of ${total}: explain the failures`)
  if (dry) console.log('Would run: npm run qa:explain -- --run <run folder>, if any test fails.')
  else if (failedIds.length) nodeScript('explain.cjs', ['--run', res.reportsDir])
  else console.log(res ? 'No failures in this run.' : 'Nothing ran.')

  // 4. Build the coverage workbook.
  heading(`Step ${++n} of ${total}: build the coverage workbook`)
  const workbook = path.join(...project.folders.evidence.split('/'), 'traceability', `Coverage-${new Date().toISOString().slice(0, 10)}.xlsx`)
  let workbookOk = false
  if (dry) console.log(`Would write: ${workbook}`)
  else workbookOk = nodeScript('scenarios.cjs', ['workbook', '--out', workbook]) === 0

  // Summary.
  heading(dry ? 'Summary (dry run: nothing was changed)' : 'Summary')
  console.log(`Scope: ${p.scope}`)
  if (args.sheet) console.log(`Client sheet: ${args.sheet}${dry ? ' (would be imported)' : ' (imported)'}`)
  if (runError) console.log(`Tests: not run. ${runError}`)
  else if (!dry) {
    console.log(`Tests: ${results.length} run · ${counts.passed} passed · ${counts.failed} failed · ${counts.skipped} skipped${counts.other ? ` · ${counts.other} other` : ''}`)
    if (res.code !== 0 && !counts.failed) console.log(`The run ended with exit code ${res.code}. It may have hit the time limit; tests that did not run have no PDF.`)
    const pdfDir = path.join(res.reportsDir, 'pdf-reports')
    const pdfs = fs.existsSync(path.join(ROOT, pdfDir)) ? fs.readdirSync(path.join(ROOT, pdfDir)).filter((f) => f.endsWith('.pdf')).length : 0
    console.log(`Run folder: ${res.reportsDir}`)
    console.log(`  Evidence PDFs: ${pdfDir}${path.sep} (${pdfs} file(s))`)
    console.log(`  Excel summary: ${path.join(res.reportsDir, 'excel-reports')}${path.sep}`)
  }
  if (!dry) console.log(`Coverage workbook: ${workbookOk ? workbook : 'not built (see the message above)'}`)
  if (failedIds.length) {
    console.log(`Failed (explained above): ${failedIds.join(', ')}`)
    console.log('  Next: ask qa-healer to fix a test problem, or use /raise-defect for an application problem.')
  }
  if (noTest.length) {
    console.log(`Rows without a test (not run): ${refs(noTest)}`)
    console.log(`  Next: ask qa-lead: "Automate sheet rows ${refs(noTest)}".`)
  }
  if (fs.existsSync(SUGGESTIONS)) {
    const waiting = readCsvObjects(SUGGESTIONS).rows
    console.log(`Rows with no area: ${waiting.length} suggested area(s) wait for approval. Nothing was added.`)
    console.log('  Next: approve them in chat, then run: npm run qa:scenarios -- add-areas --approved <ids>. Then run again.')
  }
  if (!dry && res) console.log('Share the PDFs, the Excel summary and the workbook. Don\'t share the whole run folder: its traces record typed values.')

  if (runError) return 2
  if (dry) return 0
  if (counts.failed) return 1
  return res.code
}

module.exports = { parseArgs, plan, rowsWithoutTest, tally, main, BIG_RUN_MAX_MINUTES }

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
