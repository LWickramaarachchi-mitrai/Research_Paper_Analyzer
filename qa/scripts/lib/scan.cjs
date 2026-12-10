'use strict'
/**
 * Scan a project for the facts qa-setup needs. Read-only. Each fact says where it came from.
 * Login files may be read (agents are allowed to), but values are never printed or returned:
 * only roles and counts.
 */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const posix = (p) => p.split(path.sep).join('/')
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', 'playwright-report', 'test-results', 'allure-results', 'run-artifacts', '.next', 'out', 'qa'])
const ROLE = /^[a-z][a-z0-9_]*$/
const ARIA_ROLES = new Set('alert alertdialog application article banner button cell checkbox columnheader combobox complementary contentinfo definition dialog directory document feed figure form grid gridcell group heading img link list listbox listitem log main marquee math menu menubar menuitem menuitemcheckbox menuitemradio meter navigation none note option presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status switch tab table tablist tabpanel term textbox timer toolbar tooltip tree treegrid treeitem'.split(' '))
const NOT_USERS = new Set('db database smtp mail email proxy aws azure gcp github gh npm api redis mongo mongodb postgres pg mysql sql mssql oracle ftp sftp ssh docker registry jira slack teams sonar jenkins artifactory nexus ldap vault basic_auth http https browserstack saucelabs lambdatest allure report kafka rabbitmq s3'.split(' '))
const LOGIN_FILE = /^(\.env(\.[\w-]+)?|[\w.-]*(auth|cred|credential|secret|user|login|account)s?[\w.-]*\.(ts|js|cjs|mjs|json))$/i

function walk(dir, accept, max = 5000) {
  const out = []
  const visit = (d) => {
    if (out.length >= max || !fs.existsSync(d)) return
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (out.length >= max) return
      const full = path.join(d, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) visit(full)
      } else if (!accept || accept(full)) out.push(full)
    }
  }
  visit(dir)
  return out
}

function readSmall(file, limit = 400000) {
  try {
    return fs.statSync(file).size < limit ? fs.readFileSync(file, 'utf8') : ''
  } catch {
    return ''
  }
}

const count = (map, key, n = 1) => map.set(key, (map.get(key) || 0) + n)
const top = (map, n = 10) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n)

