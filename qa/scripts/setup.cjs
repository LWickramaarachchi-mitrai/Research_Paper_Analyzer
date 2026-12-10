#!/usr/bin/env node
'use strict'
/**
 * qa-setup's exact work. The qa-setup agent does the understanding and the talking; this script reads,
 * checks and writes. Nothing here asks for a password, and nothing prints one.
 *
 *   npm run qa:setup -- scan                       read the project; facts go to qa/state/setup/facts.json
 *   npm run qa:setup -- draft [--force]            start qa/state/setup/proposal.json from the facts
 *   npm run qa:setup -- check-proposal --stage bootstrap|full
 *                                                  check the proposal; print the approval tables and its hash
 *   npm run qa:setup -- apply --stage bootstrap|full --approved <hash> [--no-install]
 *                                                  after a person's yes: write exactly that proposal
 *   npm run qa:setup -- login-page [--url <url>]   the login form's fields (no values), as suggested locators
 *   npm run qa:setup -- login-test [--role <r>]    log in once per role through the seeds
 *   npm run qa:setup -- crawl --role <r> [--max-pages 40]
 *                                                  read-only walk of the app as one role; never fills or submits
 *   npm run qa:setup -- record-login --role <r>    MFA/SSO apps: a person logs in once; the session is saved
 *   npm run qa:setup -- verify                     check the finished setup
 *   npm run qa:setup -- status                     what is done and what comes next (also: npm run qa:ready)
 *
 * Before the bootstrap, a new repo may have no package.json, so npm can't run these. Use
 * `node qa/scripts/setup.cjs <command>` until then; the messages below say which form works now.
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')
const configLib = require('./lib/config.cjs')
const scaffold = require('./lib/scaffold.cjs')
const { scanProject } = require('./lib/scan.cjs')
const { toCsv } = require('./lib/csv.cjs')

const ROOT = configLib.ROOT
const STATE = path.join(ROOT, 'qa', 'state', 'setup')
const FILES = {
  facts: path.join(STATE, 'facts.json'),
  proposal: path.join(STATE, 'proposal.json'),
  progress: path.join(STATE, 'progress.json'),
}
const TEMPLATES = path.join(ROOT, 'qa', 'templates')
const QUIET_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', NO_COLOR: '1' }
const posix = (p) => p.split(path.sep).join('/')
const at = (rel) => path.join(ROOT, ...String(rel).split('/'))
const exists = (rel) => fs.existsSync(at(rel))
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''))
  } catch {
    return fallback
  }
}
const writeJson = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
}

/** The npm scripts the harness adds. The team's own scripts stay as they are. */
const QA_SCRIPTS = {
  'qa:setup': 'node qa/scripts/setup.cjs',
  'qa:ready': 'node qa/scripts/setup.cjs status',
  'qa:context': 'node qa/scripts/context.cjs',
  'qa:check': 'node qa/scripts/check.cjs',
  'qa:spec-check': 'node qa/scripts/spec-check.cjs',
  'qa:run': 'node qa/scripts/run.cjs',
  'qa:full': 'node qa/scripts/full.cjs',
  'qa:explain': 'node qa/scripts/explain.cjs',
  'qa:scenarios': 'node qa/scripts/scenarios.cjs',
  'qa:defects': 'node qa/scripts/defects.cjs',
  'qa:digest': 'node qa/scripts/digest.cjs',
  'qa:env': 'node qa/scripts/env-health.cjs',
}
/** The packages the harness needs, with the versions it was tested with. */
const HARNESS_PACKAGES = {
  '@playwright/test': '^1.63.0',
  typescript: '^5.5.2',
  exceljs: '^4.4.0',
  pdfkit: '^0.20.2',
  'allure-playwright': '^3.12.2',
  'allure-js-commons': '^3.12.2',
  '@types/node': '^20.14.9',
  '@types/pdfkit': '^0.17.6',
}

/** The setup command in the form that works now: npm once package.json has the qa:* scripts, node before. */
function cmd(sub) {
  const scripts = (readJson(at('package.json'), {}) || {}).scripts || {}
  return scripts['qa:setup'] ? `npm run qa:setup -- ${sub}` : `node qa/scripts/setup.cjs ${sub}`
}

// ---- progress --------------------------------------------------------------------------------------

function progress() {
  return readJson(FILES.progress, { steps: {} })
}
function mark(step, extra = {}) {
  const p = progress()
  p.steps[step] = { at: new Date().toISOString(), ...extra }
  writeJson(FILES.progress, p)
}

// ---- scan and draft --------------------------------------------------------------------------------

function cmdScan() {
  const facts = scanProject(ROOT)
  writeJson(FILES.facts, facts)
  mark('scan')
  const p = facts.proposal
  console.log(`Scanned ${facts.root}`)
  console.log(`  Kind: ${p.kind === 'existing' ? `existing project (${facts.specs.playwright} Playwright spec files, ${facts.tests} tests)` : 'new project (no Playwright tests yet)'}`)
  if (facts.otherFrameworks.length) console.log(`  Other test tools: ${facts.otherFrameworks.join(', ')}. Their tests stay as they are; Playwright goes in ${p.testDir}/.`)
  console.log(`  Playwright: ${facts.playwrightInstalled || 'not installed'}${facts.playwrightConfig ? `; config ${facts.playwrightConfig.file}` : '; no config'}`)
  console.log(`  Test folder: ${p.testDir} | TC IDs: ${facts.tcIdShapes[0] ? `${facts.tcIdShapes[0].example} (pattern ${p.tcIdRegex})` : 'none found'} | title format: ${p.titleFormat}`)
  console.log(`  Tags: ${facts.tags.map((t) => `${t.tag} (${t.count})`).join(', ') || 'none'}`)
  console.log(`  Login helper: ${facts.loginHelpers[0] ? `${facts.loginHelpers[0].file} ${facts.loginHelpers[0].name}(${facts.loginHelpers[0].params}), used ${facts.loginHelpers[0].uses} times` : 'none found'}`)
  console.log(`  Login files: ${facts.loginFiles.map((f) => `${f.file} (${f.roles.length} roles: ${f.roles.join(', ')})`).join('; ') || 'none found'}`)
  console.log(`  QA URL candidates: ${facts.urlCandidates.map((u) => `${u.url} (from ${u.from})`).join('; ') || 'none found'}`)
  console.log(`  Page objects: ${facts.pageObjectDirs.map((d) => d.dir).join(', ') || 'none'} | CI workflows: ${facts.ciWorkflows.join(', ') || 'none'} | team test scripts: ${facts.teamTestScripts.join(', ') || 'none'}`)
  console.log(`Facts saved: ${posix(path.relative(ROOT, FILES.facts))}. Next: ${cmd('draft')}`)
  return 0
}

