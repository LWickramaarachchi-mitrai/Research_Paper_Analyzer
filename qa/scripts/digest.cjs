#!/usr/bin/env node
'use strict'
/**
 * Nightly digest from the CI workflows listed in qa/config/project.json ci.workflows (needs the GitHub CLI `gh`, logged in).
 *
 *   npm run qa:digest                 latest run of each pack: pass/fail, new failures, fixed, flaky, duration
 *   npm run qa:digest -- --week       last 7 days: pass rate per area, open defects, sheet coverage
 *
 * It reads the Excel summary each CI run uploads (ci.summaryFile, default ExecutionSummary.xlsx)
 * and keeps its own history in qa/state/history.jsonl, because CI artifacts expire. Output also goes to <evidence>/digests/.
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { readCsvObjects } = require('./lib/csv.cjs')
const { P, ROOT, rel, readFrontMatter, QUIET_ENV } = require('./lib/repo.cjs')
const { tcIdOf } = require('./lib/allure.cjs')
const { config } = require('./lib/config.cjs')

const { project } = config()
const PACKS = project.ci.workflows || []
const JOB_LIMIT_MIN = Number(project.ci.jobLimitMinutes) || 60
const SUMMARY_FILE = project.ci.summaryFile || 'ExecutionSummary.xlsx'

function gh(args) {
  return execFileSync('gh', args, { cwd: ROOT, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'], env: QUIET_ENV, windowsHide: true }).toString('utf8')
}

function readHistory() {
  if (!fs.existsSync(P.history)) return []
  return fs.readFileSync(P.history, 'utf8').split('\n').filter(Boolean).map((l) => {
    try {
      return JSON.parse(l)
    } catch {
      return null
    }
  }).filter(Boolean)
}

/** Per TC: statuses in time order across all history entries. */
function statusSeries(history) {
  const series = new Map()
  for (const h of [...history].sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
    for (const r of h.results || []) {
      if (!r.tcId || r.status === 'skipped') continue
      if (!series.has(r.tcId)) series.set(r.tcId, [])
      series.get(r.tcId).push(r.status === 'passed' ? 'pass' : 'fail')
    }
  }
  return series
}

/** Tests whose last `window` results flip between pass and fail at least `minFlips` times. */
function findFlaky(history, { window = 5, minFlips = 2 } = {}) {
  const out = []
  for (const [tcId, s] of statusSeries(history)) {
    const recent = s.slice(-window)
    let flips = 0
    for (let i = 1; i < recent.length; i++) if (recent[i] !== recent[i - 1]) flips++
    if (flips >= minFlips) out.push({ tcId, recent: recent.join(' ') })
  }
  return out
}

/** Compare the newest two results of each TC: new failures, still failing, fixed. */
function changes(history) {
  const out = { newFailures: [], stillFailing: [], fixed: [] }
  for (const [tcId, s] of statusSeries(history)) {
    const last = s[s.length - 1]
    const prev = s[s.length - 2]
    if (last === 'fail' && prev !== 'fail') out.newFailures.push(tcId)
    else if (last === 'fail') out.stillFailing.push(tcId)
    else if (last === 'pass' && prev === 'fail') out.fixed.push(tcId)
  }
  return out
}

function durationFlag(minutes, limit = JOB_LIMIT_MIN) {
  if (minutes == null) return ''
  if (minutes >= limit) return 'HIT THE LIMIT (likely no PDF/Excel)'
  if (minutes >= limit * 0.9) return 'near the limit'
  return ''
}

async function readSummaryXlsx(file) {
  const ExcelJS = require('exceljs')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(file)
  const ws = wb.worksheets[0]
  const results = []
  ws.eachRow((row, n) => {
    if (n === 1) return
    const name = String(row.getCell(1).text || '')
    const status = String(row.getCell(2).text || '').toLowerCase()
    const tcId = tcIdOf(name)
    if (tcId) results.push({ tcId, status })
  })
  return results
}

async function collect() {
  if (!PACKS.length) throw new Error('No CI workflows are listed in qa/config/project.json (ci.workflows). Run qa-setup again to add them, or skip the digest.')
  const seen = new Set(readHistory().map((h) => h.runId))
  const packs = []
  for (const wf of PACKS) {
    let runs
    try {
      runs = JSON.parse(gh(['run', 'list', '--workflow', wf, '--limit', '1', '--json', 'databaseId,conclusion,createdAt,updatedAt,status,url,displayTitle']))
    } catch (error) {
      packs.push({ wf, error: String(error.message).split('\n')[0] })
      continue
    }
    const run = runs[0]
    if (!run) continue
    const minutes = run.createdAt && run.updatedAt ? Math.round((Date.parse(run.updatedAt) - Date.parse(run.createdAt)) / 60000) : null
    const pack = { wf, runId: `ci-${run.databaseId}`, conclusion: run.conclusion || run.status, minutes, url: run.url, results: [] }
    const dir = path.join(P.state, 'ci', String(run.databaseId))
    try {
      if (!fs.existsSync(dir)) gh(['run', 'download', String(run.databaseId), '--dir', dir])
      const summaries = []
      const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name === SUMMARY_FILE && summaries.push(path.join(d, e.name))))
      walk(dir)
      for (const s of summaries) pack.results.push(...(await readSummaryXlsx(s)))
      if (!summaries.length) pack.noEvidence = true
    } catch {
      pack.noEvidence = true
    }
    if (!seen.has(pack.runId) && pack.results.length) {
      fs.mkdirSync(P.state, { recursive: true })
      fs.appendFileSync(P.history, `${JSON.stringify({ runId: pack.runId, at: run.createdAt, source: 'ci', workflow: wf, minutes, results: pack.results })}\n`)
    }
    packs.push(pack)
  }
  return packs
}

