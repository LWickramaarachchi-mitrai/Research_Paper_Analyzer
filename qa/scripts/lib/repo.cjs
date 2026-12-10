'use strict'
/** Shared paths and repo scanning for the QA harness scripts. All project facts come from lib/config.cjs. */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { ROOT, config, tcIdPattern, roleAliases } = require('./config.cjs')

const { project } = config()
const at = (p) => path.join(ROOT, ...String(p).split('/'))

/** Resolve a package file from the harness root (works with hoisted node_modules too). */
function packageFile(request, fallback) {
  try {
    return require.resolve(request, { paths: [ROOT] })
  } catch {
    return path.join(ROOT, 'node_modules', ...fallback)
  }
}

const P = {
  root: ROOT,
  map: at('qa/scenarios/scenario-map.csv'),
  sheetMap: at('qa/scenarios/sheet-map.json'),
  sources: at('qa/scenarios/source'),
  areas: at('qa/knowledge/areas.csv'),
  knowledge: at('qa/knowledge'),
  qaConfig: at('qa/config/qa.json'),
  projectConfig: at('qa/config/project.json'),
  templates: at('qa/templates'),
  state: at('qa/state'),
  setupState: at('qa/state/setup'),
  history: at('qa/state/history.jsonl'),
  secrets: at('qa/secrets'),
  testCaseDocs: at(project.folders.testCaseDocs),
  defects: at(project.folders.defects),
  tests: at(project.playwright.testDir),
  seeds: at(project.playwright.seedsDir),
  runArtifacts: at(project.folders.evidence),
  playwrightCli: packageFile('@playwright/test/cli.js', ['@playwright', 'test', 'cli.js']),
  tscCli: packageFile('typescript/bin/tsc', ['typescript', 'bin', 'tsc']),
}

const toPosix = (p) => p.split(path.sep).join('/')
const rel = (p) => toPosix(path.relative(ROOT, p))

function walk(dir, accept) {
  if (!fs.existsSync(dir)) return []
  const out = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      out.push(...walk(full, accept))
    } else if (!accept || accept(full)) {
      out.push(full)
    }
  }
  return out
}

/** A simple glob (**, *, ?, {a,b}) as a pattern for a posix path. */
function globToRegExp(glob) {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*') {
      re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*'
      i += glob[i + 2] === '/' ? 2 : 1
    } else if (c === '*') re += '[^/]*'
    else if (c === '?') re += '[^/]'
    else if (c === '{') {
      const end = glob.indexOf('}', i)
      re += `(?:${glob.slice(i + 1, end).split(',').map((s) => s.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|')})`
      i = end
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`)
}

/** True when a file is a spec, by the project's spec glob (relative to the test folder). */
function isSpecFile(file, dir = P.tests) {
  return globToRegExp(project.playwright.specGlob).test(toPosix(path.relative(dir, file)))
}

/**
 * Blank out block comments and whole-line // comments, keeping line numbers.
 * Inline trailing comments are kept on purpose: XPath strings like '//th//span' contain "//".
 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/^[ \t]*\/\/.*$/gm, '')
}

const TITLE_RE = /\btest(?:\.(only|skip|fixme|fail))?\(\s*(['"`])((?:(?!\2)[^\\]|\\.)*)\2/g
const TAG_OPTION_RE = /^\s*,\s*\{[^}]*?\btag\s*:\s*(\[[^\]]*\]|['"][^'"]*['"])/