/** The Playwright config file of a folder, and simple facts read from its text. */
function readPlaywrightConfig(root) {
  const file = ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs', 'playwright.config.cjs', 'playwright.config.mts'].find((f) => fs.existsSync(path.join(root, f)))
  if (!file) return null
  const text = readSmall(path.join(root, file))
  const str = (re) => ((text.match(re) || [])[2] || '').trim()
  const projects = [...text.matchAll(/name\s*:\s*(['"`])([^'"`]+)\1/g)].map((m) => m[2])
  return {
    file,
    esm: /\.mjs$|\.mts$/.test(file) || /"type"\s*:\s*"module"/.test(readSmall(path.join(root, 'package.json'))),
    exportsFunction: /export\s+default\s+(async\s+)?(function|\()/.test(text) && !/defineConfig\s*\(/.test(text),
    testDir: str(/testDir\s*:\s*(['"`])([^'"`]+)\1/),
    testMatch: str(/testMatch\s*:\s*(['"`])([^'"`]+)\1/),
    baseURL: (text.match(/baseURL\s*:[^\n]*?(https?:\/\/[^\s'"`,)]+)/) || [])[1] || '',
    baseURLFromEnv: (text.match(/baseURL\s*:[^\n]*process\.env\.([A-Z_][A-Z0-9_]*)/) || [])[1] || '',
    workers: (text.match(/workers\s*:\s*([^,\n]+)/) || [])[1] || '',
    reporters: [...new Set([...text.matchAll(/\[\s*['"`]([\w@/-]+)['"`]/g)].map((m) => m[1]).filter((r) => /html|list|line|dot|json|junit|allure|blob/.test(r)))],
    projects,
    setupProjects: projects.filter((n) => /setup|auth|login/i.test(n)),
    storageState: /storageState/.test(text),
    globalSetup: /globalSetup/.test(text),
    channel: str(/channel\s*:\s*(['"`])([^'"`]+)\1/),
  }
}

/**
 * Shapes of TC IDs in test titles, most common first: [{ regex, example, count, position, separator, digits, prefixes }].
 * IDs with "-" (REQ-TC-01) get a pattern of their prefixes plus digits; IDs with "_" (TC_AREA_001) get
 * their first word plus any capitals, digits and "_" (the area part varies).
 */
function idShapes(titles) {
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const shapes = new Map()
  for (const t of titles) {
    const m = t.match(/(?:^|[\s@[(|:])((?:[A-Z][A-Z0-9]*[-_]){1,4}\d{1,6})(?=$|[\s)\]|:,;.-])/)
    if (!m) continue
    const id = m[1]
    const sep = id.includes('-') ? '-' : '_'
    const digits = (id.match(/\d+$/) || [''])[0].length
    const prefix = id.slice(0, id.length - digits)
    const key = sep === '-' ? `-${prefix.split('-').length}` : `_${id.split('_')[0]}`
    const before = t.slice(0, m.index + (m[0].length - id.length)).trim()
    const after = t.slice(m.index + m[0].length)
    const position = /^@/.test(m[0].trim()) || /@\w/.test(before) ? 'after-tags' : before ? 'middle' : 'start'
    const separator = (after.match(/^\s*([|:\-–—])/) || [])[1] || ' '
    const e = shapes.get(key) || { key, sep, example: id, count: 0, position, separator, digits, prefixes: new Map() }
    e.count++
    e.digits = Math.max(e.digits, digits)
    count(e.prefixes, prefix)
    shapes.set(key, e)
  }
  return [...shapes.values()].sort((a, b) => b.count - a.count).map((e) => {
    const prefixes = top(e.prefixes, 20)
    const regex = e.sep === '-'
      ? `(?:${prefixes.map(([p]) => esc(p.slice(0, -1))).join('|')})-\\d+`
      : `${esc(e.key.slice(1))}_[A-Z0-9_]+`
    return { regex, example: e.example, count: e.count, position: e.position, separator: e.separator, digits: e.digits, prefixes: prefixes.slice(0, 8).map(([p, n]) => ({ prefix: p, count: n })) }
  })
}

/** A title format guess from where IDs and tags sit in existing titles. */
function titleFormatFor(shape, tagsAfter) {
  if (!shape) return '{tags} @{id} - {name}'
  if (shape.position === 'after-tags') return '{tags} @{id} - {name}'
  const sep = shape.separator === ' ' ? '' : ` ${shape.separator}`
  return tagsAfter ? `{id}${sep} {name} {tags}` : `{tags} {id}${sep} {name}`
}

/** Logins in a .ts, .js or .json file: role: { username...: ..., password: ... }. Returns roles only. */
function rolesInLoginObjects(text) {
  const out = new Set()
  for (const m of String(text).matchAll(/(['"]?)([A-Za-z][\w -]{0,39})\1\s*:\s*\{([^{}]{1,600})\}/g)) {
    const role = m[2].trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
    if (!ROLE.test(role)) continue
    if (/\b(user(name|Name|Id|_id)?|email|login(Id)?)\b\s*['"]?\s*:/.test(m[3]) && /\b(password|passwd|pass|pwd)\b\s*['"]?\s*:/.test(m[3])) out.add(role)
  }
  return [...out]
}

/** Logins in a .env file: <ROLE>_USERNAME and <ROLE>_PASSWORD. Returns roles only. */
function rolesInEnv(text) {
  const keys = new Set()
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/)
    if (m) keys.add(m[1])
  }
  const out = []
  for (const k of keys) {
    const pm = k.match(/^(.+?)_(PASSWORD|PASSWD|PASS|PWD)$/)
    if (!pm) continue
    const role = pm[1].toLowerCase()
    if (ROLE.test(role) && !NOT_USERS.has(role) && ['USERNAME', 'USER', 'EMAIL', 'LOGIN', 'USER_ID'].some((s) => keys.has(`${pm[1]}_${s}`))) out.push(role)
  }
  return out
}

/** Candidate login files: [{ file, type, roles }] with the most roles first. Values are never returned. */
function loginFiles(root) {
  const out = []
  for (const f of walk(root, (x) => LOGIN_FILE.test(path.basename(x)) && !/example|sample|template|\.d\.ts$/i.test(path.basename(x)), 3000)) {
    const rel = posix(path.relative(root, f))
    const text = readSmall(f, 200000)
    const env = /(^|\/)\.env(\.[\w-]+)?$/.test(rel)
    const roles = env ? rolesInEnv(text) : rolesInLoginObjects(text)
    if (roles.length) out.push({ file: rel, type: env ? 'env' : 'team-module', roles })
  }
  for (const f of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    if (/^\.env(\.[\w-]+)?$/.test(f) && !/example|sample|template/i.test(f)) {
      const roles = rolesInEnv(readSmall(path.join(root, f)))
      if (roles.length && !out.some((o) => o.file === f)) out.push({ file: f, type: 'env', roles })
    }
  }
  return out.sort((a, b) => b.roles.length - a.roles.length || (a.type === 'env') - (b.type === 'env'))
}

/** Exported login helpers: [{ file, name, params, uses }]. */
function loginHelpers(root, files) {
  const helpers = []
  for (const f of files) {
    const text = readSmall(f)
    // Parameters up to the closing bracket of the list (types may hold brackets of their own).
    for (const m of text.matchAll(/export\s+(?:async\s+)?function\s+(\w*(?:log|sign)\s*-?in\w*)\s*\(((?:[^()]|\([^()]*\))*)\)|export\s+const\s+(\w*(?:[Ll]og|[Ss]ign)[Ii]n\w*)\s*=\s*(?:async\s*)?\(((?:[^()]|\([^()]*\))*)\)/gi)) {
      const name = m[1] || m[3]
      helpers.push({ file: posix(path.relative(root, f)), name, params: (m[2] || m[4] || '').replace(/\s+/g, ' ').trim(), uses: 0 })
    }
  }
  return helpers
}

/** All facts about one project folder. */
function scanProject(root) {
  const facts = { root: posix(path.resolve(root)), scannedAt: new Date().toISOString(), notes: [] }
  const pkgText = readSmall(path.join(root, 'package.json'))
  let pkg = null
  try {
    pkg = pkgText ? JSON.parse(pkgText) : null
  } catch {
    facts.notes.push('package.json is not valid JSON')
  }
  const deps = { ...(pkg && pkg.dependencies), ...(pkg && pkg.devDependencies) }
  facts.package = pkg ? { name: pkg.name || '', type: pkg.type || 'commonjs', scripts: pkg.scripts || {}, playwright: deps['@playwright/test'] || '', typescript: deps.typescript || '' } : null
  try {
    facts.playwrightInstalled = JSON.parse(fs.readFileSync(require.resolve('@playwright/test/package.json', { paths: [root] }), 'utf8')).version
  } catch {
    facts.playwrightInstalled = ''
  }
  facts.otherFrameworks = ['cypress', 'webdriverio', '@wdio/cli', 'selenium-webdriver', 'nightwatch', 'testcafe', 'puppeteer'].filter((d) => deps[d] || fs.existsSync(path.join(root, `${d}.config.js`)) || fs.existsSync(path.join(root, `${d}.config.ts`)))
  facts.tsconfig = fs.existsSync(path.join(root, 'tsconfig.json'))
  facts.playwrightConfig = readPlaywrightConfig(root)

  // Spec files: from the team's testDir, else anywhere.
  const specRe = /\.(spec|test)\.[cm]?[jt]sx?$/
  const allSpecs = walk(root, (f) => specRe.test(f)).map((f) => posix(path.relative(root, f)))
  const pwSpecs = allSpecs.filter((f) => /@playwright\/test/.test(readSmall(path.join(root, f))))
  facts.specs = { playwright: pwSpecs.length, other: allSpecs.length - pwSpecs.length, sample: pwSpecs.slice(0, 15) }
  const dirs = new Map()
  for (const f of pwSpecs) count(dirs, f.split('/')[0])
  facts.testDirCandidates = top(dirs, 5).map(([d, n]) => ({ dir: d, specs: n }))
  facts.specGlob = pwSpecs.length && pwSpecs.every((f) => /\.test\./.test(f)) ? '**/*.test.ts' : pwSpecs.some((f) => /\.test\./.test(f)) ? '**/*.{spec,test}.ts' : '**/*.spec.ts'

  // Titles, IDs and tags.
  const titles = []
  const tags = new Map()
  let tagsAfter = 0
  for (const f of pwSpecs) {
    const text = readSmall(path.join(root, f))
    for (const m of text.matchAll(/\btest(?:\.(?:only|skip|fixme|fail))?\(\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g)) {
      titles.push(m[2])
      for (const t of m[2].match(/(?:^|\s)@[\w-]+/g) || []) count(tags, t.trim())
      if (/\S\s+@[\w-]+\s*$/.test(m[2])) tagsAfter++
    }
  }
  facts.tests = titles.length
  facts.titleSample = titles.slice(0, 12)
  facts.tcIdShapes = idShapes(titles)
  facts.titleFormat = titleFormatFor(facts.tcIdShapes[0], tagsAfter > titles.length / 2)
  facts.tags = top(tags, 20).map(([t, n]) => ({ tag: t, count: n }))

  // Code layout: page objects, fixtures, data, login helpers and logins.
  const code = walk(root, (f) => /\.[cm]?[jt]s$/.test(f) && !specRe.test(f) && !/\.d\.ts$/.test(f), 4000)
  const pageDirs = new Map()
  for (const f of code) {
    const rel = posix(path.relative(root, f))
    if (/(^|\/)(pages?|page-?objects?|pom|screens?)(\/|$)/i.test(rel) || /Page\.[cm]?[jt]s$/.test(rel)) count(pageDirs, path.posix.dirname(rel))
  }
  facts.pageObjectDirs = top(pageDirs, 5).map(([d, n]) => ({ dir: d, files: n }))
  facts.dataDirs = ['data', 'test-data', 'testdata', 'fixtures', 'e2e/data', 'e2e/fixtures', 'tests/data'].filter((d) => fs.existsSync(path.join(root, d)))
  const helpers = loginHelpers(root, code)
  const helperUse = new Map()
  const roleUse = new Map()
  for (const f of pwSpecs) {
    const text = readSmall(path.join(root, f))
    for (const h of helpers) if (new RegExp(`\\b${h.name}\\s*\\(`).test(text)) count(helperUse, `${h.file}#${h.name}`)
    for (const m of text.matchAll(/\b\w*(?:[Ll]og|[Ss]ign)[Ii]n\w*\s*\([^)]*?['"`]([a-z][a-z0-9_]{2,39})['"`]/g)) if (!ARIA_ROLES.has(m[1])) count(roleUse, m[1])
  }
  facts.loginHelpers = helpers.map((h) => ({ ...h, uses: helperUse.get(`${h.file}#${h.name}`) || 0 })).sort((a, b) => b.uses - a.uses).slice(0, 6)
  facts.rolesInTests = top(roleUse, 12).map(([r, n]) => ({ role: r, uses: n }))
  facts.loginFiles = loginFiles(root).slice(0, 6)

  // URLs.
  const urls = []
  if (facts.playwrightConfig && facts.playwrightConfig.baseURL) urls.push({ url: facts.playwrightConfig.baseURL.replace(/\/$/, ''), from: `${facts.playwrightConfig.file} (baseURL)` })
  for (const f of ['.env', '.env.qa', '.env.test', '.env.uat', '.env.example']) {
    for (const m of readSmall(path.join(root, f)).matchAll(/^\s*([A-Z_]*(?:URL|HOST))\s*=\s*["']?(https?:\/\/[^\s"']+)/gim)) urls.push({ url: m[2].replace(/\/$/, ''), from: `${f} (${m[1]})` })
  }
  for (const f of code.filter((x) => /config|env|constants?|settings/i.test(path.basename(x))).slice(0, 60)) {
    for (const m of readSmall(f).matchAll(/(qa|uat|test|staging|sit)\s*:\s*[^'"`\n]*['"`](https?:\/\/[^'"`\s]+)['"`]/gi)) urls.push({ url: m[2].replace(/\/$/, ''), from: `${posix(path.relative(root, f))} (${m[1]})` })
  }
  // A README often names the test address.
  for (const m of readSmall(path.join(root, 'README.md')).matchAll(/^.*\b(qa|uat|test|staging|sit)\b.*?(https?:\/\/[^\s)"'`<>]+)/gim)) urls.push({ url: m[2].replace(/[.,;]$/, '').replace(/\/$/, ''), from: 'README.md' })
  facts.urlCandidates = urls.filter((u, i) => urls.findIndex((x) => x.url === u.url) === i).slice(0, 8)

  // CI and the team's own test scripts.
  const wf = path.join(root, '.github', 'workflows')
  facts.ciWorkflows = fs.existsSync(wf) ? fs.readdirSync(wf).filter((f) => /\.ya?ml$/.test(f) && /playwright/i.test(readSmall(path.join(wf, f)))) : []
  facts.teamTestScripts = Object.entries((pkg && pkg.scripts) || {}).filter(([k, v]) => !k.startsWith('qa:') && /\b(playwright(\.cmd)?\s+test|cypress|wdio|jest|vitest)\b/.test(String(v))).map(([k]) => k)

  // Git.
  const g = spawnSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true })
  facts.gitRoot = g.status === 0 ? posix(g.stdout.trim()) : ''

  // The proposal: existing when Playwright specs exist.
  const cfg = facts.playwrightConfig
  facts.proposal = {
    kind: pwSpecs.length ? 'existing' : 'new',
    testDir: (cfg && cfg.testDir && cfg.testDir.replace(/^\.\//, '').replace(/\/$/, '')) || (facts.testDirCandidates[0] && facts.testDirCandidates[0].dir) || (facts.otherFrameworks.length ? 'e2e' : 'tests'),
    tcIdRegex: facts.tcIdShapes[0] ? facts.tcIdShapes[0].regex : 'TC_[A-Z0-9_]+',
    titleFormat: facts.titleFormat,
    loginStyle: cfg && cfg.storageState && cfg.setupProjects.length ? 'storage-state' : facts.loginHelpers[0] && facts.loginHelpers[0].uses ? 'team-helper' : 'form',
  }
  return facts
}

module.exports = { scanProject, idShapes, titleFormatFor, rolesInLoginObjects, rolesInEnv, loginFiles, readPlaywrightConfig, walk }
