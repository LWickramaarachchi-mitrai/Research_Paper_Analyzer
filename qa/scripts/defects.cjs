#!/usr/bin/env node
'use strict'
/**
 * Defects in one format: docs/defects/DEF-YYYYMMDD-NNN.md plus an index in application-defects.md.
 *
 *   npm run qa:defects -- next-id [--date YYYYMMDD]
 *   npm run qa:defects -- dup-check --tc TC_X [--step "<failing step>"] [--error "<message>"]
 *   npm run qa:defects -- new --tc TC_X [--run <run folder>] [--title "..."] [--severity High] [--force]
 *        drafts a defect from the run evidence (checks for duplicates first; --force skips that)
 *   npm run qa:defects -- index            rebuild the index table in application-defects.md
 */
const fs = require('node:fs')
const path = require('node:path')
const { readCsvObjects, writeCsvObjects } = require('./lib/csv.cjs')
const { P, rel, readFrontMatter, readJson, writeFileFriendly } = require('./lib/repo.cjs')
const { readResults, loginSecrets, maskText, failingStep, runFolders, tcIdOf, recordIdOf } = require('./lib/allure.cjs')
const { config } = require('./lib/config.cjs')
const { rowRef } = require('./lib/sheet.cjs')

const INDEX_FILE = path.join(P.defects, 'application-defects.md')
const START = '<!-- defect-index:start -->'
const END = '<!-- defect-index:end -->'
const CLOSED = new Set(['closed', 'rejected', 'verified'])

const today = () => new Date().toISOString().slice(0, 10).replace(/-/g, '')

function defectFiles() {
  if (!fs.existsSync(P.defects)) return []
  return fs.readdirSync(P.defects).filter((f) => /^DEF-\d{8}-\d{3}\.md$/.test(f)).map((f) => path.join(P.defects, f))
}

function nextId(date = today(), existing = defectFiles().map((f) => path.basename(f, '.md'))) {
  const nums = existing.filter((id) => id.startsWith(`DEF-${date}-`)).map((id) => Number(id.slice(-3)))
  return `DEF-${date}-${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(3, '0')}`
}