const prettyName = (s) => String(s || '').replace(/^@[^/]+\//, '').replace(/[-_.]+/g, ' ').replace(/\b(e2e|tests?|automation|qa|playwright|ui)\b/gi, ' ').replace(/\s+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase())

function draftFrom(facts) {
  const p = facts.proposal
  const cfg = facts.playwrightConfig
  const testDir = p.testDir
  const support = `${testDir}/qa-support`
  const helper = facts.loginHelpers.find((h) => h.uses) || null
  const loginFile = facts.loginFiles[0] || null
  const roles = (loginFile ? loginFile.roles : facts.rolesInTests.map((r) => r.role)).map((alias) => ({ alias, label: alias.replace(/_/g, ' ') }))
  const url = (facts.urlCandidates[0] || {}).url || ''
  let host = ''
  try {
    host = url ? new URL(url).hostname : ''
  } catch {
    host = ''
  }
  const name = prettyName(facts.package && facts.package.name) || 'The app'
  const installed = facts.package ? { ...facts.package } : null
  const missing = Object.keys(HARNESS_PACKAGES).filter((k) => !installed || !JSON.stringify(readJson(at('package.json'), {})).includes(`"${k}"`))
  return {
    version: 1,
    kind: p.kind,
    app: { name, startPath: '/', evidenceTitle: `${name} - test evidence`, version: { locator: '', regex: '' } },
    qa: { baseUrl: url, allowedHosts: host ? [host] : [] },
    playwright: {
      teamConfig: cfg ? cfg.file : '',
      wrapperConfig: cfg ? 'playwright.qa.config.ts' : '',
      project: 'qa-chromium',
      testDir,
      specGlob: facts.specGlob,
      seedsDir: `${testDir}/qa-seeds`,
      channel: cfg && cfg.channel ? cfg.channel : '',
      keepTeamProjects: cfg ? cfg.setupProjects : [],
    },
    folders: {
      pageObjects: (facts.pageObjectDirs[0] || {}).dir || `${testDir}/pages`,
      testData: facts.dataDirs[0] || `${testDir}/data`,
      support,
      testCaseDocs: 'docs/test-cases',
      defects: 'docs/defects',
      evidence: 'run-artifacts',
    },
    login: {
      style: p.loginStyle,
      adapter: `${support}/login.ts`,
      teamHelper: helper ? { file: helper.file, export: helper.name, call: `await ${helper.name}(page, role)`, imports: [], params: helper.params } : { file: '', export: '', call: '', imports: [] },
      credentials: loginFile ? { type: loginFile.type, path: loginFile.type === 'env' ? '' : loginFile.file, envFile: loginFile.type === 'env' ? loginFile.file : '', export: '' } : { type: 'harness-file', path: 'qa/secrets/logins.local.json', envFile: '', export: '' },
      roles,
      form: { loginPath: '/', user: '', password: '', submit: '' },
    },
    tcId: { regex: p.tcIdRegex, titleFormat: p.titleFormat, digits: (facts.tcIdShapes[0] || {}).digits || 3, maxTitle: 120 },
    tags: { always: p.kind === 'existing' ? [] : ['@regression'], security: '@security' },
    records: [],
    runs: { maxMinutes: 90, maxMinutesAll: 240 },
    ci: { workflows: facts.ciWorkflows, jobLimitMinutes: null, summaryFile: 'ExecutionSummary.xlsx' },
    teamTestScripts: facts.teamTestScripts,
    teamFiles: [cfg && cfg.file, helper && helper.file, loginFile && loginFile.file].filter(Boolean),
    npm: { install: missing },
    areas: [],
    layouts: [],
  }
}

function cmdDraft(args) {
  const facts = readJson(FILES.facts, null)
  if (!facts) throw new Error(`No facts yet. Run: ${cmd('scan')}`)
  if (fs.existsSync(FILES.proposal) && !args.force) throw new Error(`${posix(path.relative(ROOT, FILES.proposal))} exists. Edit it, or start again with --force.`)
  writeJson(FILES.proposal, draftFrom(facts))
  mark('draft')
  console.log(`Draft proposal: ${posix(path.relative(ROOT, FILES.proposal))}`)
  console.log(`Next: read the code, fill the gaps (QA URL, roles, login), then: ${cmd('check-proposal --stage bootstrap')}`)
  return 0
}

// ---- the proposal ----------------------------------------------------------------------------------

const canonical = (v) => (Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v)
const hashOf = (proposal) => crypto.createHash('sha256').update(JSON.stringify(canonical(proposal))).digest('hex').slice(0, 10)

/** project.json content from a proposal. */
function projectFrom(proposal) {
  const pick = (({ kind, app, playwright, folders, login, tcId, tags, records, runs, ci, teamTestScripts, teamFiles }) => ({ kind, app, playwright, folders, login, tcId, tags, records, runs, ci, teamTestScripts, teamFiles }))(proposal)
  return configLib.merge(configLib.DEFAULT_PROJECT, { harness: { version: configLib.HARNESS_VERSION }, ...pick })
}

/**
 * The login code goes into the generated login adapter as written, so it must match a strict pattern:
 * a locator is one page.getBy…() or page.locator() call with a quoted text or a /pattern/ (and an optional
 * { name: … } or { exact: … }), optionally .first(), .last() or .nth(n). Nothing else can run.
 */
// A /pattern/ may not hold [ ] (a "/" inside a class could end it early and let code through).
const LITERAL = String.raw`(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|\/(?:[^/\\\n\[\]]|\\.)+\/[a-z]*)`
const OPTIONS = String.raw`\{\s*(?:(?:name|exact|level|checked|pressed|selected|expanded|includeHidden)\s*:\s*(?:${LITERAL}|true|false|\d+)\s*,?\s*)+\}`
const LOCATOR_RE = new RegExp(String.raw`^page\.(?:getByLabel|getByRole|getByPlaceholder|getByText|getByTestId|getByTitle|locator)\(\s*${LITERAL}\s*(?:,\s*${OPTIONS}\s*)?\)(?:\.(?:first|last)\(\)|\.nth\(\d+\))?$`)
/** The team-helper call: await <helper>(<args>), where each arg is page, role, a quoted text, or new <PageObject>(page). */
const CALL_RE = /^await\s+[A-Za-z_$][\w$]*\(\s*(?:(?:new\s+[A-Za-z_$][\w$]*\(\s*page\s*\)|page|role|'[\w .-]*')\s*(?:,\s*(?!\))|(?=\))))+\)\s*;?$/

