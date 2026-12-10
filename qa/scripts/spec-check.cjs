#!/usr/bin/env node
'use strict'
/**
 * Static checks for Playwright specs (no browser, no QA access needed).
 *
 *   npm run qa:spec-check                       specs changed since git HEAD (new and edited)
 *   npm run qa:spec-check -- <spec files...>    these files
 *   npm run qa:spec-check -- --all              every spec (legacy problems are warnings)
 *   npm run qa:spec-check -- --baseline <ref>   compare edited specs with <ref> instead of HEAD
 *
 * New specs must follow every house rule. Edited legacy specs fail only on regressions:
 * more fixed waits than before, fewer or weaker assertions (the assertion guard), .only,
 * secret imports or duplicate TC IDs. Everything else is a warning.
 * It also warns when a spec's test-case doc changed after the spec was last updated (lib/docsync.cjs).
 */
const fs = require('node:fs')
const path = require('node:path')
const { readCsvObjects } = require('./lib/csv.cjs')
const { P, ROOT, rel, stripComments, scanSpecs, parseTitle, git, isSpecFile } = require('./lib/repo.cjs')
const { config } = require('./lib/config.cjs')
const areasLib = require('./lib/areas.cjs')
const docsync = require('./lib/docsync.cjs')

const { project } = config()
const TITLE_RE = /\btest(?:\.(only|skip|fixme|fail))?\(\s*(['"`])((?:(?!\2)[^\\]|\\.)*)\2/g
const MAX_TITLE = Number(project.tcId.maxTitle) || 120
const escapeRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The project's title format as a pattern: {tags} any @tags, {id} a TC ID, {name} some text. */
const TITLE_FORMAT = new RegExp(`^${project.tcId.titleFormat.split(/(\{tags\}|\{id\}|\{name\})/).map((part) =>
  part === '{tags}' ? '(?:@[\\w-]+\\s*)*' : part === '{id}' ? `@?(?:${project.tcId.regex})` : part === '{name}' ? '\\S.*?' : escapeRe(part).replace(/\s+/g, '\\s*')).join('')}\\s*(?:@[\\w-]+\\s*)*$`)
/** The login values file: specs must log in through the login adapter, never read it. */
const CREDENTIAL_STEMS = [project.login.credentials.path, project.login.teamHelper.file]
  .filter(Boolean).map((p) => path.basename(p).replace(/\.[^.]+$/, '')).filter((x) => x.length >= 4)
const STRONG_MATCHERS = ['toHaveText', 'toContainText', 'toHaveURL', 'toBeVisible', 'toHaveValue', 'toHaveCount', 'toBe', 'toEqual', 'toBeChecked', 'toBeEnabled', 'toHaveAttribute', 'toBeHidden', 'toMatch', 'toContain', 'toBeGreaterThan']
const WEAK_PATTERNS = { toBeTruthy: /\.toBeTruthy\(/g, toBeDefined: /\.toBeDefined\(/g, 'expect.soft': /expect\.soft\(/g, '.not.': /\)\.not\./g }

const count = (src, re) => (src.match(re) || []).length

function matcherCounts(src) {
  const out = { expect: count(src, /\bexpect(\.poll)?\(/g) }
  for (const m of STRONG_MATCHERS) out[m] = count(src, new RegExp(`\\.${m}\\(`, 'g'))
  for (const [k, re] of Object.entries(WEAK_PATTERNS)) out[k] = count(src, re)
  return out
}

/** Expected tags for a spec file: the project's "always" tags plus the tags of its area (by spec folder). */
function requiredTags(file, areas) {
  const area = areas.find((a) => a.spec_folder && file.startsWith(`${a.spec_folder.replace(/\/$/, '')}/`))
  return { tags: [...new Set([...project.tags.always, ...areasLib.list(area && area.tags)].map((t) => t.toLowerCase()))], area }
}

/**
 * Check one spec. Pure function.
 * ctx: { file, isNew, baselineSrc, otherTcIds: Map<tcId, file>, mapIds: Set, areas }
 * Returns { errors: [], warnings: [] } of { line, message }.
 */
function checkSpec(src, ctx) {
  const errors = []
  const warnings = []
  const strict = ctx.isNew
  const push = (isError, line, message) => (isError ? errors : warnings).push({ line, message })
  const code = stripComments(src)
  const lineOf = (index) => code.slice(0, index).split('\n').length

  const tests = [...code.matchAll(TITLE_RE)].map((m) => ({ title: m[3], modifier: m[1] || '', line: lineOf(m.index) }))
  const req = requiredTags(ctx.file, ctx.areas || [])
  if (tests.length === 0) push(true, 1, 'No test found.')

  for (const t of tests) {
    if (t.modifier === 'only') push(true, t.line, 'test.only must not be committed.')
    if (t.modifier === 'skip') push(false, t.line, 'test.skip hides a test; prefer test.fixme with a reason, or fix it.')
    if (!TITLE_FORMAT.test(t.title)) push(strict, t.line, `Title must follow the project format "${project.tcId.titleFormat}": "${t.title.slice(0, 80)}"`)
    if (t.title.length > MAX_TITLE) push(strict, t.line, `Title is ${t.title.length} characters; keep it to ${MAX_TITLE} (Windows path limits for screenshots).`)
    const { tcId, tags } = parseTitle(t.title)
    const lower = tags.map((x) => x.toLowerCase())
    for (const need of req.tags) if (!lower.includes(need)) push(strict, t.line, `Missing tag ${need}.`)
    if (tcId) {
      const other = ctx.otherTcIds && ctx.otherTcIds.get(tcId)
      if (other) push(strict || ctx.changed, t.line, `TC ID ${tcId} is also used in ${other}.`)
      if (ctx.mapIds && req.area && !ctx.mapIds.has(tcId)) push(false, t.line, `${tcId} is not in qa/scenarios/scenario-map.csv.`)
    } else {
      push(strict, t.line, 'No TC ID in the title.')
    }
  }

  if (!/import\s*\{[^}]*\btest\b[^}]*\}\s*from\s*['"][^'"]*testWithStepScreenshots['"]/.test(code)) {
    push(strict, 1, `Import \`test\` from "${project.folders.support}/testWithStepScreenshots" so each step gets a screenshot in the evidence PDF.`)
  }
  for (const stem of CREDENTIAL_STEMS) {
    const re = new RegExp(`(from\\s*['"][^'"]*[/\\\\]${escapeRe(stem)}(\\.[cm]?[jt]s)?['"]|require\\(\\s*['"][^'"]*[/\\\\]${escapeRe(stem)}(\\.[cm]?[jt]s)?['"]\\s*\\))`)
    const at = code.search(re)
    const before = ctx.baselineSrc != null && re.test(stripComments(ctx.baselineSrc))
    if (at >= 0 && (strict || !before)) push(true, lineOf(at), 'Do not import the login values file in a spec. Log in with the login adapter (loginAs(page, "<role alias>")).')
  }
  for (const m of code.matchAll(/https?:\/\/[^\s'"`]+/g)) push(strict, lineOf(m.index), `URL literal "${m[0].slice(0, 40)}"; use the baseURL from the config.`)
  for (const m of code.matchAll(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g)) push(strict, lineOf(m.index), 'IP address literal; use the baseURL from the config.')

  const waits = count(code, /\.waitForTimeout\(/g)
  if (strict && waits > 0) push(true, 1, `${waits} waitForTimeout call(s); use web-first assertions or expect.poll instead.`)
  if (!strict && ctx.baselineSrc != null) {
    const before = count(stripComments(ctx.baselineSrc), /\.waitForTimeout\(/g)
    if (waits > before) push(true, 1, `waitForTimeout calls went up from ${before} to ${waits}.`)
    const a = matcherCounts(stripComments(ctx.baselineSrc))
    const b = matcherCounts(code)
    if (b.expect < a.expect) push(true, 1, `Assertion guard: expect() calls dropped from ${a.expect} to ${b.expect}.`)
    for (const m of STRONG_MATCHERS) if (b[m] < a[m]) push(true, 1, `Assertion guard: ${m} dropped from ${a[m]} to ${b[m]}.`)
    for (const k of Object.keys(WEAK_PATTERNS)) if (b[k] > a[k]) push(true, 1, `Assertion guard: weaker check ${k} went up from ${a[k]} to ${b[k]}.`)
  } else if (!strict && waits > 0) {
    push(false, 1, `${waits} waitForTimeout call(s) (legacy).`)
  }
  return { errors, warnings }
}

function changedSpecs(ref) {
  const dir = project.playwright.testDir
  const diff = git(['diff', '--name-only', '--relative', ref, '--', dir])
  const untracked = git(['ls-files', '--others', '--exclude-standard', '--', dir])
  if (diff == null || untracked == null) return null
  return [...new Set(`${diff}\n${untracked}`.split('\n').map((s) => s.trim()).filter(Boolean))]
    .filter((f) => fs.existsSync(path.join(ROOT, f)) && isSpecFile(path.join(ROOT, f)))
}

function main(argv) {
  const files = []
  let all = false
  let ref = 'HEAD'
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--all') all = true
    else if (argv[i] === '--baseline') {
      ref = argv[++i]
      // A git ref only: never an option such as --output.
      if (!ref || ref.startsWith('-') || !/^[\w./~^@{}-]+$/.test(ref)) {
        console.error(`--baseline needs a git ref such as HEAD or main, not "${ref || ''}".`)
        return 2
      }
    }
    else files.push(argv[i])
  }
  const specs = scanSpecs()
  let targets
  if (all) targets = [...new Set(specs.map((s) => s.file))]
  else if (files.length) targets = files.map((f) => rel(path.resolve(f)))
  else {
    targets = changedSpecs(ref)
    if (targets == null) {
      console.error('No git here: pass spec files, or use --all.')
      process.exit(2)
    }
  }
  const seeds = `${project.playwright.seedsDir.replace(/\/$/, '')}/`
  targets = targets.filter((f) => !f.startsWith(seeds))
  if (!targets.length) {
    console.log('No changed specs to check.')
    return 0
  }
  const areas = areasLib.loadAreas()
  const mapIds = fs.existsSync(P.map) ? new Set(readCsvObjects(P.map).rows.map((r) => r.tc_id).filter(Boolean)) : null
  let errorCount = 0
  let warnCount = 0
  const docs = docsync.docsByTc()
  for (const file of targets) {
    const abs = path.join(ROOT, file)
    if (!fs.existsSync(abs)) {
      console.log(`${file}\n  ERROR  file not found`)
      errorCount++
      continue
    }
    const baselineSrc = git(['show', `${ref}:${file}`])
    const isNew = baselineSrc == null && !all
    const otherTcIds = new Map(specs.filter((s) => s.file !== file && s.tcId).map((s) => [s.tcId, s.file]))
    const { errors, warnings } = checkSpec(fs.readFileSync(abs, 'utf8'), { file, isNew, changed: !all, baselineSrc: all ? null : baselineSrc, otherTcIds, mapIds, areas })
    // The spec must follow its test-case doc: warn when the doc changed after the spec was last updated.
    for (const t of specs.filter((s) => s.file === file && s.tcId)) {
      const st = docsync.syncState(t.tcId, docs, () => file)
      if (st.state === 'changed') warnings.push({ line: t.line, message: `${t.tcId}: ${st.why} (${st.doc}). ${docsync.SYNC_FIX}${t.tcId}` })
    }
    errorCount += errors.length
    warnCount += warnings.length
    if (!errors.length && !warnings.length) continue
    console.log(`${file} (${isNew ? 'new' : 'legacy'})`)
    for (const e of errors) console.log(`  ERROR  line ${e.line}: ${e.message}`)
    for (const w of warnings) console.log(`  WARN   line ${w.line}: ${w.message}`)
  }
  console.log(`\nspec-check: ${targets.length} file(s), ${errorCount} error(s), ${warnCount} warning(s).`)
  return errorCount ? 1 : 0
}

module.exports = { checkSpec, matcherCounts, requiredTags }

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}
