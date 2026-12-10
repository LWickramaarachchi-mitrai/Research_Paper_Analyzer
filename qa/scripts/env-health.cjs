#!/usr/bin/env node
'use strict'
/**
 * Is this machine ready for the QA harness? Run it before you start work, or before a long run.
 *
 *   npm run qa:env
 *
 * FAIL items must be fixed; WARN items limit some features.
 */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { P, ROOT, readJson, QUIET_ENV } = require('./lib/repo.cjs')
const { config, baseUrl, roleAliases } = require('./lib/config.cjs')

const { project } = config()

function check(label, fn) {
  try {
    const r = fn()
    return { label, level: r.level || 'OK', detail: r.detail || '' }
  } catch (error) {
    return { label, level: 'FAIL', detail: String(error.message).split('\n')[0] }
  }
}

const run = (cmd, args, timeout = 20000) =>
  spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', timeout, shell: false, env: QUIET_ENV, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })

/** Any HTTP answer from the QA address counts as reachable; so does a certificate this laptop doesn't trust. */
const REACH_SCRIPT = `
const url = process.argv[1]
fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
  .then((r) => { console.log('answered with HTTP ' + r.status) })
  .catch((e) => {
    const why = String((e.cause && (e.cause.code || e.cause.message)) || e.message)
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME/i.test(why)) { console.log('answered (its certificate is not trusted on this laptop)'); return }
    console.log('no answer: ' + why)
    process.exitCode = 1
  })
`

// --- The guard hook command, run the way Copilot runs it --------------------------------------

const HOOK_CHECK_TOOL = 'qa-env-hook-check'
const POWERSHELL_ARGS = ['-NoProfile', '-NonInteractive', '-Command']
const POWERSHELL_FALLBACK = '$input | node .github/hooks/guard.cjs 2>$null; exit 0' // also in qa/README.md
const OFF_SWITCH = 'switch the guard off (qa/README.md) and tell the QA lead'

function guardLogFile() {
  const { normalizeConfig } = require(path.join(ROOT, '.github', 'hooks', 'guard.cjs'))
  return normalizeConfig({ guard: (readJson(P.qaConfig, {}) || {}).guard || {} }).guard.logFile
}