/** Parse one test title: the TC ID (by the project's pattern), the @tags, and the plain name. */
function parseTitle(title, optionTags = []) {
  const m = String(title).match(tcIdPattern())
  const tcId = m ? m[1] : null
  const tags = [...new Set([...(String(title).match(/(?:^|\s)@[\w-]+/g) || []).map((t) => t.trim()), ...optionTags])].filter((t) => !tcId || t !== `@${tcId}`)
  let name = String(title)
  if (tcId) name = name.replace(new RegExp(`@?${tcId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), ' ')
  name = name.replace(/(?:^|\s)@[\w-]+/g, ' ').replace(/^[\s\-–—|:]+|[\s\-–—|:]+$/g, '').replace(/\s+/g, ' ').trim()
  return { tcId, tags, name }
}

/** Every test declared in spec files: [{file, tcId, title, tags, name, modifier, line}]. */
function scanSpecs(dir = P.tests) {
  const out = []
  for (const file of walk(dir, (f) => isSpecFile(f, dir))) {
    const src = stripComments(fs.readFileSync(file, 'utf8'))
    for (const m of src.matchAll(TITLE_RE)) {
      if (/\b(describe|step)\s*$/.test(src.slice(Math.max(0, m.index - 12), m.index))) continue
      const title = m[3]
      const after = src.slice(m.index + m[0].length, m.index + m[0].length + 300)
      const opt = after.match(TAG_OPTION_RE)
      const optionTags = opt ? (opt[1].match(/@[\w-]+/g) || []) : []
      const line = src.slice(0, m.index).split('\n').length
      out.push({ file: rel(file), title, modifier: m[1] || '', line, ...parseTitle(title, optionTags) })
    }
  }
  return out
}

/** The role aliases a spec logs in as, in order (from quoted aliases in the file). */
function rolesInFile(file) {
  const aliases = roleAliases()
  if (!aliases.length) return []
  const re = new RegExp(`['"](${[...aliases].sort((a, b) => b.length - a.length).join('|')})['"]`, 'g')
  const src = stripComments(fs.readFileSync(path.join(ROOT, file), 'utf8'))
  return [...src.matchAll(re)].map((m) => m[1])
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

/** Environment for child tools that must never stop to ask a question (no pagers, no prompts). */
const QUIET_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_PAGER: 'cat',
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  NO_COLOR: '1',
}

function git(args, opts = {}) {
  try {
    return execFileSync('git', ['--no-pager', '-C', ROOT, ...args], {
      stdio: ['ignore', 'pipe', 'ignore'],
      env: QUIET_ENV,
      timeout: 20000,
      windowsHide: true,
      ...opts,
    }).toString('utf8')
  } catch {
    return null
  }
}

/** Write a file, turning Windows "file is open in Excel" errors into a clear message. */
function writeFileFriendly(file, write) {
  try {
    write()
    return true
  } catch (error) {
    if (['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) {
      console.error(`Could not write ${rel(file)}: it is open in another program (Excel?). Close it and run the command again.`)
      return false
    }
    throw error
  }
}

/** Front-matter of a Markdown file as a flat {key: value} object (simple YAML: key: value lines). */
function readFrontMatter(text) {
  const m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!m) return {}
  const out = {}
  for (const line of m[1].split(/\r?\n/)) {
    // A quoted value may hold "#" and escaped quotes; an unquoted one ends at a "# comment".
    const kv = line.match(/^([A-Za-z0-9_]+):\s*(".*"|[^#]*?)\s*(?:#.*)?$/)
    if (!kv) continue
    let value = kv[2]
    if (/^".*"$/.test(value)) {
      try {
        value = JSON.parse(value)
      } catch {
        value = value.slice(1, -1)
      }
    }
    out[kv[1]] = value
  }
  return out
}

function slug(text, max = 60) {
  return String(text)
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '')
}

/** Extra Playwright arguments: the harness wrapper config, when the project has one. */
function configArgs(root = ROOT) {
  const wrapper = project.playwright.wrapperConfig
  return wrapper && fs.existsSync(path.join(root, wrapper)) ? ['--config', wrapper] : []
}

/** True when target is inside folder (after resolving symlinks where they exist). */
function isInside(folder, target) {
  const real = (p) => {
    let probe = path.resolve(p)
    const tail = []
    while (!fs.existsSync(probe) && path.dirname(probe) !== probe) {
      tail.unshift(path.basename(probe))
      probe = path.dirname(probe)
    }
    return path.join(fs.realpathSync(probe), ...tail)
  }
  const r = path.relative(real(folder), real(target))
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r))
}

module.exports = {
  ROOT,
  P,
  rel,
  toPosix,
  walk,
  globToRegExp,
  isSpecFile,
  stripComments,
  parseTitle,
  scanSpecs,
  rolesInFile,
  readJson,
  git,
  readFrontMatter,
  slug,
  QUIET_ENV,
  writeFileFriendly,
  configArgs,
  isInside,
}