/** Problems with a proposal, as plain messages. */
function validateProposal(proposal, stage) {
  const errors = []
  const project = projectFrom(proposal)
  errors.push(...configLib.validateProject(project))
  const safeRel = (p) => typeof p === 'string' && p && !/\.\.|^[\\/]|^[A-Za-z]:/.test(p)
  for (const [k, v] of Object.entries({ ...project.folders, testDir: project.playwright.testDir, seedsDir: project.playwright.seedsDir, adapter: project.login.adapter })) if (!safeRel(v)) errors.push(`${k} must be a folder or file inside the project (got "${v}")`)
  if (!/^[a-z0-9][a-z0-9-]*$/.test(project.playwright.project)) errors.push('playwright.project must be lower case letters, digits and -')
  let host = ''
  try {
    host = new URL(proposal.qa.baseUrl).hostname
  } catch {
    errors.push(`qa.baseUrl "${proposal.qa && proposal.qa.baseUrl}" is not a full URL (for example https://qa.example.com)`)
  }
  if (host && !(proposal.qa.allowedHosts || []).includes(host)) errors.push(`qa.allowedHosts must include ${host}`)
  if (!project.login.roles.length) errors.push('login.roles is empty: add at least one role alias')
  if (project.login.style === 'team-helper') {
    if (!project.login.teamHelper.file || !exists(project.login.teamHelper.file)) errors.push(`login.teamHelper.file "${project.login.teamHelper.file}" is not a file in the project`)
    if (!/^[A-Za-z_$][\w$]*$/.test(project.login.teamHelper.export)) errors.push('login.teamHelper.export must be the helper function name')
    if (!/\brole\b/.test(project.login.teamHelper.call) || !/\bpage\b/.test(project.login.teamHelper.call)) errors.push('login.teamHelper.call must use page and role, for example: await signInAs(page, role)')
    else if (!CALL_RE.test(project.login.teamHelper.call.trim())) errors.push('login.teamHelper.call must be one call like: await signInAs(page, role), or await userLogin(new PageLogin(page), new PageDashboard(page), role)')
    for (const i of project.login.teamHelper.imports || []) {
      if (!i || !i.file || !exists(i.file)) errors.push(`login.teamHelper.imports: "${i && i.file}" is not a file in the project`)
      if (![].concat((i && i.names) || []).every((n) => /^[A-Za-z_$][\w$]*$/.test(n))) errors.push('login.teamHelper.imports names must be plain names')
    }
  }
  if (project.login.style === 'form') {
    const form = (proposal.login && proposal.login.form) || {}
    for (const k of ['user', 'password', 'submit']) {
      if (form[k] && !LOCATOR_RE.test(String(form[k]).trim())) errors.push(`login.form.${k} must be one locator like page.getByLabel('Username') (no other code)`)
    }
    if (form.loginPath && !/^\/[\w./?=&%-]*$/.test(form.loginPath)) errors.push('login.form.loginPath must be a path like /login')
  }
  if (project.playwright.teamConfig && !exists(project.playwright.teamConfig)) errors.push(`playwright.teamConfig "${project.playwright.teamConfig}" is not a file in the project`)
  if (project.playwright.channel && !['chrome', 'msedge', 'chrome-beta', 'msedge-beta'].includes(project.playwright.channel)) errors.push('playwright.channel must be blank, chrome or msedge')
  if (stage === 'full') {
    const areasLib = require('./lib/areas.cjs')
    const sheet = require('./lib/sheet.cjs')
    const others = []
    for (const a of proposal.areas || []) {
      const e = areasLib.validateArea({ status: 'Approved', ...a }, others, project)
      if (e.length) errors.push(`area ${a.area_id}: ${e.join('; ')}`)
      others.push(a)
    }
    const layouts = []
    for (const l of proposal.layouts || []) {
      const e = sheet.validateLayout(l, layouts)
      if (e.length) errors.push(`layout ${l.id}: ${e.join('; ')}`)
      layouts.push(l)
    }
  }
  return errors
}

const read = (file) => fs.readFileSync(file, 'utf8')
const tmpl = (rel) => read(path.join(TEMPLATES, 'project', ...rel.split('/')))
const q = (v) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

/** The default form locators when the login page gave none. */
const DEFAULT_FORM = {
  user: "page.getByLabel(/user ?(name|id)|e-?mail|login/i).first()",
  password: "page.getByLabel(/password/i).first()",
  submit: "page.getByRole('button', { name: /log ?in|sign ?in|continue|submit/i }).first()",
}

/** Every file a stage writes: [{ path, content, owner, teamUpdate?, why? }]. */
function buildItems(proposal, stage) {
  const project = projectFrom(proposal)
  const pw = project.playwright
  const support = project.folders.support
  const adapter = project.login.adapter
  const items = []
  const harness = (p, content) => items.push({ path: p, content, owner: 'harness' })
  const configFile = pw.teamConfig ? pw.wrapperConfig || 'playwright.qa.config.ts' : 'playwright.config.ts'
  const vars = {
    project: pw.project,
    testDir: pw.testDir.replace(/\/$/, ''),
    specGlob: pw.specGlob,
    seedsDir: pw.seedsDir.replace(/\/$/, ''),
    seedsFolderName: pw.seedsDir.split('/').filter(Boolean).pop(),
    support,
    evidence: project.folders.evidence,
    channel: pw.channel || '',
    teamConfig: pw.teamConfig,
    teamConfigImport: pw.teamConfig ? scaffold.importPath(configFile, pw.teamConfig) : '',
    keepTeamProjects: (pw.keepTeamProjects || []).map((x) => JSON.stringify(String(x))).join(', ') ? `[${pw.keepTeamProjects.map((x) => JSON.stringify(String(x))).join(', ')}]` : '[]',
    roleList: project.login.roles.map((r) => q(r.alias)).join(', '),
    credentialsPath: project.login.credentials.type === 'env' ? project.login.credentials.envFile : project.login.credentials.path,
    startPath: project.app.startPath || '/',
  }

  if (stage === 'bootstrap') {
    harness('qa/config/project.json', `${JSON.stringify(project, null, 2)}\n`)
    items.push({
      path: 'qa/config/qa.json',
      owner: 'person',
      content: `${JSON.stringify({ baseUrl: proposal.qa.baseUrl, allowedHosts: proposal.qa.allowedHosts, workers: 1, guard: { mode: 'log', protectedPaths: [], logFile: 'qa/state/guard-log.jsonl' } }, null, 2)}\n`,
    })
    // Support files: evidence, step screenshots, settings, global setup and teardown.
    const supportDir = path.join(TEMPLATES, 'project', 'support')
    const walkT = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkT(path.join(dir, e.name)) : [path.join(dir, e.name)]))
    for (const f of walkT(supportDir)) {
      const rel = posix(path.relative(supportDir, f))
      if (/^login\./.test(rel)) continue
      harness(`${support}/${rel.replace(/\.tmpl$/, '')}`, scaffold.render(read(f), vars))
    }
    // The login adapter, in the chosen style.
    const style = project.login.style
    const loginVars = { ...vars }
    if (style === 'team-helper') {
      loginVars.helperExport = project.login.teamHelper.export
      loginVars.helperImport = scaffold.importPath(adapter, project.login.teamHelper.file)
      loginVars.helperCall = project.login.teamHelper.call
      // Other things the call needs, for example page objects: [{ names: ['PageLogin'], file: 'pages/PageLogin.ts' }].
      loginVars.helperExtraImports = (project.login.teamHelper.imports || []).map((i) => `import { ${[].concat(i.names).join(', ')} } from '${scaffold.importPath(adapter, i.file)}'\n`).join('')
    }
    if (style === 'form') {
      const f = project.login.form || {}
      loginVars.loginPath = f.loginPath || '/'
      loginVars.userLocator = f.user || DEFAULT_FORM.user
      loginVars.passwordLocator = f.password || DEFAULT_FORM.password
      loginVars.submitLocator = f.submit || DEFAULT_FORM.submit
    }
    harness(adapter, scaffold.render(tmpl(`support/login.${style}.ts.tmpl`), loginVars))
    // One login seed per role, for the agents.
    for (const r of project.login.roles) {
      const seed = `${vars.seedsDir}/${r.alias}.seed.ts`
      harness(seed, scaffold.render(tmpl('seed.ts.tmpl'), { ...vars, role: r.alias, seedFile: seed, loginImport: scaffold.importPath(seed, adapter) }))
    }
    // The Playwright config: a wrapper beside the team's own, or a new one.
    harness(configFile, scaffold.render(tmpl(pw.teamConfig ? 'playwright.qa.config.ts.tmpl' : 'playwright.config.ts.tmpl'), vars))
    // The agents' browser server.
    const mcpPath = '.mcp.json'
    const mcp = readJson(at(mcpPath), {}) || {}
    const server = {
      type: 'stdio',
      command: 'node',
      args: ['node_modules/@playwright/test/cli.js', 'run-test-mcp-server', '--config', configFile],
      env: { QA_MCP: '1' },
    }
    const mcpContent = `${JSON.stringify({ ...mcp, mcpServers: { ...(mcp.mcpServers || {}), 'playwright-test': server } }, null, 2)}\n`
    items.push({ path: mcpPath, content: mcpContent, owner: 'harness', teamUpdate: exists(mcpPath) && !!Object.keys(mcp.mcpServers || {}).some((k) => k !== 'playwright-test'), why: 'adds the playwright-test server; the other servers stay' })
    // package.json: the qa:* scripts, and the packages the harness needs.
    const pkgText = exists('package.json') ? read(at('package.json')) : tmpl('package.json.tmpl')
    const devDeps = Object.fromEntries((proposal.npm && proposal.npm.install ? proposal.npm.install : []).filter((k) => HARNESS_PACKAGES[k]).map((k) => [k, HARNESS_PACKAGES[k]]))
    items.push({ path: 'package.json', content: scaffold.packageJsonWith(pkgText, QA_SCRIPTS, devDeps), owner: 'team', teamUpdate: true, why: 'adds the qa:* scripts (and any missing harness packages); the team\'s scripts stay' })
    if (!exists('tsconfig.json')) harness('tsconfig.json', scaffold.render(tmpl('tsconfig.json.tmpl'), vars))
    // .playwright-mcp/ holds the agents' browser snapshots and screenshots.
    const ignore = ['node_modules/', 'qa/state/', 'qa/secrets/', `${project.folders.evidence}/`, '.playwright-mcp/']
    items.push({ path: '.gitignore', content: scaffold.gitignoreWith(exists('.gitignore') ? read(at('.gitignore')) : '', ignore), owner: 'team', teamUpdate: true, why: `keeps ${ignore.join(', ')} out of git` })
  }

  if (stage === 'full') {
    const areasLib = require('./lib/areas.cjs')
    const sheet = require('./lib/sheet.cjs')
    // Settings learned after the bootstrap (record numbers, the app version, naming) reach the scripts.
    harness('qa/config/project.json', `${JSON.stringify(project, null, 2)}\n`)
    if ((proposal.areas || []).length) {
      const current = fs.existsSync(at('qa/knowledge/areas.csv')) ? require('./lib/csv.cjs').readCsvObjects(at('qa/knowledge/areas.csv')).rows : []
      const merged = [...current.filter((a) => !proposal.areas.some((b) => b.area_id === a.area_id)), ...proposal.areas.map((a) => ({ ...Object.fromEntries(areasLib.AREA_COLUMNS.map((c) => [c, ''])), ...a, status: 'Approved' }))]
      harness('qa/knowledge/areas.csv', toCsv([areasLib.AREA_COLUMNS, ...merged.map((a) => areasLib.AREA_COLUMNS.map((c) => a[c] ?? ''))]))
    }
    if ((proposal.layouts || []).length) {
      const current = sheet.loadSheetMap(at('qa/scenarios/sheet-map.json')).layouts
      const today = new Date().toISOString().slice(0, 10)
      const merged = [...current.filter((l) => !proposal.layouts.some((m) => m.id === l.id)), ...proposal.layouts.map((l) => ({ ...l, approved: l.approved || { by: '', on: today } }))]
      harness('qa/scenarios/sheet-map.json', `${JSON.stringify({ layouts: merged }, null, 2)}\n`)
    }
    // Knowledge shells for the agents to fill (never overwritten).
    const kdir = path.join(TEMPLATES, 'knowledge')
    for (const f of fs.readdirSync(kdir)) items.push({ path: `qa/knowledge/${f}`, content: read(path.join(kdir, f)), owner: 'team' })
    // The project facts block in the shared agent rules, and the file globs of the instruction files.
    const ci = '.github/copilot-instructions.md'
    if (exists(ci)) {
      items.push({ path: ci, content: scaffold.withBlock(read(at(ci)), '<!-- qa:facts:start -->', '<!-- qa:facts:end -->', factsBlock(project, proposal)), owner: 'team', teamUpdate: true, why: 'refreshes the "Project facts" block only' })
    }
    const globs = {
      specsGlob: `${vars.testDir}/${project.playwright.specGlob}`,
      docsGlob: `${project.folders.testCaseDocs}/**/*.md`,
      defectsGlob: `${project.folders.defects}/**/*.md`,
      pagesGlob: `${project.folders.pageObjects}/**/*.ts`,
    }
    const idir = at('.github/instructions')
    if (fs.existsSync(idir)) {
      for (const f of fs.readdirSync(idir).filter((x) => x.endsWith('.instructions.md'))) {
        const text = read(path.join(idir, f))
        const done = scaffold.render(text, globs)
        if (done !== text) items.push({ path: `.github/instructions/${f}`, content: done, owner: 'team', teamUpdate: true, why: 'fills in which files the rules apply to' })
      }
    }
  }
  return items
}

