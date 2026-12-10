#!/usr/bin/env node
'use strict'
/**
 * Plain-language failure summary, with login values masked.
 *
 *   npm run qa:explain                        failures in the newest run folder
 *   npm run qa:explain -- --run <folder>      failures in a given run folder
 *   npm run qa:explain -- --tc TC_X           only this test (passed or not)
 *   npm run qa:explain -- --xlsx <file.xlsx>  a per-test workbook downloaded from CI
 */
const fs = require('node:fs')
const path = require('node:path')
const { rel } = require('./lib/repo.cjs')
const { readResults, loginSecrets, maskText, failingStep, runFolders, tcIdOf, recordIdOf } = require('./lib/allure.cjs')

const MAX_ERROR = 1500

function explainResult(result, runDir) {
  const secrets = loginSecrets(result)
  const lines = []
  const dur = result.start && result.stop ? `${Math.round((result.stop - result.start) / 1000)} s` : '?'
  lines.push(`## ${tcIdOf(result.name) || '(no TC ID)'}: ${result.status.toUpperCase()} (${dur})`)
  lines.push(`Test: ${maskText(result.name, secrets)}`)
  const record = recordIdOf(result)
  if (record) lines.push(`${record.name} in this run: ${record.value}`)
  const fail = failingStep(result)
  if (fail) {
    lines.push(`Failed at: ${fail.chain.map((s) => maskText(s, secrets)).join(' > ')}`)
    const shots = (fail.step.attachments || []).filter((a) => a.type === 'image/png').map((a) => path.join(runDir, 'allure-results', a.source))
    if (shots.length) lines.push(`Screenshot(s): ${shots.map((s) => rel(s)).join(', ')}`)
  }
  const message = result.statusDetails?.message
  if (message) lines.push(`Error:\n${maskText(message, secrets).trim().slice(0, MAX_ERROR)}`)
  const pdfDir = path.join(runDir, 'pdf-reports')
  if (fs.existsSync(pdfDir)) {
    const tc = tcIdOf(result.name)
    const pdf = tc ? fs.readdirSync(pdfDir).find((f) => f.endsWith('.pdf') && f.includes(tc)) : ''
    if (pdf) lines.push(`Evidence PDF: ${rel(path.join(pdfDir, pdf))}`)
  }
  return lines.join('\n')
}

async function explainXlsx(file) {
  const ExcelJS = require('exceljs')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(file)
  const ws = wb.worksheets[0]
  const rows = []
  ws.eachRow((row) => rows.push([String(row.getCell(1).text || ''), String(row.getCell(2).text || '')]))
  const field = (name) => (rows.find((r) => r[0] === name) || [])[1] || ''
  const stepsStart = rows.findIndex((r) => r[0] === 'Test Step')
  const failed = stepsStart >= 0 ? rows.slice(stepsStart + 1).filter((r) => /failed|broken/i.test(r[1])).map((r) => r[0].trim()) : []
  return [
    `## ${tcIdOf(field('Test Case')) || '(no TC ID)'}: ${field('Status').toUpperCase()} (${field('Duration (seconds)')} s)`,
    `Test: ${field('Test Case')}`,
    failed.length ? `Failed at: ${failed.join(' > ')}` : '',
    field('Failure Message') ? `Error:\n${field('Failure Message').replace(/\u001b\[[0-9;]*m/g, '').slice(0, MAX_ERROR)}` : '',
    '(From a CI workbook: screenshots are in the matching PDF from the same CI artifact.)',
  ].filter(Boolean).join('\n')
}

async function main(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[++i]
  if (args.xlsx) {
    console.log(await explainXlsx(path.resolve(args.xlsx)))
    return 0
  }
  const runDir = args.run ? path.resolve(args.run) : runFolders()[0]
  if (!runDir || !fs.existsSync(path.join(runDir, 'allure-results'))) {
    console.log('No run folder with results found. Run tests with `npm run qa:run` first, or pass --run <folder>.')
    return 1
  }
  const results = readResults(path.join(runDir, 'allure-results'))
  const picked = args.tc
    ? results.filter((r) => tcIdOf(r.name) === args.tc.toUpperCase())
    : results.filter((r) => r.status === 'failed' || r.status === 'broken')
  console.log(`# Run ${path.basename(runDir)}: ${results.length} test(s), ${results.filter((r) => r.status === 'passed').length} passed`)
  if (!picked.length) console.log(args.tc ? `\n${args.tc} is not in this run.` : '\nNo failures in this run.')
  for (const r of picked) console.log(`\n${explainResult(r, runDir)}`)
  return 0
}

module.exports = { explainResult }

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => (process.exitCode = code), (e) => {
    console.error(e.message)
    process.exitCode = 1
  })
}