function renderDaily(packs, history) {
  const lines = [`# Nightly digest ${new Date().toISOString().slice(0, 10)}`, '', '| Pack | Result | Passed | Failed | Minutes | Note |', '|---|---|---|---|---|---|']
  for (const p of packs) {
    if (p.error) {
      lines.push(`| ${p.wf} | error | | | | ${p.error} |`)
      continue
    }
    const passed = p.results.filter((r) => r.status === 'passed').length
    const failed = p.results.filter((r) => r.status === 'failed' || r.status === 'broken').length
    const note = [durationFlag(p.minutes), p.noEvidence ? 'no PDF/Excel artifact' : ''].filter(Boolean).join('; ')
    lines.push(`| ${p.wf} | ${p.conclusion} | ${passed} | ${failed} | ${p.minutes ?? ''} | ${note} |`)
  }
  const c = changes(history)
  const flaky = findFlaky(history)
  lines.push('', `**New failures:** ${c.newFailures.join(', ') || 'none'}`, `**Still failing:** ${c.stillFailing.join(', ') || 'none'}`, `**Fixed:** ${c.fixed.join(', ') || 'none'}`)
  lines.push(`**Flaky (pass/fail flips in the last 5 results):** ${flaky.map((f) => `${f.tcId} (${f.recent})`).join(', ') || 'none'}`)
  lines.push('', 'Next: `npm run qa:explain -- --xlsx <per-test workbook>` for a failure, then fix (healer) or `npm run qa:defects -- new --tc <TC>`.')
  return lines.join('\n')
}

/** Group for the weekly pass rate: the row's area, else its sheet group, else "Not in the sheet". */
function groupFor(_tcId, row) {
  if (row && row.area) return row.area
  if (row && row.group) return row.group
  return 'Not in the sheet'
}

function renderWeek(history) {
  const since = Date.now() - 7 * 86400000
  const recent = history.filter((h) => Date.parse(h.at) >= since)
  const map = fs.existsSync(P.map) ? readCsvObjects(P.map).rows : []
  const rowOf = new Map(map.map((r) => [r.tc_id, r]))
  const byGroup = new Map()
  for (const h of recent) {
    for (const r of h.results || []) {
      if (!r.tcId || r.status === 'skipped') continue
      const g = groupFor(r.tcId, rowOf.get(r.tcId))
      const x = byGroup.get(g) || { runs: 0, passed: 0 }
      x.runs++
      if (r.status === 'passed') x.passed++
      byGroup.set(g, x)
    }
  }
  const defects = fs.existsSync(P.defects)
    ? fs.readdirSync(P.defects).filter((f) => /^DEF-.*\.md$/.test(f)).map((f) => readFrontMatter(fs.readFileSync(path.join(P.defects, f), 'utf8')))
    : []
  const open = defects.filter((d) => !/closed|rejected|verified/i.test(d.status || ''))
  const bySev = open.reduce((a, d) => ((a[d.severity || 'Unset'] = (a[d.severity || 'Unset'] || 0) + 1), a), {})
  const sheetRows = map.filter((r) => r.sheet_scenario)
  const lines = [`# Weekly QA summary (to ${new Date().toISOString().slice(0, 10)})`, '', '| Area | Test runs | Pass rate |', '|---|---|---|']
  for (const [g, x] of byGroup) lines.push(`| ${g} | ${x.runs} | ${Math.round((100 * x.passed) / x.runs)}% |`)
  lines.push('', `**Open defects:** ${open.length} (${Object.entries(bySev).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'})`)
  lines.push(`**Client sheet coverage:** ${sheetRows.filter((r) => r.tc_id && r.spec_file).length} of ${sheetRows.length} rows have a test; ${sheetRows.filter((r) => r.last_run_result === 'passed').length} passed at their last run.`)
  return lines.join('\n')
}

function save(text, name) {
  const dir = path.join(P.runArtifacts, 'digests')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, name)
  fs.writeFileSync(file, `${text}\n`)
  return rel(file)
}

async function main(argv) {
  if (argv.includes('--week')) {
    const text = renderWeek(readHistory())
    console.log(text)
    console.log(`\nSaved: ${save(text, `week-${new Date().toISOString().slice(0, 10)}.md`)}`)
    return 0
  }
  try {
    gh(['--version'])
  } catch {
    console.log('The GitHub CLI (gh) is not installed or not on PATH. Install it and run `gh auth login`.')
    return 1
  }
  const packs = await collect()
  const text = renderDaily(packs, readHistory())
  console.log(text)
  console.log(`\nSaved: ${save(text, `digest-${new Date().toISOString().slice(0, 10)}.md`)}`)
  return 0
}

module.exports = { findFlaky, changes, durationFlag, renderWeek, statusSeries, groupFor }

if (require.main === module) {
  main(process.argv.slice(2)).then((c) => (process.exitCode = c), (e) => {
    console.error(e.message)
    process.exitCode = 1
  })
}