/** The short "Project facts" block for .github/copilot-instructions.md. */
function factsBlock(project, proposal) {
  const roles = project.login.roles.map((r) => `\`${r.alias}\``).join(', ')
  const areas = (proposal.areas || []).map((a) => `\`${a.area_id}\` (${a.spec_folder}, ${a.tc_prefix})`).join(', ')
  return [
    '## Project facts (written by qa-setup; run `npm run qa:context -- --tc <ID>` for one test)',
    '',
    `- **App:** ${project.app.name}. **Project kind:** ${project.kind === 'existing' ? 'existing (keep the team\'s tests and habits)' : 'new'}.`,
    `- **QA address:** in \`qa/config/qa.json\` (only a person changes it).`,
    `- **Tests:** \`${project.playwright.testDir}/\` (${project.playwright.specGlob}); Playwright project \`${project.playwright.project}\`; config \`${project.playwright.wrapperConfig || 'playwright.config.ts'}\`.`,
    `- **TC IDs:** pattern \`${project.tcId.regex}\`; new titles: \`${project.tcId.titleFormat}\`.${project.tags.always.length ? ` Always tag: ${project.tags.always.join(' ')}.` : ''}`,
    `- **Log in:** \`loginAs(page, '<role>')\` from \`${project.login.adapter}\`. Roles: ${roles}. Seeds: \`${project.playwright.seedsDir}/<role>.seed.ts\`.`,
    `- **Evidence:** import \`test\` from \`${project.folders.support}/testWithStepScreenshots\`.`,
    `- **Page objects:** \`${project.folders.pageObjects}/\`. **Test data:** \`${project.folders.testData}/\`.`,
    project.records.length ? `- **Record numbers:** ${project.records.map((r) => `${r.name} (\`${r.regex}\`)`).join(', ')}.` : '',
    areas ? `- **Areas:** ${areas}. All of them: \`qa/knowledge/areas.csv\`.` : '',
    project.teamTestScripts.length ? `- **The team's own test scripts** (${project.teamTestScripts.join(', ')}) are for people. Agents run tests only with \`npm run qa:run\`.` : '',
  ].filter(Boolean).join('\n')
}

