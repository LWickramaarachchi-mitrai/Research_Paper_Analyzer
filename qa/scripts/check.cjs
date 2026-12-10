#!/usr/bin/env node
'use strict'
/**
 * The definition-of-done gate for any spec change (no QA access needed):
 *   1. TypeScript type-check of the whole project
 *   2. spec-check (house rules + assertion guard) on the given or changed specs
 *   3. Playwright can list the tests (config loads, titles parse)
 *   4. Leak scan: no known login value in a tracked file (prints file:line only)
 *
 *   npm run qa:check                     check specs changed since git HEAD
 *   npm run qa:check -- <spec files...>  check these specs
 *
 * Every step has a time limit, so the gate never hangs an agent.
 */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { P, ROOT, QUIET_ENV, configArgs } = require('./lib/repo.cjs')
const { findLeaks } = require('./lib/leaks.cjs')

function run(label, args, timeoutMs) {
  const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', env: QUIET_ENV, timeout: timeoutMs, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim()
  if (r.error && r.error.code === 'ETIMEDOUT') return { label, ok: false, out: `timed out after ${Math.round(timeoutMs / 1000)} s` }
  return { label, ok: r.status === 0, out }
}

function main(argv) {
  // A missing tool or config is a clear message, not a crash (day 0 of a new project).
  const missing = (label, why) => ({ label, ok: false, out: why })
  const results = [
    !fs.existsSync(P.tscCli) ? missing('Type-check', 'TypeScript is not installed. Run: npm ci')
      : !fs.existsSync(path.join(ROOT, 'tsconfig.json')) ? missing('Type-check', 'tsconfig.json is missing. Ask the qa-setup agent to set up this project.')
        : run('Type-check', [P.tscCli, '--noEmit', '--skipLibCheck', '--pretty', 'false'], 600000),
    run('Spec check', [path.join(__dirname, 'spec-check.cjs'), ...argv], 120000),
    !fs.existsSync(P.playwrightCli) ? missing('Test list', 'Playwright is not installed. Run: npm ci')
      : run('Test list', [P.playwrightCli, 'test', ...configArgs(), '--list'], 300000),
    (() => {
      const leaks = findLeaks()
      return { label: 'Leak scan', ok: !leaks.length, out: leaks.length ? `A login value is written in these places. Remove it, and log in with the login adapter instead:\n${leaks.map((l) => (l.line ? `${l.file}:${l.line}` : l.file)).join('\n')}` : '' }
    })(),
  ]
  // A project with no tests yet is not a failure of the gate.
  const list = results[2]
  if (!list.ok && /No tests found/.test(list.out)) Object.assign(list, { ok: true, out: 'Total: 0 tests (no tests yet)' })
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`)
    if (r.label === 'Test list' && r.ok) console.log(`      ${r.out.split('\n').pop()}`)
    else if (r.out && (!r.ok || r.label === 'Spec check')) console.log(r.out.split('\n').slice(0, 40).map((l) => `      ${l}`).join('\n'))
  }
  return results.every((r) => r.ok) ? 0 : 1
}

if (require.main === module) process.exitCode = main(process.argv.slice(2))
