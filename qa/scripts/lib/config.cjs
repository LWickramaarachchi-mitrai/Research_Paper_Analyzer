'use strict'
/**
 * The harness settings. Every script reads project facts from here, never from hard-coded values.
 *
 *   qa/config/project.json   written by qa-setup (a control file: agents can't edit it)
 *   qa/config/qa.json        the QA address, allowed hosts and guard mode (a person owns it)
 *
 * A blank value switches that feature off. A missing project.json means "not set up yet":
 * the defaults below apply, and scripts that need real values say "run qa-setup first".
 */
const fs = require('node:fs')
const path = require('node:path')

/** The folder that holds qa/ (the harness root). In most projects it is the repo root. */
const ROOT = path.resolve(__dirname, '..', '..', '..')
const HARNESS_VERSION = '1.0.0'

const DEFAULT_PROJECT = {
  harness: { version: HARNESS_VERSION },
  kind: 'new', // "existing" (adopt the team's tests) or "new" (scaffold)
  app: {
    name: 'the app',
    startPath: '/',
    evidenceTitle: 'Test evidence',
    version: { locator: '', regex: '' }, // how to read the app version from the page (blank = skip)
  },
  playwright: {
    teamConfig: '', // the team's own config file (existing projects); never edited
    wrapperConfig: '', // the harness config that wraps it, e.g. playwright.qa.config.ts (blank = use the default config)
    project: 'qa-chromium', // the Playwright project name the harness runs
    testDir: 'tests',
    specGlob: '**/*.spec.ts',
    seedsDir: 'tests/seeds',
    channel: '', // "chrome" or "msedge" when the bundled browser can't be downloaded
    keepTeamProjects: [], // team setup projects the wrapper keeps (for example a login "setup" project)
  },
  folders: {
    pageObjects: 'pages',
    testData: 'data',
    support: 'tests/qa-support',
    testCaseDocs: 'docs/test-cases',
    defects: 'docs/defects',
    evidence: 'run-artifacts',
  },
  login: {
    style: 'form', // "team-helper", "form" or "storage-state"
    adapter: 'tests/qa-support/login.ts',
    teamHelper: { file: '', export: '', call: '', imports: [] },
    credentials: { type: 'harness-file', path: 'qa/secrets/logins.local.json', export: '', envFile: '' },
    roles: [], // [{ alias, label, notes }]
  },
  tcId: {
    regex: 'TC_[A-Z0-9_]+', // finds IDs in existing test titles
    titleFormat: '{tags} @{id} - {name}', // how new titles are written
    digits: 3,
    maxTitle: 120,
  },
  tags: { always: ['@regression'], security: '@security' },
  records: [], // [{ name: "Request ID", regex: "REQ-\\d{6}" }] the app's own record numbers (blank = none)
  runs: { maxMinutes: 90, maxMinutesAll: 240 },
  ci: { workflows: [], jobLimitMinutes: null, summaryFile: 'ExecutionSummary.xlsx' },
  teamTestScripts: [], // the team's own npm test scripts; people may run them, agents may not
  teamFiles: [], // team files the harness must never edit (existing projects)
}

const DEFAULT_QA = {
  baseUrl: '',
  allowedHosts: [],
  workers: 1,
  guard: { mode: 'log', protectedPaths: [], logFile: 'qa/state/guard-log.jsonl' },
}

const isPlain = (v) => v && typeof v === 'object' && !Array.isArray(v)
const clone = (v) => JSON.parse(JSON.stringify(v))

/** Merge b into a: objects merge key by key, everything else (arrays included) is replaced. */
function merge(a, b) {
  if (!isPlain(a) || !isPlain(b)) return b === undefined ? clone(a) : clone(b)
  const out = clone(a)
  for (const [k, v] of Object.entries(b)) out[k] = isPlain(v) && isPlain(out[k]) ? merge(out[k], v) : clone(v)
  return out
}

function readJsonFile(file, what) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''))
  } catch (error) {
    throw new Error(`${what} is not valid JSON (${error.message}). Fix the file, or run qa-setup again.`)
  }
}