function printTables(proposal, stage, planned) {
  const project = projectFrom(proposal)
  const line = (cells) => console.log(`| ${cells.join(' | ')} |`)
  const table = (title, head, rows) => {
    console.log(`\n### ${title}\n`)
    line(head)
    line(head.map(() => '---'))
    rows.forEach(line)
  }
  if (stage === 'bootstrap') {
    table('Project shape', ['Item', 'Value'], [
      ['Kind', project.kind === 'existing' ? 'Existing project: the harness fits around your tests and never edits them' : 'New project: the harness creates the Playwright setup'],
      ['Test folder', `${project.playwright.testDir}/ (${project.playwright.specGlob})`],
      ['Playwright config', project.playwright.teamConfig ? `${project.playwright.wrapperConfig} wraps your ${project.playwright.teamConfig} (yours is not changed)` : 'playwright.config.ts (new)'],
      ['Browser', project.playwright.channel ? `installed ${project.playwright.channel}` : 'Playwright Chromium'],
      ['Harness code', `${project.folders.support}/ (login adapter, evidence, step screenshots)`],
    ])
    table('QA address (a person confirms this)', ['Item', 'Value'], [
      ['URL', proposal.qa.baseUrl],
      ['Allowed hosts', (proposal.qa.allowedHosts || []).join(', ')],
    ])
    table('Login', ['Item', 'Value'], [
      ['Style', { 'team-helper': `your helper ${project.login.teamHelper.export}() in ${project.login.teamHelper.file}`, form: 'fill the login form', 'storage-state': 'a saved session per role (a person logs in once; for MFA or SSO)' }[project.login.style]],
      ['Logins from', project.login.credentials.type === 'harness-file' ? `${project.login.credentials.path} (git ignores it)` : project.login.credentials.envFile || project.login.credentials.path],
      ['Roles', project.login.roles.map((r) => r.alias).join(', ')],
      ...(project.login.style === 'team-helper' ? [['Login code (goes into the adapter as written)', `\`${project.login.teamHelper.call}\``]] : []),
      ...(project.login.style === 'form'
        ? [['Login page', ((proposal.login || {}).form || {}).loginPath || '/'], ...['user', 'password', 'submit'].map((k) => [`${k} field (code)`, `\`${((proposal.login || {}).form || {})[k] || DEFAULT_FORM[k]}\``])]
        : []),
    ])
  } else {
    table('Naming', ['Item', 'Value'], [
      ['TC ID pattern', project.tcId.regex],
      ['New test titles', project.tcId.titleFormat],
      ['Tags on every test', project.tags.always.join(' ') || '(none)'],
      ['Record numbers', project.records.map((r) => `${r.name}: ${r.regex}`).join('; ') || '(none)'],
    ])
    if ((proposal.areas || []).length) {
      table('Areas', ['Area', 'Matches', 'Spec folder', 'ID series', 'Tags', 'Roles'], proposal.areas.map((a) => [a.area_id, [a.source, a.match_group, a.match_title].filter(Boolean).join(' / ') || '(any)', a.spec_folder, `${a.tc_prefix}${'#'.repeat(project.tcId.digits)}`, a.tags || '', a.roles || '']))
    }
    if ((proposal.layouts || []).length) {
      table('Sheet layouts', ['Layout', 'Source', 'Header row', 'Columns', 'Rows'], proposal.layouts.map((l) => [l.id, l.source, l.headerRow || '(found by header)', Object.entries(l.columns || {}).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(', '), l.rowModel || 'one-row']))
    }
  }
  table('Files', ['File', 'What happens', 'Why'], planned.map((p) => [p.path, { create: 'create', same: 'no change', update: 'update', 'keep-team': 'leave as it is', 'team-update': 'change (your file)' }[p.action], p.why]))
  if (stage === 'bootstrap' && proposal.npm && proposal.npm.install && proposal.npm.install.length) console.log(`\nnpm will install: ${proposal.npm.install.join(', ')}`)
}

function loadProposal() {
  const proposal = readJson(FILES.proposal, null)
  if (!proposal) throw new Error(`No proposal yet. Run: ${cmd('scan')}, then ${cmd('draft')}`)
  return proposal
}

function cmdCheck(args) {
  const stage = args.stage
  if (!['bootstrap', 'full'].includes(stage)) throw new Error('Use --stage bootstrap or --stage full')
  const proposal = loadProposal()
  const errors = validateProposal(proposal, stage)
  if (errors.length) {
    console.log(`The proposal is not ready:\n  - ${errors.join('\n  - ')}`)
    return 1
  }
  const planned = scaffold.plan(ROOT, buildItems(proposal, stage))
  printTables(proposal, stage, planned)
  const hash = hashOf(proposal)
  console.log(`\nProposal hash: ${hash}`)
  console.log(`After the person's yes: ${cmd(`apply --stage ${stage} --approved ${hash}`)}`)
  return 0
}

function npmCommand(args) {
  const win = process.platform === 'win32'
  return spawnSync(win ? 'npm.cmd' : 'npm', args, { cwd: ROOT, stdio: 'inherit', env: QUIET_ENV, shell: win, windowsHide: true })
}

function cmdApply(args) {
  const stage = args.stage
  if (!['bootstrap', 'full'].includes(stage)) throw new Error('Use --stage bootstrap or --stage full')
  const proposal = loadProposal()
  const hash = hashOf(proposal)
  if (args.approved !== hash) throw new Error(`The approved hash (${args.approved || 'none'}) doesn't match the proposal now (${hash}). The proposal changed after it was shown. Run check-proposal again and ask the person again.`)
  const errors = validateProposal(proposal, stage)
  if (errors.length) throw new Error(`Nothing was written. The proposal has problems:\n  - ${errors.join('\n  - ')}`)
  const planned = scaffold.plan(ROOT, buildItems(proposal, stage))
  const { written, kept } = scaffold.apply(ROOT, planned, configLib.HARNESS_VERSION)
  configLib.reload()
  const project = projectFrom(proposal)
  for (const dir of [project.folders.testCaseDocs, project.folders.defects, 'qa/scenarios/source', 'qa/knowledge', 'qa/secrets', 'qa/state', project.folders.pageObjects, project.folders.testData]) fs.mkdirSync(at(dir), { recursive: true })
  console.log(`Applied the ${stage} stage: ${written.length} file(s) written.`)
  for (const w of written) console.log(`  wrote ${w}`)
  for (const k of kept) console.log(`  left  ${k.path}: ${k.why}`)
  if (stage === 'bootstrap') {
    const install = (proposal.npm && proposal.npm.install) || []
    if (install.length && !args['no-install']) {
      console.log(`\nInstalling: ${install.join(', ')}`)
      const r = npmCommand(['install', '--no-audit', '--no-fund'])
      if (r.status !== 0) console.log('npm install failed. Check the network or proxy, then run: npm install')
    }
    if (!project.playwright.channel) {
      const pwCli = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js')
      if (fs.existsSync(pwCli)) {
        const r = spawnSync(process.execPath, [pwCli, 'install', 'chromium'], { cwd: ROOT, stdio: 'inherit', env: QUIET_ENV, windowsHide: true, timeout: 600000 })
        if (r.status !== 0) console.log('The browser download failed. qa-setup can use the installed Chrome or Edge instead (playwright.channel).')
      }
    }
    mark('bootstrap', { hash })
    const c = project.login.credentials
    if (c.type === 'harness-file' && !exists(c.path)) console.log(`\nNo logins yet: ask the person for each role's username and password, then write ${c.path}.`)
    console.log('\nNext: the person starts (or restarts) the playwright-test MCP server and reloads the VS Code window. Then: ' + cmd('login-test'))
  } else {
    // The defects index and its folder, so defects can be raised at once.
    try {
      require('./defects.cjs').ensureDefectsHome()
    } catch {
      // Not fatal: the first defect creates it.
    }
    mark('full', { hash })
    console.log('\nNext: npm run qa:scenarios -- import, then link (existing projects) or docs; then npm run qa:setup -- verify')
  }
  return 0
}

// ---- logins ----------------------------------------------------------------------------------------