/** Words of an error message without numbers, IDs, quoted values and timings. */
function signature(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/\u001b\[[0-9;]*m/g, '')
      .replace(/(["'`]).*?\1/g, ' ')
      .replace(/\d+/g, ' ')
      .split(/[^a-z]+/)
      .filter((w) => w.length > 2),
  )
}

function similarity(a, b) {
  const A = signature(a)
  const B = signature(b)
  if (!A.size || !B.size) return 0
  let inter = 0
  for (const w of A) if (B.has(w)) inter++
  return inter / (A.size + B.size - inter)
}

/** Open defects that look like the same problem: same TC and a similar failing step + error. */
function findDuplicates({ tc, step = '', error = '' }, defects = loadDefects()) {
  return defects
    .filter((d) => !CLOSED.has(String(d.fm.status || '').toLowerCase()))
    .map((d) => {
      const sameTc = tc && d.fm.tc_id === tc
      const score = similarity(`${step} ${error}`, d.body)
      return { id: d.fm.id || path.basename(d.file, '.md'), file: rel(d.file), sameTc, score: Math.round(score * 100) / 100 }
    })
    .filter((d) => (d.sameTc && d.score >= 0.3) || d.score >= 0.6)
    .sort((a, b) => Number(b.sameTc) - Number(a.sameTc) || b.score - a.score)
}

function loadDefects() {
  return defectFiles().map((file) => {
    const text = fs.readFileSync(file, 'utf8')
    return { file, fm: readFrontMatter(text), body: text.replace(/^---[\s\S]*?---/, '') }
  })
}

function renderIndex(defects) {
  if (!defects.length) return `${START}\n_No confirmed defects recorded yet._\n${END}`
  const rows = defects
    .map((d) => d.fm)
    .sort((a, b) => String(b.id).localeCompare(String(a.id)))
    .map((f) => `| [${f.id}](${f.id}.md) | ${f.title || ''} | ${f.status || ''} | ${f.severity || ''} | ${f.module || ''} | ${f.tc_id || ''} | ${f.detected_on || ''} |`)
  return `${START}\n| ID | Title | Status | Severity | Module | TC ID | Detected |\n|---|---|---|---|---|---|---|\n${rows.join('\n')}\n${END}`
}

/** Starter text for docs/defects/application-defects.md in a project that doesn't have it yet. */
const INDEX_STARTER = `# Application Defects

Confirmed runtime defects discovered during Playwright automation are tracked here. Documentation remains the expected behavior unless it is formally updated.

## How defects are recorded

- **One file per defect** in this folder: \`DEF-YYYYMMDD-NNN.md\`, in the format of \`qa/templates/defect.md\`.
- **Create one** with \`/raise-defect TC_X\` in Copilot, or \`npm run qa:defects -- new --tc TC_X\`. A QA engineer completes it and confirms it.
- **The table below is the index.** Refresh it with \`npm run qa:defects -- index\` after any change.

## Confirmed Defects

_No confirmed defects recorded yet._
`

/** Create docs/defects/ and its index file when a project doesn't have them yet. Never overwrites. */
function ensureDefectsHome(dir = P.defects, indexFile = INDEX_FILE) {
  const created = []
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
    created.push(rel(dir))
  }
  if (!fs.existsSync(indexFile)) {
    fs.writeFileSync(indexFile, INDEX_STARTER)
    created.push(rel(indexFile))
  }
  return created
}

function writeIndex() {
  ensureDefectsHome()
  let text = fs.readFileSync(INDEX_FILE, 'utf8')
  const block = renderIndex(loadDefects())
  if (text.includes(START) && text.includes(END)) {
    text = text.replace(new RegExp(`${START}[\\s\\S]*?${END}`), block)
  } else if (text.includes('_No confirmed defects recorded yet._')) {
    text = text.replace('_No confirmed defects recorded yet._', block)
  } else {
    text = `${text.trimEnd()}\n\n## Confirmed Defects\n\n${block}\n`
  }
  fs.writeFileSync(INDEX_FILE, text)
}

function fillTemplate(template, values) {
  let out = template
  for (const [k, v] of Object.entries(values)) {
    out = out.replace(new RegExp(`^${k}:.*$`, 'm'), `${k}: ${/[:#"]/.test(String(v)) || String(v) === '' ? JSON.stringify(String(v)) : v}`)
  }
  return out
}

/**
 * The area a defect belongs to: the map row's area, else its sheet group, else the spec's first folder
 * under the test folder. Empty when unknown (a person fills it in).
 */
function moduleOf(tc, row = {}, specPath = '') {
  if (row.area) return row.area
  if (row.group) return String(row.group).trim()
  const testDir = config().project.playwright.testDir.replace(/\/$/, '')
  const m = String(specPath || row.spec_file || '').replace(/\\/g, '/').match(new RegExp(`(?:^|\\s)${testDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/([^/]+)/`))
  return m ? m[1] : ''
}

/** "<spec file> › <test title>": from the scenario map, or from the Allure result's fullName. */
function failingTestOf(result, row = {}) {
  const first = String(result.fullName || '').split(' › ')[0].replace(/\\/g, '/')
  const testDir = config().project.playwright.testDir.replace(/\/$/, '')
  const file = row.spec_file || (/\.(spec|test)\.[cm]?[jt]s$/.test(first) ? (first.startsWith(`${testDir}/`) ? first : `${testDir}/${first}`) : '')
  return [file, result.name].filter(Boolean).join(' › ')
}

function cmdNew(args) {
  if (!args.tc) throw new Error('Usage: qa:defects -- new --tc TC_X [--run <folder>]')
  const tc = args.tc.toUpperCase()
  const runDir = args.run ? path.resolve(args.run) : runFolders().find((d) => readResults(path.join(d, 'allure-results')).some((r) => tcIdOf(r.name) === tc))
  if (!runDir) throw new Error(`No run folder with results for ${tc}. Run it with npm run qa:run -- --tc ${tc} first.`)
  const result = readResults(path.join(runDir, 'allure-results')).find((r) => tcIdOf(r.name) === tc)
  if (!result) throw new Error(`${tc} is not in ${rel(runDir)}.`)
  const secrets = loginSecrets(result)
  const fail = failingStep(result)
  const stepText = fail ? fail.chain.map((s) => maskText(s, secrets)).join(' > ') : ''
  const error = maskText(result.statusDetails?.message || '', secrets).trim().slice(0, 1500)

  const dups = findDuplicates({ tc, step: stepText, error })
  if (dups.length && !args.force) {
    console.log('Possible duplicates (add to the existing defect instead, or re-run with --force):')
    for (const d of dups) console.log(`  ${d.id}  same test: ${d.sameTc ? 'yes' : 'no'}  similarity: ${d.score}  ${d.file}`)
    return 3
  }

  const info = readJson(path.join(runDir, 'run-info.json'), {})
  const map = fs.existsSync(P.map) ? readCsvObjects(P.map) : { headers: [], rows: [] }
  const row = map.rows.find((r) => r.tc_id === tc) || {}
  const id = nextId(args.date || today())
  const pdfDir = path.join(runDir, 'pdf-reports')
  const pdf = fs.existsSync(pdfDir) ? fs.readdirSync(pdfDir).find((f) => f.endsWith('.pdf') && f.includes(tc)) || '' : ''
  const template = fs.readFileSync(path.join(P.templates, 'defect.md'), 'utf8')
  let text = fillTemplate(template, {
    id,
    title: args.title || `TBD: ${tc} fails at "${(fail?.chain.slice(-1)[0] || 'unknown step').slice(0, 80)}"`,
    status: 'Open',
    severity: args.severity || 'Medium',
    priority: args.priority || 'P2',
    module: moduleOf(tc, row, failingTestOf(result, row)),
    area: row.area || '',
    tc_id: tc,
    sheet_row: row.scenario_key ? rowRef(row) : '',
    failing_test: failingTestOf(result, row),
    environment: info.env || 'qa',
    url: info.baseURL || '',
    app_version: info.appFooter || '',
    role: '',
    browser: info.browser || '',
    detected_on: new Date().toISOString().slice(0, 10),
    detected_by: args.by || 'QA harness (draft)',
    record_id: (() => {
      const r = recordIdOf(result)
      return r ? `${r.name}: ${r.value}` : ''
    })(),
    run_id: path.basename(runDir),
    evidence_pdf: pdf ? rel(path.join(pdfDir, pdf)) : '',
    run_folder: `${rel(runDir)}/`,
  })
  text = text
    .replace('# DEF-YYYYMMDD-NNN: <short summary>', `# ${id}: ${args.title || `${tc} — summary to be written`}`)
    .replace(/- Failing step: .*/, `- Failing step: "${stepText}"`)
    .replace(/- Error \(with login values masked\): .*/, `- Error (with login values masked):\n\n\`\`\`\n${error}\n\`\`\``)
    .replace(/- Evidence PDF: .*/, `- Evidence PDF: \`${pdf ? rel(path.join(pdfDir, pdf)) : 'not found'}\``)
  ensureDefectsHome()
  const file = path.join(P.defects, `${id}.md`)
  fs.writeFileSync(file, text)

  if (map.headers.length && row.tc_id) {
    row.defects = [row.defects, id].filter(Boolean).join(' ')
    writeFileFriendly(P.map, () => writeCsvObjects(P.map, map.headers, map.rows))
  }
  writeIndex()
  console.log(`Draft defect: ${rel(file)}. Fill in Expected, Actual, Steps and Impact, set severity, then have a QA engineer confirm it.`)
  return 0
}

function main(argv) {
  const [cmd, ...rest] = argv
  const args = {}
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--force') args.force = true
    else if (rest[i].startsWith('--')) args[rest[i].slice(2)] = rest[++i]
  }
  switch (cmd) {
    case 'next-id':
      console.log(nextId(args.date || today()))
      return 0
    case 'dup-check': {
      const d = findDuplicates({ tc: (args.tc || '').toUpperCase(), step: args.step, error: args.error })
      if (!d.length) console.log('No likely duplicates.')
      for (const x of d) console.log(`${x.id}  same test: ${x.sameTc ? 'yes' : 'no'}  similarity: ${x.score}  ${x.file}`)
      return 0
    }
    case 'new':
      return cmdNew(args)
    case 'index':
      writeIndex()
      console.log(`Index updated: ${rel(INDEX_FILE)}`)
      return 0
    default:
      console.log('Usage: npm run qa:defects -- <next-id | dup-check --tc X | new --tc X [--run dir] | index>')
      return cmd ? 1 : 0
  }
}

module.exports = { nextId, similarity, findDuplicates, renderIndex, fillTemplate, signature, moduleOf, failingTestOf, ensureDefectsHome, INDEX_STARTER }

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