function fileSize(file) {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

/** Guard log lines written after `before` bytes (from the start if the log was rotated). */
function newLogEntries(file, before) {
  try {
    const size = fs.statSync(file).size
    const start = size >= before ? before : 0
    const fd = fs.openSync(file, 'r')
    try {
      const buf = Buffer.alloc(size - start)
      fs.readSync(fd, buf, 0, buf.length, start)
      return buf.toString('utf8').split('\n').filter(Boolean).map((line) => {
        try {
          return JSON.parse(line)
        } catch {
          return {}
        }
      })
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return []
  }
}

/**
 * Runs one hook command with a harmless request on stdin, then reads the guard log to see what
 * the guard received. Never hangs: the shell is stopped after `timeout` ms.
 */
function runHookCommand(exe, args, cwd, logFile, timeout = 20000) {
  const before = fileSize(logFile)
  const started = Date.now()
  const r = spawnSync(exe, args, {
    cwd,
    input: JSON.stringify({ toolName: HOOK_CHECK_TOOL, toolArgs: { path: 'README.md' } }),
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  })
  const entries = newLogEntries(logFile, before)
  return {
    missing: r.error?.code === 'ENOENT',
    timedOut: r.error?.code === 'ETIMEDOUT',
    error: r.error ? r.error.message : '',
    status: r.status,
    stdout: (r.stdout || '').trim(),
    seconds: (Date.now() - started) / 1000,
    received: entries.some((e) => e.tool === HOOK_CHECK_TOOL),
    emptyInput: entries.some((e) => e.event === 'empty-input'),
    timeoutSeconds: timeout / 1000,
  }
}

/** OK / WARN / FAIL for one hook command run. Pure function. */
function hookVerdict(h) {
  const time = h.seconds < 1 ? `${Math.round(h.seconds * 1000)} ms` : `${h.seconds.toFixed(1)} s`
  if (h.timedOut) return { level: 'FAIL', detail: `no answer after ${h.timeoutSeconds} s: Copilot would wait 10 s on every agent action; ${OFF_SWITCH}` }
  if (h.error) return { level: 'FAIL', detail: `could not run (${h.error}): Copilot would block every agent action; ${OFF_SWITCH}` }
  if (h.status !== 0) return { level: 'FAIL', detail: `exit ${h.status}: Copilot would block every agent action; ${OFF_SWITCH}` }
  if (!h.received) {
    const why = h.emptyInput ? 'the shell did not pass the request on' : 'the guard wrote no log entry (is node on the PATH for this shell?)'
    return { level: 'WARN', detail: `exit 0 in ${time}, but ${why}, so the guard blocks nothing` }
  }
  if (h.stdout) return { level: 'WARN', detail: `exit 0 in ${time}, but the command printed text, so Copilot could miss a block decision` }
  if (h.seconds > 3) return { level: 'WARN', detail: `works, but slow: every agent action waits about ${time} for the guard` }
  return { detail: `exit 0 in ${time}; the guard received the request` }
}

/** One check per shell Copilot may use here: bash on Mac/Linux; Windows PowerShell and pwsh on Windows. */
function hookCommandChecks() {
  const hooks = readJson(path.join(ROOT, '.github', 'hooks', 'guard.json'), {}) || {}
  const hook = (hooks.hooks?.preToolUse || [])[0] || {}
  const cwd = path.resolve(ROOT, hook.cwd || '.')
  const off = hooks.disableAllHooks === true
  if (process.platform !== 'win32') {
    return [
      check('Guard hook command (bash)', () => {
        if (off) return { detail: 'skipped: the guard is switched off' }
        const command = hook.bash || hook.command
        if (!command) return { level: 'FAIL', detail: 'guard.json has no "bash" command' }
        return hookVerdict(runHookCommand('bash', ['-c', command], cwd, guardLogFile()))
      }),
    ]
  }
  return [
    ['powershell.exe', 'Windows PowerShell'],
    ['pwsh', 'PowerShell 7'],
  ].map(([exe, label]) =>
    check(`Guard hook command (${label})`, () => {
      if (off) return { detail: 'skipped: the guard is switched off' }
      const command = hook.powershell || hook.command
      if (!command) return { level: 'FAIL', detail: 'guard.json has no "powershell" command' }
      const logFile = guardLogFile()
      const h = runHookCommand(exe, [...POWERSHELL_ARGS, command], cwd, logFile)
      if (h.missing) return { detail: 'not installed (skipped)' }
      const verdict = hookVerdict(h)
      if (!h.received && h.status === 0 && command !== POWERSHELL_FALLBACK) {
        const f = runHookCommand(exe, [...POWERSHELL_ARGS, POWERSHELL_FALLBACK], cwd, logFile)
        if (f.status === 0 && f.received) {
          verdict.detail += `. The fallback line in qa/README.md works here: a person should put it in the "powershell" field of .github/hooks/guard.json`
        }
      }
      return verdict
    }),
  )
}

function main() {
  const checks = [
    check('Node.js 18 or newer', () => {
      const major = Number(process.versions.node.split('.')[0])
      return major >= 18 ? { detail: process.version } : { level: 'FAIL', detail: `${process.version}; install Node 20 LTS` }
    }),
    check('Playwright installed', () => {
      const v = JSON.parse(fs.readFileSync(path.join(path.dirname(P.playwrightCli), 'package.json'), 'utf8')).version
      return { detail: v }
    }),
    check('Browser', () => {
      if (project.playwright.channel) return { detail: `uses the installed ${project.playwright.channel} (playwright.channel)` }
      const { chromium } = require(path.dirname(P.playwrightCli))
      const exe = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || chromium.executablePath()
      return fs.existsSync(exe) ? { detail: exe } : { level: 'FAIL', detail: 'run: npx playwright install chromium. If downloads are blocked, ask qa-setup to use the installed Chrome or Edge.' }
    }),
    check('QA address reachable', () => {
      const url = baseUrl()
      if (!url) return { level: 'FAIL', detail: 'no QA address yet: ask the qa-setup agent to set up this project' }
      const r = run(process.execPath, ['-e', REACH_SCRIPT, url], 30000)
      return r.status === 0 ? { detail: `${url}: ${(r.stdout || '').trim()}` } : { level: 'FAIL', detail: `${url}: ${(r.stdout || r.stderr || 'no answer').trim().split('\n')[0]} (are you on the right network or VPN?)` }
    }),
    check('Project settings (qa/config/project.json)', () =>
      project._missing ? { level: 'FAIL', detail: 'missing: ask the qa-setup agent to set up this project' } : { detail: `${project.kind} project "${project.app.name}", ${roleAliases().length} role(s)` }),
    check('Harness settings (qa/config/qa.json)', () => {
      const cfg = readJson(P.qaConfig, null)
      if (!cfg) return { level: 'FAIL', detail: `${fs.existsSync(P.qaConfig) ? 'not valid JSON' : 'missing'}. The qa-setup agent creates it after a person confirms the QA address.` }
      if (!Array.isArray(cfg.allowedHosts) || !cfg.allowedHosts.length) return { level: 'FAIL', detail: 'no QA host in "allowedHosts". A person adds it.' }
      return { detail: `QA hosts: ${cfg.allowedHosts.join(', ')}; guard mode: ${cfg.guard?.mode}` }
    }),
    check('Test logins', () => {
      const c = project.login.credentials || {}
      if (project.login.style === 'storage-state') {
        const missing = roleAliases().filter((r) => !fs.existsSync(path.join(P.secrets, `${r}.storage.json`)))
        return missing.length ? { level: 'FAIL', detail: `no saved login for: ${missing.join(', ')}. Ask qa-setup to record them (a person logs in once).` } : { detail: 'saved logins for every role' }
      }
      const file = c.type === 'env' ? c.envFile || c.path : c.path
      if (!file) return { level: 'FAIL', detail: 'no credentials source in qa/config/project.json (login.credentials)' }
      return fs.existsSync(path.join(ROOT, file)) ? { detail: `${file} (${c.type})` } : { level: 'FAIL', detail: `${file} is missing. Ask qa-setup: it asks you for the logins and writes the file.` }
    }),
    check('Guard hook files', () => {
      const hookFile = path.join(ROOT, '.github', 'hooks', 'guard.json')
      const ok = fs.existsSync(hookFile) && fs.existsSync(path.join(ROOT, '.github', 'hooks', 'guard.cjs'))
      if (!ok) return { level: 'FAIL', detail: '.github/hooks/guard.json or guard.cjs missing' }
      const hooks = readJson(hookFile, {})
      if (hooks.disableAllHooks === true) return { level: 'WARN', detail: 'the guard is switched OFF ("disableAllHooks": true in .github/hooks/guard.json)' }
      const r = run(process.execPath, [path.join(ROOT, '.github', 'hooks', 'guard.cjs'), '--self-test'])
      return r.status === 0 ? { detail: (r.stdout || '').trim().split('\n').pop() } : { level: 'FAIL', detail: 'guard self-test failed' }
    }),
    check('Guard script answers a normal read (exit 0, quiet)', () => {
      const r = spawnSync(process.execPath, [path.join(ROOT, '.github', 'hooks', 'guard.cjs')], {
        cwd: ROOT,
        input: JSON.stringify({ toolName: 'read', toolArgs: { path: 'README.md' } }),
        encoding: 'utf8',
        timeout: 10000,
        windowsHide: true,
      })
      if (r.error) return { level: 'FAIL', detail: `could not start: ${r.error.message}` }
      return r.status === 0 && !(r.stdout || '').trim() ? { detail: 'exit 0, no decision for a normal read' } : { level: 'FAIL', detail: `exit ${r.status}, output "${(r.stdout || '').trim().slice(0, 60)}"` }
    }),
    ...hookCommandChecks(),
    check('MCP server config (.mcp.json)', () => {
      const mcp = readJson(path.join(ROOT, '.mcp.json'), null)
      const srv = mcp?.mcpServers?.['playwright-test']
      if (!srv) return { level: 'FAIL', detail: '.mcp.json has no "playwright-test" server. Ask qa-setup to write it.' }
      return srv.env?.QA_MCP === '1' ? { detail: `${srv.command} ${(srv.args || []).join(' ')}` } : { level: 'WARN', detail: 'QA_MCP=1 is not set; the agents\' login seeds will be skipped' }
    }),
    check('Login seeds (one per role)', () => {
      const missing = roleAliases().filter((r) => !fs.existsSync(path.join(P.seeds, `${r}.seed.ts`)))
      if (!roleAliases().length) return { level: 'FAIL', detail: 'no roles in qa/config/project.json yet' }
      return missing.length ? { level: 'FAIL', detail: `no seed for: ${missing.join(', ')} (in ${path.relative(ROOT, P.seeds)})` } : { detail: `${roleAliases().length} seed(s)` }
    }),
    check('Scenario map', () => (fs.existsSync(P.map) ? { detail: path.relative(ROOT, P.map) } : { level: 'WARN', detail: 'no map yet: save the client sheet in qa/scenarios/source/ and ask qa-lead to import it' })),
    check('Harness folders', () => {
      const need = [P.testCaseDocs, P.defects, P.sources]
      const missing = need.filter((p) => !fs.existsSync(p)).map((p) => path.relative(ROOT, p).split(path.sep).join('/'))
      return missing.length ? { level: 'WARN', detail: `missing ${missing.join(', ')}; the next import creates them` } : { detail: need.map((p) => path.relative(ROOT, p).split(path.sep).join('/')).join(', ') }
    }),
    check('GitHub CLI (for the nightly digest)', () => {
      if (!(project.ci.workflows || []).length) return { detail: 'not needed: no CI workflows in the settings' }
      const r = run('gh', ['auth', 'status'])
      if (r.error) return { level: 'WARN', detail: 'gh not installed; qa:digest will not work' }
      return r.status === 0 ? { detail: 'logged in' } : { level: 'WARN', detail: 'run: gh auth login' }
    }),
    check('Git working tree', () => {
      const r = run('git', ['status', '--porcelain'])
      if (r.error || r.status !== 0) return { level: 'WARN', detail: 'not a git checkout; qa:check compares nothing' }
      const n = (r.stdout || '').split('\n').filter(Boolean).length
      return n ? { level: 'WARN', detail: `${n} uncommitted change(s)` } : { detail: 'clean' }
    }),
  ]
  for (const c of checks) console.log(`${c.level.padEnd(4)}  ${c.label}${c.detail ? `: ${c.detail}` : ''}`)
  const failed = checks.filter((c) => c.level === 'FAIL').length
  console.log(`\n${failed ? `${failed} problem(s) to fix.` : 'Ready.'}`)
  return failed ? 1 : 0
}

module.exports = { runHookCommand, hookVerdict }

if (require.main === module) process.exitCode = main()