function knownSecrets() {
  try {
    return require('./lib/secrets.cjs').knownSecrets(configLib.reload().project)
  } catch {
    return new Set()
  }
}
// Fails closed: when the login values can't be read, the text is hidden rather than printed.
const mask = (text, secrets) => require('./lib/secrets.cjs').maskKnown(text, secrets)

/** Run one seed with the harness config. Returns { ok, why }. */
function runSeed(project, role, headed) {
  const seed = `${project.playwright.seedsDir}/${role}.seed.ts`
  if (!exists(seed)) return { ok: false, why: `no seed file ${seed}` }
  const cli = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js')
  if (!fs.existsSync(cli)) return { ok: false, why: 'Playwright is not installed (npm install)' }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-login-'))
  try {
    const configFile = project.playwright.wrapperConfig && exists(project.playwright.wrapperConfig) ? project.playwright.wrapperConfig : 'playwright.config.ts'
    const args = [cli, 'test', '--config', configFile, seed, `--project=${project.playwright.project}`, '--workers=1', '--reporter=line']
    if (headed) args.push('--headed')
    const env = { ...QUIET_ENV, QA_MCP: '1', QA_SKIP_APP_VERSION: '1', WORKERS: '1', REPORTS_DIR: tmp, HEADLESS: headed ? 'false' : 'true' }
    const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: 180000, env, windowsHide: true })
    const out = `${r.stdout || ''}\n${r.stderr || ''}`
    if (r.status === 0) return { ok: true, why: 'logged in' }
    const line = out.split('\n').map((l) => l.trim()).find((l) => /Error|Timeout|expect\(|not an allowed|No test logins|No login|closed/i.test(l)) || `exit code ${r.status}`
    return { ok: false, why: line.slice(0, 300), browserClosed: /has been closed/i.test(out) }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

function loginTest(roles) {
  const project = configLib.reload().project
  const secrets = knownSecrets()
  const list = roles && roles.length ? roles : project.login.roles.map((r) => r.alias)
  const results = []
  for (const role of list) {
    let r = runSeed(project, role, false)
    if (!r.ok && r.browserClosed) r = runSeed(project, role, true)
    results.push({ role, ok: r.ok, why: mask(r.why, secrets) })
  }
  return results
}

function cmdLoginTest(args) {
  const results = loginTest(args.role ? [args.role] : null)
  for (const r of results) console.log(`${r.ok ? 'OK  ' : 'FAIL'}  ${r.role}: ${r.why}`)
  const failed = results.filter((r) => !r.ok)
  if (failed.length) console.log('\nFor a failed login, check: the logins for that role, the login locators (' + cmd('login-page') + '), and the QA address.')
  mark('login-test', { ok: results.filter((r) => r.ok).map((r) => r.role), failed: failed.map((r) => r.role) })
  return failed.length ? 1 : 0
}

/** Opens the login page and returns plain facts about its fields (never values). */
const LOGIN_PAGE_SCRIPT = `
const { chromium } = require(process.env.QA_PW)
;(async () => {
  const channel = process.env.QA_CHANNEL || undefined
  const browser = await chromium.launch({ headless: true, channel })
  try {
    const page = await browser.newPage({ ignoreHTTPSErrors: true })
    await page.goto(process.argv[1], { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForSelector('input[type=password]', { timeout: 20000 }).catch(() => {})
    const snap = await page.evaluate(() => {
      const shown = (el) => Boolean(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
      const label = (el) => (el.labels && el.labels[0] ? el.labels[0].innerText.trim() : '')
      const inputs = [...document.querySelectorAll('input')].filter(shown).filter((i) => !['hidden', 'submit', 'button', 'checkbox', 'radio'].includes(i.type))
        .map((i) => ({ type: i.type, id: i.id, name: i.name, placeholder: i.placeholder, label: label(i), ariaLabel: i.getAttribute('aria-label') || '' }))
      const buttons = [...document.querySelectorAll('button, input[type=submit], input[type=button]')].filter(shown)
        .map((b) => ({ text: (b.innerText || b.value || '').trim().slice(0, 40), type: b.type, id: b.id }))
      return { url: location.href, inputs, buttons }
    })
    console.log(JSON.stringify(snap))
  } finally {
    await browser.close()
  }
})().catch((e) => { console.error(e.message); process.exitCode = 1 })
`

/** Form locators for a login page, from plain facts about its fields. Returns { user, password, submit } or null. */
function formLocators(snap) {
  const locate = (f) => (f.label ? `page.getByLabel(${q(f.label)})` : f.ariaLabel ? `page.getByLabel(${q(f.ariaLabel)})` : f.placeholder ? `page.getByPlaceholder(${q(f.placeholder)})`
    : f.id ? `page.locator(${q(`#${f.id}`)})` : f.name ? `page.locator(${q(`[name="${f.name}"]`)})` : null)
  const inputs = (snap && snap.inputs) || []
  const pi = inputs.findIndex((i) => i.type === 'password')
  if (pi < 0) return null
  const before = inputs.slice(0, pi).filter((i) => ['text', 'email', 'tel', ''].includes(i.type || ''))
  const userish = (i) => /user|email|login|name|id|account/i.test(`${i.name} ${i.id} ${i.placeholder} ${i.label} ${i.ariaLabel}`)
  const user = before.filter(userish).pop() || before.pop()
  const buttons = (snap && snap.buttons) || []
  const button = buttons.find((b) => /log ?in|sign ?in|submit|continue|enter/i.test(b.text || '')) || buttons.find((b) => b.type === 'submit')
  if (!user || !button) return null
  const u = locate(user)
  const p = locate(inputs[pi])
  if (!u || !p) return null
  const b = button.text ? `page.getByRole('button', { name: ${q(button.text)} })` : button.id ? `page.locator(${q(`#${button.id}`)})` : "page.locator('[type=submit]')"
  return { user: u, password: p, submit: b }
}

function cmdLoginPage(args) {
  const proposal = readJson(FILES.proposal, {}) || {}
  const qa = configLib.loadQa()
  const base = args.url || (qa.baseUrl ? qa.baseUrl : (proposal.qa || {}).baseUrl)
  if (!base) throw new Error('No QA address yet. Give one: --url <url>')
  const loginPath = ((proposal.login || {}).form || {}).loginPath || '/'
  const url = args.url || new URL(loginPath, base).toString()
  // Only the QA app: a host in the person-owned qa/config/qa.json, over http or https.
  if (qa._missing) throw new Error('qa/config/qa.json does not exist yet. Apply the bootstrap stage first (after the person confirms the QA address).')
  const hosts = new Set(qa.allowedHosts || [])
  const u = new URL(url)
  if (!/^https?:$/.test(u.protocol) || !hosts.has(u.hostname)) throw new Error(`${u.hostname} is not an allowed QA host (${[...hosts].join(', ') || 'none yet'}). Put the QA address in the proposal first.`)
  let pw
  try {
    pw = require.resolve('@playwright/test', { paths: [ROOT] })
  } catch {
    throw new Error('Playwright is not installed here yet. Apply the bootstrap stage first (it installs it).')
  }
  const r = spawnSync(process.execPath, ['-e', LOGIN_PAGE_SCRIPT, url], { cwd: ROOT, encoding: 'utf8', timeout: 120000, env: { ...QUIET_ENV, QA_PW: pw, QA_CHANNEL: ((proposal.playwright || {}).channel) || '' }, windowsHide: true })
  let snap = null
  try {
    snap = r.status === 0 ? JSON.parse(String(r.stdout || '').trim().split('\n').pop()) : null
  } catch {
    snap = null
  }
  if (!snap) {
    console.log(`Could not read the login page at ${url}: ${(r.stderr || '').trim().split('\n')[0] || 'no answer'}`)
    return 1
  }
  console.log(`Login page: ${snap.url}`)
  for (const i of snap.inputs) console.log(`  input type=${i.type || 'text'} label="${i.label}" placeholder="${i.placeholder}" id="${i.id}" name="${i.name}"`)
  for (const b of snap.buttons) console.log(`  button "${b.text}" type=${b.type}`)
  const loc = formLocators(snap)
  if (!loc) {
    console.log('No username + password + button found here. The app may use single sign-on: use login style "storage-state".')
    return 1
  }
  console.log(`Suggested form locators (put them in proposal.login.form):\n${JSON.stringify(loc, null, 2)}`)
  return 0
}

/** A person logs in once in a visible browser; the session is saved for one role. */
function cmdRecordLogin(args) {
  const project = configLib.reload().project
  const role = args.role
  if (!role || !project.login.roles.some((r) => r.alias === role)) throw new Error(`Give a role from the settings: --role <${project.login.roles.map((r) => r.alias).join('|')}>`)
  const out = at(`qa/secrets/${role}.storage.json`)
  const pw = require.resolve('@playwright/test', { paths: [ROOT] })
  const script = `
const { chromium } = require(process.env.QA_PW)
;(async () => {
  const browser = await chromium.launch({ headless: false, channel: process.env.QA_CHANNEL || undefined })
  const context = await browser.newContext({ ignoreHTTPSErrors: true })
  const page = await context.newPage()
  await page.goto(process.argv[1])
  console.log('Log in as ' + process.argv[3] + ' in the browser window. When the app shows its first page after login, press Enter here (or wait: it saves on its own once you are in).')
  let hadPassword = false
  const done = new Promise((resolve) => {
    process.stdin.once('data', resolve)
    const timer = setInterval(async () => {
      try {
        const pass = await page.locator('input[type=password]').count()
        if (pass) hadPassword = true
        else if (hadPassword) { clearInterval(timer); setTimeout(resolve, 3000) }
      } catch {}
    }, 1000)
    setTimeout(resolve, 600000)
  })
  await done
  await context.storageState({ path: process.argv[2] })
  await browser.close()
  console.log('Saved the session.')
  process.exit(0)
})().catch((e) => { console.error(e.message); process.exit(1) })
`
  fs.mkdirSync(path.dirname(out), { recursive: true })
  const r = spawnSync(process.execPath, ['-e', script, new URL(project.app.startPath || '/', configLib.baseUrl()).toString(), out, role], { cwd: ROOT, stdio: 'inherit', env: { ...QUIET_ENV, QA_PW: pw, QA_CHANNEL: project.playwright.channel || '' } })
  return r.status || 0
}

// ---- crawl -----------------------------------------------------------------------------------------

function cmdCrawl(args) {
  const project = configLib.reload().project
  const role = args.role
  if (!role) throw new Error('Give a role: --role <alias>')
  const out = path.join(STATE, `crawl-${role.replace(/[^a-z0-9_]/g, '')}.json`)
  fs.mkdirSync(STATE, { recursive: true })
  const cli = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-crawl-'))
  try {
    const env = { ...QUIET_ENV, QA_HARNESS_ROOT: ROOT, QA_CRAWL_ROLE: role, QA_CRAWL_OUT: out, QA_CRAWL_MAX: String(Number(args['max-pages']) || 40), REPORTS_DIR: tmp, QA_MCP: '1' }
    const r = spawnSync(process.execPath, [cli, 'test', '--config', path.join(__dirname, 'crawl', 'crawl.config.cjs'), '--reporter=line'], { cwd: ROOT, encoding: 'utf8', env, timeout: 900000, windowsHide: true })
    if (r.status !== 0 || !fs.existsSync(out)) {
      console.log(`The crawl did not finish: ${mask(`${r.stdout || ''}${r.stderr || ''}`, knownSecrets()).split('\n').filter((l) => /Error|Timeout/.test(l)).slice(0, 3).join(' ') || `exit ${r.status}`}`)
      return 1
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  const data = readJson(out, { pages: [] })
  console.log(`Crawled ${data.pages.length} page(s) as ${role}: ${posix(path.relative(ROOT, out))}`)
  for (const p of data.pages.slice(0, 40)) console.log(`  ${p.path}  "${p.heading || p.title}"  links:${p.links.length} buttons:${p.buttons.length} fields:${p.fields.length} tables:${p.tables.length}`)
  mark(`crawl-${role}`, { pages: data.pages.length })
  return 0
}

// ---- verify and status -----------------------------------------------------------------------------

function leftovers(project) {
  const roots = ['.github', 'qa/config', 'qa/scenarios', 'qa/knowledge', project.folders.support, project.playwright.seedsDir, '.mcp.json', project.playwright.wrapperConfig || 'playwright.config.ts']
  const hits = []
  const visit = (rel) => {
    const abs = at(rel)
    if (!fs.existsSync(abs)) return
    if (fs.statSync(abs).isDirectory()) {
      for (const e of fs.readdirSync(abs)) visit(`${rel}/${e}`)
      return
    }
    if (!/\.(md|json|ts|js|cjs|csv)$/.test(rel)) return
    const text = read(abs)
    if (/\{\{qa:[A-Za-z0-9_]+\}\}/.test(text)) hits.push(rel)
  }
  roots.forEach(visit)
  return hits
}

function cmdVerify() {
  const results = []
  const add = (level, label, detail = '') => results.push({ level, label, detail })
  let project
  try {
    project = configLib.reload().project
    if (project._missing) return console.log('FAIL  Project settings: qa/config/project.json is missing. Run the bootstrap stage first.'), 1
    add('OK', 'Settings', `${project.kind} project "${project.app.name}"`)
  } catch (error) {
    console.log(`FAIL  Settings: ${error.message}`)
    return 1
  }
  const qa = configLib.loadQa()
  add(qa._missing ? 'FAIL' : 'OK', 'QA settings (qa/config/qa.json)', qa._missing ? 'missing' : `${configLib.baseUrl(qa)}; guard mode "${qa.guard.mode}"`)
  const left = leftovers(project)
  add(left.length ? 'FAIL' : 'OK', 'No placeholders left', left.join(', '))
  // Type-check: errors in harness files fail; errors only in team files are listed as a warning.
  const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
  if (fs.existsSync(tsc) && exists('tsconfig.json')) {
    const r = spawnSync(process.execPath, [tsc, '--noEmit', '--skipLibCheck', '--pretty', 'false'], { cwd: ROOT, encoding: 'utf8', timeout: 600000, windowsHide: true })
    const errs = String(r.stdout || '').split('\n').filter((l) => /error TS\d+/.test(l))
    const managed = Object.keys(scaffold.readManifest(ROOT).files)
    const ours = errs.filter((l) => managed.some((m) => l.startsWith(m)))
    if (ours.length) add('FAIL', 'Type-check (harness files)', ours.slice(0, 5).join(' | '))
    else add(errs.length ? 'WARN' : 'OK', 'Type-check', errs.length ? `${errs.length} error(s), all in team files (they were there before)` : 'clean')
  } else add('WARN', 'Type-check', 'TypeScript or tsconfig.json missing')
  // Test lists: the harness config, and the team's own config (it must still work).
  const cli = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js')
  const list = (cfg) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-list-'))
    try {
      const r = spawnSync(process.execPath, [cli, 'test', '--config', cfg, '--list'], { cwd: ROOT, encoding: 'utf8', timeout: 300000, env: { ...QUIET_ENV, REPORTS_DIR: tmp }, windowsHide: true })
      const m = String(r.stdout || '').match(/Total:\s+(\d+)\s+tests?/)
      return { ok: r.status === 0 || /No tests found/.test(`${r.stdout}${r.stderr}`), n: m ? Number(m[1]) : 0, err: `${r.stderr || ''}`.split('\n').find((l) => /Error/.test(l)) || '' }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }
  if (fs.existsSync(cli)) {
    const harnessCfg = project.playwright.wrapperConfig || 'playwright.config.ts'
    const h = list(harnessCfg)
    add(h.ok ? 'OK' : 'FAIL', 'Test list (harness config)', h.ok ? `${h.n} test(s)` : h.err)
    if (project.playwright.teamConfig) {
      const t = list(project.playwright.teamConfig)
      add(t.ok ? 'OK' : 'FAIL', 'Test list (your own config still works)', t.ok ? `${t.n} test(s)` : t.err)
    }
  } else add('FAIL', 'Playwright', 'not installed: npm install')
  // One login per role.
  for (const r of loginTest()) add(r.ok ? 'OK' : 'FAIL', `Login as ${r.role}`, r.why)
  // The agents' browser server.
  const mcp = readJson(at('.mcp.json'), {}) || {}
  const srv = (mcp.mcpServers || {})['playwright-test']
  const srvOk = srv && (srv.args || []).every((a) => !/\.(js|ts)$/.test(a) || exists(a))
  add(srvOk ? 'OK' : 'FAIL', 'Browser server for the agents (.mcp.json)', srvOk ? `${srv.command} ${(srv.args || []).join(' ')}` : 'missing, or a file it names does not exist')
  // The guard.
  const g = spawnSync(process.execPath, [at('.github/hooks/guard.cjs'), '--self-test'], { cwd: ROOT, encoding: 'utf8', timeout: 60000, windowsHide: true })
  add(g.status === 0 ? 'OK' : 'FAIL', 'Guard self-test', String(g.stdout || g.stderr || '').trim().split('\n').pop())
  // Secrets stay out of git.
  const ignoredOk = ['qa/secrets/x.json', 'qa/state/x.json', `${project.folders.evidence}/x/a.pdf`].every((p) => spawnSync('git', ['-C', ROOT, 'check-ignore', '-q', p], { windowsHide: true }).status === 0)
  add(ignoredOk ? 'OK' : 'FAIL', 'Git ignores qa/secrets, qa/state and the evidence folder', ignoredOk ? '' : 'add them to .gitignore (the bootstrap stage does this)')
  const leaks = require('./lib/leaks.cjs').findLeaks()
  add(leaks.length ? 'FAIL' : 'OK', 'No login value in tracked files', leaks.map((l) => (l.line ? `${l.file}:${l.line}` : l.file)).slice(0, 10).join(', '))
  // What the guard would have blocked during setup (log mode).
  const logFile = at(qa.guard.logFile || 'qa/state/guard-log.jsonl')
  if (fs.existsSync(logFile)) {
    const parse = (l) => {
      try {
        return JSON.parse(l)
      } catch {
        return {}
      }
    }
    // Expected in log mode: the setup's own apply steps, and writing the pasted logins to qa/secrets/. Everything else is listed.
    const expected = (e) => e.rule === 'setup-apply' || (e.rule === 'login-file' && /qa\/secrets\//.test(e.reason || ''))
    const would = read(logFile).split('\n').filter(Boolean).map(parse).filter((e) => e.decision === 'would-deny' && !expected(e))
    add(would.length ? 'WARN' : 'OK', 'Guard log: actions enforce mode would block', would.slice(-5).map((e) => `${e.tool}: ${e.reason}`).join(' | '))
  }
  for (const r of results) console.log(`${r.level.padEnd(4)}  ${r.label}${r.detail ? `: ${r.detail}` : ''}`)
  const failed = results.filter((r) => r.level === 'FAIL').length
  console.log(failed ? `\n${failed} problem(s) to fix.` : '\nThe setup works.')
  console.log('\nPerson steps left:\n  1. Switch the guard on: in qa/config/qa.json set "mode": "enforce".\n  2. Add the Always-Allow setting for the qa:* commands (see qa/README.md).\n  3. Review git diff, then commit.')
  mark('verify', { failed })
  return failed ? 1 : 0
}

function cmdStatus() {
  const p = progress().steps
  const facts = fs.existsSync(FILES.facts)
  const proposal = fs.existsSync(FILES.proposal)
  let project = null
  try {
    project = configLib.reload().project
  } catch (error) {
    console.log(`Settings problem: ${error.message}`)
  }
  const step = (done, text) => console.log(`${done ? '[x]' : '[ ]'} ${text}`)
  step(facts, 'Scan the project')
  step(proposal, 'Draft the proposal')
  step(Boolean(p.bootstrap), 'Bootstrap: settings, login adapter, seeds, Playwright config, browser server')
  step(Boolean(p['login-test'] && !(p['login-test'].failed || []).length), 'Log in once per role')
  step(Object.keys(p).some((k) => k.startsWith('crawl-')), 'Walk the app (crawl)')
  step(Boolean(p.full), 'Full: areas, sheet layouts, knowledge, project facts')
  step(Boolean(p.verify && !p.verify.failed), 'Verify')
  const next = !facts ? cmd('scan')
    : !proposal ? cmd('draft')
      : !p.bootstrap ? `${cmd('check-proposal --stage bootstrap')} (then ask the person)`
        : !p['login-test'] || (p['login-test'].failed || []).length ? cmd('login-test')
          : !p.full ? `${cmd('check-proposal --stage full')} (then ask the person)`
            : !p.verify || p.verify.failed ? cmd('verify')
              : 'Setup is done. Put the client sheet in qa/scenarios/source/ and ask qa-lead to automate it.'
  console.log(`\nNext: ${next}`)
  if (project && !project._missing) console.log(`Project: ${project.kind}, "${project.app.name}", ${project.login.roles.length} role(s).`)
  return 0
}

function parseArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (['--force', '--no-install'].includes(a)) args[a.slice(2)] = true
    else if (a.startsWith('--')) args[a.slice(2)] = argv[++i]
    else args._.push(a)
  }
  return args
}

function main(argv) {
  const [cmd, ...rest] = argv
  const args = parseArgs(rest)
  switch (cmd) {
    case 'scan':
      return cmdScan()
    case 'draft':
      return cmdDraft(args)
    case 'check-proposal':
      return cmdCheck(args)
    case 'apply':
      return cmdApply(args)
    case 'login-page':
      return cmdLoginPage(args)
    case 'login-test':
      return cmdLoginTest(args)
    case 'crawl':
      return cmdCrawl(args)
    case 'record-login':
      return cmdRecordLogin(args)
    case 'verify':
      return cmdVerify()
    case 'status':
    case undefined:
      return cmdStatus()
    default:
      console.log('Usage: npm run qa:setup -- <scan | draft | check-proposal --stage s | apply --stage s --approved <hash> | login-page | login-test | crawl --role r | record-login --role r | verify | status>')
      return 1
  }
}

module.exports = { draftFrom, projectFrom, validateProposal, buildItems, hashOf, formLocators, factsBlock, QA_SCRIPTS }

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