/** Problems with project settings that would break the scripts. Returns a list of plain messages. */
function validateProject(p) {
  const problems = []
  const tryRe = (source, label) => {
    try {
      new RegExp(source)
    } catch (error) {
      problems.push(`${label} is not a valid pattern: ${error.message}`)
    }
  }
  tryRe(p.tcId.regex, 'tcId.regex')
  if (/\((?!\?)/.test(p.tcId.regex)) problems.push('tcId.regex must not contain capturing groups. Use (?: ) instead.')
  for (const r of p.records || []) tryRe(r.regex, `records "${r.name}"`)
  if (!['existing', 'new'].includes(p.kind)) problems.push('kind must be "existing" or "new"')
  if (!['team-helper', 'form', 'storage-state'].includes(p.login.style)) problems.push('login.style must be team-helper, form or storage-state')
  if (!/\{id\}/.test(p.tcId.titleFormat) || !/\{name\}/.test(p.tcId.titleFormat)) problems.push('tcId.titleFormat needs {id} and {name}')
  for (const r of p.login.roles || []) if (!/^[a-z][a-z0-9_]*$/.test(String(r.alias || ''))) problems.push(`role alias "${r.alias}" must be lower case letters, digits and _`)
  return problems
}

function loadProject(root = ROOT) {
  const file = path.join(root, 'qa', 'config', 'project.json')
  if (!fs.existsSync(file)) return { ...clone(DEFAULT_PROJECT), _missing: true, _file: file }
  const project = merge(DEFAULT_PROJECT, readJsonFile(file, 'qa/config/project.json'))
  const problems = validateProject(project)
  if (problems.length) throw new Error(`qa/config/project.json has problems:\n  - ${problems.join('\n  - ')}\nRun qa-setup again, or fix the file.`)
  return { ...project, _missing: false, _file: file }
}

function loadQa(root = ROOT) {
  const file = path.join(root, 'qa', 'config', 'qa.json')
  if (!fs.existsSync(file)) return { ...clone(DEFAULT_QA), _missing: true, _file: file }
  return { ...merge(DEFAULT_QA, readJsonFile(file, 'qa/config/qa.json')), _missing: false, _file: file }
}

let cached = null
/** { project, qa } for this harness, read once per process. */
function config() {
  if (!cached) cached = { project: loadProject(), qa: loadQa() }
  return cached
}
/** Forget the cached settings (tests, and scripts that just wrote them). */
function reload() {
  cached = null
  return config()
}

/** The QA address: QA_BASE_URL, then qa.json baseUrl, then the first allowed host. */
function baseUrl(qa = config().qa) {
  if (process.env.QA_BASE_URL) return process.env.QA_BASE_URL
  if (qa.baseUrl) return qa.baseUrl
  return qa.allowedHosts && qa.allowedHosts[0] ? `http://${qa.allowedHosts[0]}` : ''
}

/** A pattern that finds a TC ID in a test title. Group 1 is the ID. */
function tcIdPattern(project = config().project) {
  return new RegExp(`(?:^|[\\s(\\[{|:,;])@?(${project.tcId.regex})(?=$|[\\s)\\]}|:,;.]|\\s*[-–—])`)
}

/** Every record-number pattern: [{ name, re }]. */
function recordPatterns(project = config().project) {
  return (project.records || []).filter((r) => r && r.regex).map((r) => ({ name: r.name || 'Record ID', re: new RegExp(r.regex) }))
}

/** A new test title in the project's format. */
function formatTitle({ id, name, tags = [] }, project = config().project) {
  return project.tcId.titleFormat
    .replace('{tags}', tags.join(' '))
    .replace('{id}', id)
    .replace('{name}', name)
    .replace(/\s+/g, ' ')
    .trim()
}

/** Role aliases from the settings. */
const roleAliases = (project = config().project) => (project.login.roles || []).map((r) => r.alias).filter(Boolean)

/** Say plainly that setup hasn't run, and stop. For scripts that can't work on the defaults. */
function requireSetup(what) {
  if (config().project._missing) {
    throw new Error(`${what} needs the project settings, but qa/config/project.json doesn't exist yet. Ask the qa-setup agent to set up this project first.`)
  }
}

module.exports = {
  ROOT,
  HARNESS_VERSION,
  DEFAULT_PROJECT,
  DEFAULT_QA,
  merge,
  loadProject,
  loadQa,
  validateProject,
  config,
  reload,
  baseUrl,
  tcIdPattern,
  recordPatterns,
  formatTitle,
  roleAliases,
  requireSetup,
}
