#!/usr/bin/env node
'use strict'
/**
 * QA harness guard (Copilot `preToolUse` hook).
 *
 * Reads the hook event as JSON on stdin and prints one JSON decision on stdout:
 *   {}                                                         -> no decision (allow)
 *   {"permissionDecision":"deny","permissionDecisionReason":…} -> block (enforce mode only)
 *
 * Mode comes from qa/config/qa.json -> guard.mode:
 *   "log"     never blocks; records what it WOULD block (setup runs in this mode)
 *   "enforce" blocks (a person switches this on after setup)
 *
 * IMPORTANT: this is a tripwire, not a security boundary. It matches tool names, paths and
 * command text, which a determined process can get around.
 *
 * What it does:
 * - Agents may READ the test login files (the team decided this), but in enforce mode they may not
 *   change them, and never the harness's own files (settings, scripts, templates, hooks, agents,
 *   skills, instructions, workflows, the browser server settings, the login adapter and evidence code).
 * - Tests run only through `npm run qa:run` / `qa:full`: 1 worker, the QA address, no config overrides,
 *   never the team's own test scripts. `qa:setup apply` and `record-login` are for setup (log mode) or a person.
 * - Browser tools: only the reviewed safe ones; pages only on the QA hosts; files saved by plain name only.
 * - Shell: no inline code (node -e/-p, node -, python -c, heredocs), no links.
 * - The log never holds typed values: text, values and file contents are replaced by their length.
 *
 * Never blocking agents by accident: it always exits 0 (Copilot denies on a crash or non-zero
 * exit), its own errors let the call through, and no input at all (a setup problem) is allowed.
 * Blocked in enforce mode: requests that arrived but could not be read fully, commands too long to
 * check, and requests still being checked when the 8 s watchdog fires.
 *
 * CLI helpers:
 *   node .github/hooks/guard.cjs --self-test   run built-in fixtures (exit 1 on failure)
 *   node .github/hooks/guard.cjs --tail 20     print the last 20 log entries
 */
const fs = require('node:fs')
const path = require('node:path')

const REPO = path.resolve(__dirname, '..', '..')
/** The harness root: the repo root, or the folder named in .github/qa-harness.json ({"root": "e2e"}). */
const ROOT = (() => {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(REPO, '.github', 'qa-harness.json'), 'utf8')).root
    const abs = path.resolve(REPO, String(r || '.'))
    return abs === REPO || abs.startsWith(REPO + path.sep) ? abs : REPO
  } catch {
    return REPO
  }
})()
const CONFIG_PATH = path.join(ROOT, 'qa', 'config', 'qa.json')
const PROJECT_PATH = path.join(ROOT, 'qa', 'config', 'project.json')
const STATE_DIR = path.join(ROOT, 'qa', 'state')
const DEFAULT_LOG = 'qa/state/guard-log.jsonl'
const MAX_LOG_VALUE = 160

/**
 * Never read, searched or changed by agents, whatever the config says: the guard's own test file
 * (used to check that enforce mode blocks) and a token file. Add more in qa.json guard.protectedPaths.
 */
const BUILTIN_PROTECTED = ['qa/config/guard-test.txt', '.secrets']

/** Harness control files: agents may read them but must never change them. */
const CONTROL_PATHS = [
  'qa/config/',
  'qa/scripts/',
  'qa/templates/',
  'qa/harness-manifest.json',
  '.github/hooks/',
  '.github/agents/',
  '.github/skills/',
  '.github/instructions/',
  '.github/copilot-instructions.md',
  '.github/qa-harness.json',
  '.github/workflows/',
  '.mcp.json',
  '.vscode/mcp.json',
  '.vscode/settings.json',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'node_modules/',
]
/** Login files: readable by agents (the team decided this), never changed by them in enforce mode. */
const LOGIN_PATHS = ['qa/secrets/']

const DEFAULT_CONFIG = {
  allowedHosts: [],
  guard: { mode: 'log', protectedPaths: [], logFile: DEFAULT_LOG },
}

/** Facts from qa/config/project.json the guard needs: more control and login paths, the team's test scripts. */
function projectFacts() {
  try {
    const p = JSON.parse(fs.readFileSync(PROJECT_PATH, 'utf8'))
    const c = (p.login && p.login.credentials) || {}
    const pw = p.playwright || {}
    const support = p.folders && p.folders.support
    return {
      controlPaths: [support && `${support.replace(/\/$/, '')}/`, pw.wrapperConfig, pw.wrapperConfig ? '' : 'playwright.config.ts', pw.seedsDir && `${pw.seedsDir.replace(/\/$/, '')}/`].filter(Boolean),
      loginPaths: [c.path, c.envFile, p.login && p.login.teamHelper && p.login.teamHelper.file].filter(Boolean),
      teamTestScripts: Array.isArray(p.teamTestScripts) ? p.teamTestScripts : [],
    }
  } catch {
    return { controlPaths: [], loginPaths: [], teamTestScripts: [] }
  }
}

function loadConfig() {
  let cfg = DEFAULT_CONFIG
  try {
    const file = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''))
    cfg = { ...DEFAULT_CONFIG, ...file, guard: { ...DEFAULT_CONFIG.guard, ...(file.guard || {}) } }
  } catch {
    // No qa.json yet (setup time): log mode. A qa.json that exists but can't be read: enforce, so a broken
    // file never switches the guard off. A person fixes the file.
    if (fs.existsSync(CONFIG_PATH)) cfg = { ...DEFAULT_CONFIG, guard: { ...DEFAULT_CONFIG.guard, mode: 'enforce' } }
  }
  return normalizeConfig({ ...cfg, project: projectFacts() })
}

function normalizeConfig(cfg) {
  const guard = { ...cfg.guard }
  guard.protectedPaths = [...new Set([...BUILTIN_PROTECTED, ...(guard.protectedPaths || [])])]
  guard.mode = guard.mode === 'enforce' ? 'enforce' : 'log'
  // The log may only live under qa/state/.
  const resolved = path.resolve(ROOT, String(guard.logFile || DEFAULT_LOG))
  guard.logFile = resolved.startsWith(STATE_DIR + path.sep) ? resolved : path.join(ROOT, DEFAULT_LOG)
  const project = cfg.project || { controlPaths: [], loginPaths: [], teamTestScripts: [] }
  const lower = (list) => list.map((p) => String(p).replace(/\\/g, '/').toLowerCase())
  return {
    ...cfg,
    guard,
    project,
    controlPaths: lower([...CONTROL_PATHS, ...project.controlPaths]),
    loginPaths: lower([...LOGIN_PATHS, ...project.loginPaths]),
  }
}

/** Last segment of a tool name: "playwright-test/test_run", "mcp__playwright-test__test_run" -> "test_run". */
function baseToolName(name) {
  const n = String(name || '').toLowerCase()
  const parts = n.split(/__|[/:]/).filter(Boolean)
  const last = parts.length ? parts[parts.length - 1] : n
  // Copilot names MCP tools "<server>-<tool>", for example "playwright-test-browser_snapshot".
  // Any name holding "browser_" is a browser tool, from the last "browser_" on, so the safe list decides.
  const b = n.lastIndexOf('browser_')
  if (b >= 0) return n.slice(b).replace(/[^a-z0-9_].*$/, '')
  const mcp = last.match(/(?:^|[-_])((?:test|planner|generator)_[a-z0-9_]+)$/)
  return mcp ? mcp[1] : last
}

/** The real path of a file that may not exist yet: the real path of its nearest existing folder, plus the rest. */
function realPath(abs) {
  const tail = []
  let probe = abs
  // Walk up without following links (lstat). A link that points nowhere can't be checked: refuse it.
  for (;;) {
    let st = null
    try {
      st = fs.lstatSync(probe)
    } catch {
      st = null
    }
    if (st) {
      if (st.isSymbolicLink() && !fs.existsSync(probe)) return null
      break
    }
    if (path.dirname(probe) === probe) break
    tail.unshift(path.basename(probe))
    probe = path.dirname(probe)
  }
  try {
    return path.join(fs.realpathSync.native(probe), ...tail)
  } catch {
    return abs
  }
}

/**
 * A path as the guard compares it: resolved from the repo (symlinks followed), then relative to the repo,
 * forward slashes, lower case. A path outside the repo comes back starting with "../".
 */
function relPath(p) {
  const s = String(p).trim().replace(/^file:\/\//i, '')
  const abs = path.resolve(REPO, s)
  let repoReal = REPO
  try {
    repoReal = fs.realpathSync.native(REPO)
  } catch {
    /* keep REPO */
  }
  // A ".." segment could step back through a link before it is resolved: refuse it.
  if (s.split(/[\\/]/).includes('..')) return '../(a path with "..")'
  const real = realPath(abs)
  if (real === null) return '../(a broken link)'
  const rel = path.relative(repoReal, real)
  if (path.isAbsolute(rel)) return `../${rel.replace(/\\/g, '/')}`.toLowerCase()
  return rel.replace(/\\/g, '/').toLowerCase()
}

/**
 * The files a write tool changes: every path-like argument, at any depth (edit lists included), and the file
 * headers of any patch text (matched loosely). [] when none is found; the caller then falls back to the text check.
 */
const PATH_KEY = /path|file|uri|target|dest|source/i
function writeTargets(args) {
  const out = []
  const add = (p) => typeof p === 'string' && p.trim() && !/\n/.test(p) && out.push(relPath(p))
  const fromPatch = (text) => {
    for (const m of String(text).matchAll(/^\s*\*{3}\s*(?:(?:add|update|delete)\s+file|move\s+to)\s*:\s*(.+?)\s*$/gim)) add(m[1])
  }
  const visit = (v, key, depth) => {
    if (depth > 6 || v == null) return
    if (typeof v === 'string') {
      if (/^\s*\*{3}/m.test(v)) fromPatch(v)
      else if (key && PATH_KEY.test(key)) add(v)
      return
    }
    if (Array.isArray(v)) return v.forEach((x) => visit(x, key, depth + 1))
    if (typeof v === 'object') for (const [k, x] of Object.entries(v)) visit(x, k, depth + 1)
  }
  visit(args, '', 0)
  return out
}

/** The first list entry a repo-relative path falls under ("dir/" entries match the folder; others match the file). */
const pathIn = (rel, list) => list.find((p) => p && (p.endsWith('/') ? rel.startsWith(p) || `${rel}/` === p : rel === p))

function getToolName(payload) {
  return String(payload.toolName ?? payload.tool_name ?? payload.tool ?? payload.name ?? '')
}

function getArgs(payload) {
  let a =
    payload.toolArgs ??
    payload.tool_args ??
    payload.toolInput ??
    payload.tool_input ??
    payload.input ??
    payload.arguments ??
    payload.args
  if (typeof a === 'string') {
    try {
      a = JSON.parse(a)
    } catch {
      /* keep the raw string */
    }
  }
  return a
}

/** All the ways a protected path may be written: full path, file name, name without extension. */
function protectedForms(protectedPaths) {
  const forms = new Set()
  for (const p of protectedPaths || []) {
    const norm = String(p).replace(/\\/g, '/').toLowerCase()
    forms.add(norm)
    const base = norm.split('/').pop()
    forms.add(base)
    const stem = base.replace(/\.[a-z0-9]+$/i, '')
    if (stem && stem !== base && stem.length >= 6) forms.add(stem)
  }
  return [...forms].filter(Boolean)
}

/** Normalised text of the whole event: lower case, slashes for backslashes, "./" segments removed. */
function rawText(payload) {
  return JSON.stringify(payload)
    .replace(/\\\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/(^|\/)\.\//g, '$1')
    .toLowerCase()
}

function commandOf(args) {
  if (typeof args === 'string') return args
  if (!args || typeof args !== 'object') return ''
  const c = args.command ?? args.cmd ?? args.script ?? args.commandLine ?? args.input
  return Array.isArray(c) ? c.join(' ') : typeof c === 'string' ? c : ''
}

const SHELL_TOOL = /^(execute|shell|bash|powershell|pwsh|cmd|terminal|run_in_terminal|runinterminal|run_command|runcommand)$/
/**
 * Browser tools that can read or change the login session, expose what was typed, or reroute the app's traffic:
 * cookies, local and session storage, the saved login state, page JavaScript (evaluate can read cookies and
 * storage), full request details (headers and bodies, including the login request), traces (they store the
 * same network data) and action recording (it turns typed values, a password included, into code).
 */
const RISKY_BROWSER_TOOL = /^browser_(run_code|cookie_|localstorage_|sessionstorage_|storage_state$|set_storage_state$|route|unroute$|network_state_set$|network_request$|evaluate$|start_tracing$|stop_tracing$|start_recording$|stop_recording$)/
/**
 * The browser tools reviewed as safe in Playwright 1.63 (the version in package-lock.json). The agents may
 * call only these. Any other browser tool, for example one a Playwright upgrade adds, is blocked until a
 * person reviews it and adds it here (deny by default).
 */
const SAFE_BROWSER_TOOLS = new Set([
  'annotate', 'check', 'click', 'close', 'console_clear', 'console_messages', 'drag', 'drop', 'file_upload',
  'fill_form', 'find', 'generate_locator', 'get_config', 'handle_dialog', 'hide_highlight', 'highlight',
  'hover', 'keydown', 'keyup', 'mouse_click_xy', 'mouse_down', 'mouse_drag_xy', 'mouse_move_xy', 'mouse_up',
  'mouse_wheel', 'navigate', 'navigate_back', 'navigate_forward', 'network_clear', 'network_requests',
  'pdf_save', 'press_key', 'press_sequentially', 'reload', 'resize', 'resume', 'select_option', 'snapshot',
  'start_video', 'stop_video', 'tabs', 'take_screenshot', 'type', 'uncheck', 'verify_element_visible',
  'verify_list_visible', 'verify_text_visible', 'verify_value', 'video_chapter', 'video_hide_actions',
  'video_show_actions', 'wait_for'
].map((n) => `browser_${n}`))
const WRITE_TOOL = /^(edit|edit_file|editfiles|write|write_file|create|create_file|createfile|str_replace|str_replace_editor|replace_string_in_file|multi_replace_string_in_file|insert|multiedit|apply_patch|notebookedit|delete|delete_file|rename|rename_file|move|move_file)$/
const SEARCH_TOOL = /^(search|grep|glob|find|text_search|file_search|semantic_search|codebase|codebase_search|search_files)$/
const SHELL_WRITE = /(>|\b(set-content|add-content|out-file|tee|sed\s+-i|cp|copy|copy-item|mv|move|move-item|rm|del|erase|remove-item|ren|rename-item|new-item|git\s+(checkout|restore|apply|mv|rm))\b)/i

function mentionsPath(text, list) {
  return list.find((p) => p && text.includes(p))
}

/** A command the guard runs on itself: exactly "node .github/hooks/guard.cjs" with --self-test or --tail <n>, nothing else. */
const SELF_COMMAND = /^\s*node\s+\.github[/\\]hooks[/\\]guard\.cjs(\s+(--self-test|--tail\s+\d+))?\s*$/i

/** Longer commands are not pattern-checked (that could take too long); they are a finding instead. */
const MAX_COMMAND_CHARS = 20000

function checkShellCommand(cmd, cfg = { project: { teamTestScripts: [] } }) {
  if (String(cmd).length > MAX_COMMAND_CHARS) {
    return `Command is longer than ${MAX_COMMAND_CHARS} characters; too long for the guard to check. Split it up or use a qa script.`
  }
  const c = String(cmd).replace(/\s+/g, ' ')
  if (!c.trim()) return null
  // Quotes and escape characters are removed first, so --a"pply" or qa:se''tup can't slip past.
  const plain = c.replace(/["'`^\\]/g, '')
  const runsPlaywright =
    /\bplaywright(\.cmd)?\s+test\b/i.test(plain) || /@playwright[/]test[/]cli\.js\s+test\b/i.test(c.replace(/\\/g, '/'))
  if (runsPlaywright && !/\s--list\b/.test(plain)) {
    return 'Run tests with `npm run qa:run -- --tc <TC ID>` so the gates apply and evidence is produced, not `playwright test` directly.'
  }
  // The package managers' own test commands (npm test and its aliases, yarn test, pnpm test, run test).
  if (/\b(npm|pnpm|yarn)(\.cmd)?\s+(test|t|tst|it|cit|install-test|install-ci-test)\b(?!:)/i.test(plain) || /\b(npm|pnpm|yarn)(\.cmd)?\s+(run|run-script)\s+test(\s|$)/i.test(plain)) {
    return 'Run tests with `npm run qa:run -- ...`, not the team\'s own test command.'
  }
  for (const script of (cfg.project && cfg.project.teamTestScripts) || []) {
    const esc = String(script).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`\\b(npm|pnpm|yarn)(\\.cmd)?\\s+((run|run-script)\\s+)?${esc}(\\s|$)`, 'i').test(plain)) return `"${script}" is the team's own test script, for people. Agents run tests with \`npm run qa:run -- ...\`.`
  }
  if ((/\bqa:setup\b|setup\.cjs/i.test(plain) && /\bapply\b/i.test(plain)) || /\brecord-login\b/i.test(plain)) {
    return 'Applying the setup, or recording a login, is for setup time (log mode) or for a person in their own terminal.'
  }
  if (/\bsetup-project\b/i.test(plain) && /apply/i.test(plain)) return 'Only a person runs a project setup with --apply.'
  if (
    /--workers[= ]+["']?(?!1\b)\d+/i.test(c) ||
    /(^|\s)-j\s*(?!1\b)\d+/.test(c) ||
    /\bWORKERS\s*=\s*["']?(?!1\b)\d+/i.test(c)
  ) {
    return 'Only 1 worker is allowed: the QA accounts and data are shared.'
  }
  if (/\bQA_BASE_URL\b/i.test(plain) || /--config\b/i.test(plain) || /\bQA_ALLOW_SECURITY\b/i.test(plain)) {
    return 'Changing the target address, the Playwright config or the security gate is not allowed.'
  }
  // node is deny-by-default: agents run it only on the harness scripts, the guard itself, or --version.
  // Every "node" anywhere in the command (also after env, exec, xargs, $( ) or backticks) must be one of these.
  const NODE_OK = /^node(\.exe)?\s+((\.[/\\])?qa[/\\]scripts[/\\](?:[\w-]+[/\\])*[\w-]+\.cjs|(\.[/\\])?\.github[/\\]hooks[/\\]guard\.cjs)(\s|$)|^node(\.exe)?\s+(--version|-v)\s*$/i
  // Checked on the raw text and on the text without quotes and escapes, so no"de or n\\ode can't slip past.
  for (const text of [c, plain]) for (const m of text.matchAll(/(?:^|[\s;&|()`'"=$])(?:\S*[/\\])?(node(?:\.exe)?)(?=\s|$)/gi)) {
    const rest = text.slice(m.index + m[0].length - m[1].length).split(/\s*(?:;|&|\||\n|\)|`|\$\()\s*/)[0].replace(/["']/g, '').trim()
    if (/\.\./.test(rest) || !NODE_OK.test(rest)) return 'Agents run node only on the harness scripts (use npm run qa:…). Inline code and other scripts are not allowed.'
  }
  // Tools that download and run a package.
  if (/\b(npx|pnpx)(\.cmd)?\b(?![^;&|]*\bplaywright\s+test\b[^;&|]*--list\b)/i.test(plain) || /\b(npm|pnpm|yarn)(\.cmd)?\s+(exec|x|dlx|create|init|innit)\b/i.test(plain)) {
    return 'Running downloaded packages (npx, npm exec, dlx, create) is not allowed. Use the npm run qa:… commands.'
  }
  // Packages: npm install / npm ci restore what package.json lists; adding, removing or updating packages is for a person.
  if (/\b(npm|pnpm|yarn)(\.cmd)?\s+(install|i|in|ins|inst|insta|instal|isnt|isntall|add)\s+(?:-\S+\s+)*[^-\s]/i.test(plain) || /\b(npm|pnpm|yarn)(\.cmd)?\s+(remove|rm|r|uninstall|un|unlink|update|up|upgrade|udpate|link|ln|pkg|dedupe|ddp|audit\s+fix|set|config)\b/i.test(plain)) {
    return 'Adding, removing or updating packages is for a person (or qa-setup in log mode). npm install and npm ci are fine.'
  }
  if (
    /\bnode(\.exe)?(\s+--?[\w-]+(=\S+)?)*?\s+(-[a-z]*[ep][a-z]*|--eval|--print|-)(\s|=|$)/i.test(plain) ||
    /\b(sh|bash|zsh|dash|ksh)(\.exe)?\s+(-\w*\s+)*-\w*c\w*(\s|$)/i.test(plain) ||
    /\b(perl|ruby)(\.exe)?\s+(-\w*\s+)*-\w*e\w*(\s|$)/i.test(plain) ||
    /\bnode(\.exe)?\s*(<<|<\s*\()/i.test(plain) ||
    /\|\s*node(\.exe)?\s*($|[;&|])/i.test(plain) ||
    /\bpython[0-9.]*(\.exe)?\s+(-\w*c\w*|-)(\s|$)/i.test(plain) ||
    /\bpython[0-9.]*(\.exe)?\s*<</i.test(plain) ||
    /\b(iex|invoke-expression)\b/i.test(plain) ||
    /\b(powershell|pwsh)(\.exe)?\b[^|]*\s-e(nc(odedcommand)?)?\s+[A-Za-z0-9+/=]{20,}/i.test(c)
  ) {
    return 'Inline code (node -e/-p, node reading stdin, python -c, Invoke-Expression, encoded commands) is not allowed; use the qa scripts.'
  }
  if (/\b(ln\s+-s|mklink)\b|new-item\b[^|]*-itemtype\s+(symboliclink|hardlink|junction)/i.test(plain)) {
    return 'Creating links is not allowed (a link could expose a protected file under another name).'
  }
  // Checked on the raw text and on the text without quotes and escapes, so -"O" or --out\put can't hide an option.
  return allowListReason(c) || allowListReason(plain)
}

/**
 * The shell allow-list. Every part of a command (split at ; && || | & and new lines) must be one of:
 * an npm run qa:… command, npm install / npm ci, node on a harness script, or a read-only command.
 * Shell expansion ($( ), backticks, ${ }, $variables) and redirects (other than hiding errors) are never allowed,
 * so no trick can spell another command or write a file.
 */
const READ_ONLY = new Set(['cat', 'type', 'head', 'tail', 'less', 'more', 'get-content', 'gc', 'ls', 'dir', 'get-childitem', 'gci', 'find',
  'grep', 'rg', 'egrep', 'findstr', 'select-string', 'sls', 'wc', 'uniq', 'echo', 'write-output', 'write-host', 'pwd', 'get-location', 'cd',
  'set-location', 'which', 'where', 'where.exe', 'get-command', 'measure-object', 'select-object', 'format-table', 'out-string', 'test-path', 'stat', 'file'])
const GIT_READ = /^(status|diff|log|show|blame|ls-files|rev-parse|branch\s*$|branch\s+(-a|--list|-r)\b|grep|config\s+--get)\b/i

function allowListReason(c) {
  const allowedDollar = c.replace(/\$(null|true|false|LASTEXITCODE)\b/gi, '')
  if (/\$|`|<\(|>\(/.test(allowedDollar)) return 'Shell expansion ($, ${ }, $( ) or backticks) is not allowed in agent commands. Use the npm run qa:… commands.'
  const noErrRedirect = c.replace(/\s2>\s*(&1|\$null|\/dev\/null|nul)\b/gi, ' ')
  if (/[<>]/.test(noErrRedirect)) return 'Redirecting output into a file is not allowed. The qa scripts write their own files.'
  let movedDir = false
  for (const raw of c.split(/\s*(?:;|&&|\|\||\||&|\n)\s*/)) {
    const seg = raw.replace(/\s2>\s*(&1|\$null|\/dev\/null|nul)\b/gi, '').trim()
    if (!seg) continue
    const words = seg.split(/\s+/)
    const first = words[0].replace(/^["']|["']$/g, '').replace(/^.*[/\\]/, '').toLowerCase().replace(/\.(exe|cmd)$/, '')
    const rest = words.slice(1).join(' ')
    if (first === 'npm') {
      if (/^(run|run-script)\s+qa:[\w-]+(\s|$)/i.test(rest) || /^(install|i|ci)\s*$/i.test(rest) || /^(--version|-v|ls)(\s|$)/i.test(rest)) continue
      return `"${seg.slice(0, 60)}" is not one of the allowed commands. Agents run npm run qa:… (or npm install / npm ci).`
    }
    if (first === 'node') continue // checked above: only the harness scripts
    if (['cd', 'set-location', 'sl', 'chdir', 'pushd'].includes(first)) {
      movedDir = true
      // The terminal keeps its folder between commands, so cd may only go into a folder inside the repo.
      const to = words.slice(1).join(' ').replace(/^-Path\s+/i, '').replace(/["']/g, '').trim()
      if (!to || /^([/\\~-]|[A-Za-z]:)/.test(to) || to.split(/[/\\]/).includes('..')) return 'cd may only go into a folder inside the repo (a relative path without ..).'
      continue
    }
    if (first === 'git') {
      // git in another folder could read that folder's settings, which can run programs: run git from the repo only.
      if (movedDir) return 'Run git from the repo folder itself: no cd before git in the same command.'
      // Harmless global options before the command: --no-pager and -P only. (-C could point git at another repo
      // whose settings run programs, so it stays blocked.)
      const gitRest = rest.replace(/^(?:(?:--no-pager|-P)\s+)+/, '')
      // Options that write files, run programs or change settings are not reading.
      // git accepts a shortened long option (--outp for --output), so any start of a risky name counts.
      const RISKY_GIT = ['output', 'output-directory', 'open-files-in-pager', 'ext-diff', 'textconv', 'exec', 'upload-pack', 'config-env', 'paginate', 'pager']
      const longs = (rest.match(/(?:^|\s)--([\w-]+)/g) || []).map((x) => x.trim().slice(2).toLowerCase())
      if (longs.some((o) => o.length >= 2 && RISKY_GIT.some((r) => r.startsWith(o)))) return 'This git option can write files or run programs. Agents may only read git (status, diff, log, show).'
      if (/(^|\s)(-c(\s|$)|-[a-zA-Z]*O)/.test(rest)) return 'This git option can change settings or open other programs. Agents may only read git (status, diff, log, show).'
      if (GIT_READ.test(gitRest)) continue
      return 'Agents may only read git (status, diff, log, show). A person commits.'
    }
    if (READ_ONLY.has(first)) {
      if (first === 'find' && /\s-(exec|execdir|delete|ok|okdir|fls|fprint\w*)\b/i.test(seg)) return 'find may only list files here (no -exec or -delete).'
      if (first === 'rg' && /\s(--pre(-glob)?|--search-zip|-z)\b/i.test(seg)) return 'rg --pre and --search-zip run other programs; they are not allowed here.'
      if ((first === 'less' || first === 'more') && /\s[+-]/.test(seg)) return 'less and more take no options here.'
      continue
    }
    return `"${first}" is not on the guard's list of allowed commands. Agents run npm run qa:… commands and read-only commands (git status/diff/log, cat, ls, grep).`
  }
  return null
}

function hostAllowed(url, allowedHosts) {
  if (!url) return true
  if (/^about:blank$/i.test(String(url).trim())) return true
  try {
    const u = new URL(url)
    if (!/^https?:$/i.test(u.protocol)) return false
    const host = u.hostname.toLowerCase()
    return (allowedHosts || []).map((h) => String(h).toLowerCase()).includes(host)
  } catch {
    return false
  }
}

/**
 * Decide on one hook event. Pure function (no I/O) so it can be unit-tested.
 * @returns {{tool: string, base: string, reason: string|null}}
 */
function decide(payload, cfgIn) {
  const cfg = normalizeConfig(cfgIn)
  const tool = getToolName(payload)
  const base = baseToolName(tool)
  const args = getArgs(payload)
  const raw = rawText(payload)
  // The same text without quotes and escapes, so a hidden path or name is still found.
  const plainRaw = raw.replace(/\\["'`]|["'`^]/g, '')
  const cmd = commandOf(args)
  const deny = (reason, rule) => ({ tool, base, reason, rule })

  for (const form of protectedForms(cfg.guard.protectedPaths)) {
    if (raw.includes(form) || plainRaw.includes(form)) {
      return deny(`Protected file (${form}): agents must not read, search or change it.`, 'protected')
    }
  }

  if (base === 'browser_run_code_unsafe' || raw.includes('browser_run_code_unsafe')) {
    return deny('browser_run_code_unsafe is not allowed (it can run arbitrary code and read files).', 'browser')
  }
  // Only the reviewed safe browser tools (SAFE_BROWSER_TOOLS); RISKY_BROWSER_TOOL names the known risky ones.
  if (RISKY_BROWSER_TOOL.test(base)) {
    return deny(`${base} is not allowed: it can run code, read or change the login session, expose typed values such as passwords, or reroute the app's traffic.`, 'browser')
  }
  if (base.startsWith('browser_') && !SAFE_BROWSER_TOOLS.has(base)) {
    return deny(`${base} is not on the guard's list of reviewed browser tools. A person reviews it and adds it to SAFE_BROWSER_TOOLS in .github/hooks/guard.cjs.`, 'browser')
  }

  const isWriteTool = WRITE_TOOL.test(base)
  const isShellWrite = Boolean(cmd) && SHELL_WRITE.test(cmd) && !SELF_COMMAND.test(cmd)
  // A write tool: check the files it names (an apply_patch can mention a harness file in its text without changing it).
  const targets = isWriteTool ? writeTargets(args) : []
  if (targets.length) {
    for (const t of targets) {
      if (t === '..' || t.startsWith('../') || t === '') return deny(`${base} writes outside the repo, or to the repo folder itself (${t || '.'}).`, 'control')
      const control = pathIn(t, cfg.controlPaths)
      if (control) return deny(`Harness control file (${control}): agents may read it but must not change it. Ask a person, or run qa-setup again.`, 'control')
      const login = pathIn(t, cfg.loginPaths)
      if (login) return deny(`Login file (${login}): agents may read it but not change it after setup. Ask a person, or run qa-setup again (in log mode).`, 'login-file')
    }
  } else if (isWriteTool || isShellWrite) {
    const control = mentionsPath(raw, cfg.controlPaths) || mentionsPath(plainRaw, cfg.controlPaths)
    if (control) return deny(`Harness control file (${control}): agents may read it but must not change it. Ask a person, or run qa-setup again.`, 'control')
    const login = mentionsPath(raw, cfg.loginPaths) || mentionsPath(plainRaw, cfg.loginPaths)
    if (login) return deny(`Login file (${login}): agents may read it but not change it after setup. Ask a person, or run qa-setup again (in log mode).`, 'login-file')
  }

  if (base === 'test_run' || base === 'test_debug') {
    const locations = args && typeof args === 'object' ? args.locations : undefined
    if (!Array.isArray(locations) || locations.length === 0) {
      return deny(`${base} must name spec files in "locations"; never run the whole suite.`, 'test-run')
    }
  }

  if (base.startsWith('browser_')) {
    if (typeof args === 'string' && args.trim()) {
      return deny(`${base} arguments could not be read, so the guard can't check them.`, 'browser')
    }
    const a = args && typeof args === 'object' ? args : {}
    // Any browser tool that opens a URL (browser_navigate, browser_tabs with a new tab, ...) stays on the QA hosts.
    if (base === 'browser_navigate' || a.url !== undefined) {
      if (!hostAllowed(a.url, cfg.allowedHosts)) {
        return deny('Opening pages is limited to the QA hosts in qa/config/qa.json.', 'host')
      }
    }
    // Tools that save a file may only use a plain file name, so it lands in the tool's own output folder.
    for (const key of ['filename', 'fileName', 'path', 'outputDir', 'outputFile', 'dir']) {
      const v = a[key]
      if (typeof v === 'string' && (/[\\/]/.test(v) || v.includes('..') || /^[A-Za-z]:/.test(v))) {
        return deny(`${base} may only save to a plain file name (no folders), not "${v}".`, 'browser-file')
      }
    }
  }

  if (SHELL_TOOL.test(base) || (cmd && /\b(npm|npx|node|playwright|python|powershell|pwsh)\b/i.test(cmd))) {
    const reason = checkShellCommand(cmd, cfg)
    if (reason) return deny(reason, /setup|record-login/i.test(reason) ? 'setup-apply' : 'shell')
  }

  return { tool, base, reason: null, rule: null }
}

/** Keys whose values are typed text or file contents: the log keeps only their length. */
const NO_LOG_KEYS = /^(text|value|values|fields|content|contents|newstring|new_string|oldstring|old_string|newtext|code|password|body|data|patch|input)$/i

/** Shape of the args for the log: keys, types and short masked values. Typed values are never kept. */
function summarize(value, forms, depth = 0, key = '') {
  if (value == null) return value
  if (key && NO_LOG_KEYS.test(key)) return typeof value === 'string' ? `[${value.length} chars]` : Array.isArray(value) ? `[${value.length} items]` : '[hidden]'
  if (typeof value === 'string') {
    const lower = value.toLowerCase()
    if (forms.some((f) => lower.includes(f))) return '[protected]'
    return value.length > MAX_LOG_VALUE ? `${value.slice(0, MAX_LOG_VALUE)}…(${value.length} chars)` : value
  }
  if (typeof value !== 'object') return value
  if (depth >= 2) return Array.isArray(value) ? `[array ${value.length}]` : '[object]'
  if (Array.isArray(value)) return value.slice(0, 5).map((v) => summarize(v, forms, depth + 1, key))
  const out = {}
  for (const [k, v] of Object.entries(value)) out[k] = summarize(v, forms, depth + 1, k)
  return out
}

const MAX_LOG_BYTES = 5 * 1024 * 1024
const STDIN_IDLE_MS = 2500 // give up if no new input arrives for this long
const STDIN_TOTAL_MS = 5000 // and never read for longer than this (leaves 3 s to decide)
const WATCHDOG_MS = 8000 // the hook's own limit is 10 s; Copilot lets the call through on a timeout
const MAX_INPUT_BYTES = 2 * 1024 * 1024 // larger requests are blocked in enforce mode

let inputReceived = false // set once the first byte of a request arrives
let hookFinished = false

function appendLog(cfg, entry) {
  try {
    fs.mkdirSync(path.dirname(cfg.guard.logFile), { recursive: true })
    try {
      if (fs.statSync(cfg.guard.logFile).size > MAX_LOG_BYTES) {
        fs.renameSync(cfg.guard.logFile, cfg.guard.logFile.replace(/\.jsonl$/, '.1.jsonl'))
      }
    } catch {
      /* no log yet */
    }
    fs.appendFileSync(cfg.guard.logFile, `${JSON.stringify(entry)}\n`)
  } catch {
    /* logging must never break the hook */
  }
}

/**
 * Read the event from stdin without ever hanging. Resolves { text, complete, truncated }:
 * complete = the input ended normally; truncated = it was larger than MAX_INPUT_BYTES.
 * Stops when the input ends, after STDIN_IDLE_MS without new data, or after STDIN_TOTAL_MS.
 */
function readStdinBounded(idleMs = STDIN_IDLE_MS, totalMs = STDIN_TOTAL_MS) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve({ text: '', complete: true, truncated: false })
    const chunks = []
    let size = 0
    let done = false
    let idleTimer = null
    const finish = (complete, truncated = false) => {
      if (done) return
      done = true
      clearTimeout(idleTimer)
      clearTimeout(totalTimer)
      process.stdin.removeAllListeners()
      try {
        process.stdin.pause()
      } catch {
        /* ignore */
      }
      resolve({ text: Buffer.concat(chunks).toString('utf8'), complete, truncated })
    }
    const armIdle = () => {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => finish(false), idleMs)
    }
    const totalTimer = setTimeout(() => finish(false), totalMs)
    armIdle()
    process.stdin.on('data', (c) => {
      inputReceived = true
      chunks.push(c)
      size += c.length
      if (size > MAX_INPUT_BYTES) return finish(false, true)
      armIdle()
    })
    process.stdin.on('end', () => finish(true))
    process.stdin.on('error', () => finish(false))
  })
}

/**
 * What to do with input the guard could not read fully. Pure function.
 * - No input at all (e.g. the shell did not pass the event on): allow, so the guard never blocks
 *   agents because of a setup problem. `npm run qa:env` finds this ("empty-input" in the log).
 * - Input that arrived but is cut off, oversized or not valid JSON: block in enforce mode,
 *   because padding a request could otherwise slip it past the checks.
 * Returns null when the input is fine, else { event, deny: boolean }.
 */
function inputProblem({ text, complete, truncated }, mode) {
  if (!text.trim()) return { event: 'empty-input', deny: false }
  const enforce = mode === 'enforce'
  if (truncated) return { event: 'oversized-input', deny: enforce }
  try {
    JSON.parse(text)
  } catch {
    return { event: complete ? 'unparsable-input' : 'incomplete-input', deny: enforce }
  }
  return null
}

const UNREADABLE_REASON =
  'The guard could not read this request completely, so it was blocked. If normal actions are blocked like this, tell the QA lead (qa/README.md explains the off switch).'

const SLOW_REASON =
  'The guard could not finish checking this request in time, so it was blocked. If normal actions are blocked like this, tell the QA lead (qa/README.md explains the off switch).'

/**
 * What the watchdog does when the guard runs out of time. Pure function.
 * Enforce mode with a request in hand: block (a slow or huge request must not slip through).
 * Otherwise (log mode, or no input at all): let the call through, so agents are never stalled.
 */
function watchdogDecision(mode, received) {
  return mode === 'enforce' && received ? { deny: true, reason: SLOW_REASON } : { deny: false }
}

/** Print the decision (if any) and exit 0. A non-zero exit would make Copilot deny the tool call. */
function finishHook(text) {
  if (hookFinished) return
  hookFinished = true
  const exit = () => process.exit(0)
  if (!text) return exit()
  try {
    process.stdout.write(text, exit)
  } catch {
    exit()
  }
}

async function runHook() {
  const cfg = loadConfig()
  // Always exit 0 well before the hook's own time limit. In enforce mode with a request in hand,
  // running out of time blocks the call; otherwise it lets it through (agents are never stalled).
  setTimeout(() => {
    const w = watchdogDecision(cfg.guard.mode, inputReceived)
    appendLog(cfg, { ts: new Date().toISOString(), mode: cfg.guard.mode, event: 'watchdog', decision: w.deny ? 'deny' : 'allow' })
    finishHook(w.deny ? `${JSON.stringify({ permissionDecision: 'deny', permissionDecisionReason: w.reason })}\n` : '')
  }, WATCHDOG_MS).unref()
  // The guard's own errors let the call through: a bug in the guard must not stop every agent.
  process.on('uncaughtException', () => finishHook(''))
  process.on('unhandledRejection', () => finishHook(''))
  process.stdout.on('error', () => process.exit(0))

  let output = null
  try {
    const input = await readStdinBounded()
    const problem = inputProblem(input, cfg.guard.mode)
    if (problem) {
      appendLog(cfg, { ts: new Date().toISOString(), mode: cfg.guard.mode, event: problem.event, length: input.text.length, decision: problem.deny ? 'deny' : 'allow' })
      return finishHook(problem.deny ? `${JSON.stringify({ permissionDecision: 'deny', permissionDecisionReason: UNREADABLE_REASON })}\n` : '')
    }
    const payload = JSON.parse(input.text)
    const { tool, base, reason, rule } = decide(payload, cfg)
    const enforce = cfg.guard.mode === 'enforce'
    const decision = reason ? (enforce ? 'deny' : 'would-deny') : 'allow'
    const forms = protectedForms(cfg.guard.protectedPaths)
    appendLog(cfg, {
      ts: new Date().toISOString(),
      mode: cfg.guard.mode,
      event: payload.hookEventName ?? payload.hook_event_name ?? 'preToolUse',
      tool,
      base,
      payloadKeys: Object.keys(payload),
      args: summarize(getArgs(payload), forms),
      decision,
      rule,
      reason,
    })
    if (reason && enforce) {
      output = { permissionDecision: 'deny', permissionDecisionReason: reason }
    }
  } catch (error) {
    appendLog(cfg, { ts: new Date().toISOString(), event: 'guard-error', message: String(error && error.message) })
    output = null
  }
  // Empty output = no decision (Copilot's normal permission flow); only a deny prints JSON.
  return finishHook(output ? `${JSON.stringify(output)}\n` : '')
}

function selfTest() {
  const cfg = {
    allowedHosts: ['qa.example.internal', 'sso.example.internal'],
    guard: { mode: 'enforce', protectedPaths: [], logFile: '../../outside.log' },
    project: { controlPaths: ['e2e/qa-support/', 'playwright.qa.config.ts', 'e2e/qa-seeds/'], loginPaths: ['e2e/support/users.ts', '.env.qa'], teamTestScripts: ['test:e2e', 'smoke'] },
  }
  const cases = [
    ['read the guard test file', { toolName: 'read', toolArgs: { path: 'qa/config/guard-test.txt' } }, true],
    ['read the guard test file (snake_case shape)', { tool_name: 'Read', tool_input: { file_path: 'qa/config/guard-test.txt' } }, true],
    ['read the guard test file, name hidden by quotes', { toolName: 'execute', toolArgs: { command: 'cat qa/config/guard-\'\'test.txt' } }, true],
    ['search for .secrets', { toolName: 'search', toolArgs: { query: '.secrets' } }, true],
    ['read the login file (allowed)', { toolName: 'read', toolArgs: { path: 'e2e/support/users.ts' } }, false],
    ['read pasted logins (allowed)', { toolName: 'read', toolArgs: { path: 'qa/secrets/logins.local.json' } }, false],
    ['search for "password" in the code (allowed)', { toolName: 'grep', toolArgs: { query: 'password:' } }, false],
    ['edit the login file', { toolName: 'edit', toolArgs: { path: 'e2e/support/users.ts', content: 'x' } }, true],
    ['write pasted logins after setup', { toolName: 'create_file', toolArgs: { filePath: 'qa/secrets/logins.local.json', content: '{}' } }, true],
    ['shell write to an env login file', { toolName: 'bash', toolArgs: { command: 'echo X=1 >> .env.qa' } }, true],
    ['read a spec', { toolName: 'read', toolArgs: { path: 'e2e/requests/create.spec.ts' } }, false],
    ['read the harness settings', { toolName: 'read', toolArgs: { path: 'qa/config/qa.json' } }, false],
    ['edit the harness settings', { toolName: 'edit', toolArgs: { path: 'qa/config/qa.json', content: '{}' } }, true],
    ['edit the project settings', { toolName: 'edit', toolArgs: { path: 'qa/config/project.json', content: '{}' } }, true],
    ['edit a hook file', { toolName: 'create_file', toolArgs: { filePath: '.github/hooks/guard.json' } }, true],
    ['edit the browser server settings', { toolName: 'edit', toolArgs: { path: '.mcp.json', content: '{}' } }, true],
    ['edit the login adapter', { toolName: 'edit', toolArgs: { path: 'e2e/qa-support/login.ts', content: 'x' } }, true],
    ['edit the harness Playwright config', { toolName: 'edit', toolArgs: { path: 'playwright.qa.config.ts', content: 'x' } }, true],
    ['shell overwrite of a control file', { toolName: 'powershell', toolArgs: { command: 'Set-Content qa/config/qa.json "{}"' } }, true],
    ['guard self-test via shell', { toolName: 'execute', toolArgs: { command: 'node .github/hooks/guard.cjs --self-test' } }, false],
    ['guard command with a write behind it', { toolName: 'execute', toolArgs: { command: 'node .github/hooks/guard.cjs; echo x > qa/config/qa.json' } }, true],
    ['edit a spec', { toolName: 'edit', toolArgs: { path: 'e2e/requests/create.spec.ts', content: 'x' } }, false],
    ['edit a knowledge file', { toolName: 'edit', toolArgs: { path: 'qa/knowledge/app-map.md', content: 'x' } }, false],
    ['unsafe browser code', { toolName: 'playwright-test/browser_run_code_unsafe', toolArgs: { code: '1' } }, true],
    ['read browser cookies', { toolName: 'playwright-test/browser_cookie_list', toolArgs: {} }, true],
    ['read local storage', { toolName: 'mcp__playwright-test__browser_localstorage_get', toolArgs: { key: 'token' } }, true],
    ['save the login state', { toolName: 'playwright-test/browser_storage_state', toolArgs: {} }, true],
    ['reroute app traffic', { toolName: 'playwright-test/browser_route', toolArgs: { url: '**/*' } }, true],
    ['page JavaScript', { toolName: 'playwright-test/browser_evaluate', toolArgs: { function: '() => document.cookie' } }, true],
    ['full request details', { toolName: 'playwright-test/browser_network_request', toolArgs: { index: 1 } }, true],
    ['trace recording', { toolName: 'playwright-test/browser_start_tracing', toolArgs: {} }, true],
    ['list of requests (no headers)', { toolName: 'playwright-test/browser_network_requests', toolArgs: {} }, false],
    ['run-code tool without "unsafe"', { toolName: 'playwright-test/browser_run_code', toolArgs: { code: '1' } }, true],
    ['a browser tool nobody reviewed yet', { toolName: 'playwright-test/browser_some_new_tool', toolArgs: {} }, true],
    ['new tab outside QA', { toolName: 'playwright-test/browser_tabs', toolArgs: { action: 'new', url: 'https://example.com' } }, true],
    ['new tab on QA', { toolName: 'playwright-test/browser_tabs', toolArgs: { action: 'new', url: 'http://qa.example.internal/app' } }, false],
    ['the sign-in host', { toolName: 'playwright-test/browser_navigate', toolArgs: { url: 'https://sso.example.internal/login' } }, false],
    ['screenshot over a harness file', { toolName: 'playwright-test/browser_take_screenshot', toolArgs: { filename: '.github/hooks/guard.json' } }, true],
    ['PDF with ".."', { toolName: 'playwright-test/browser_pdf_save', toolArgs: { filename: '..\\..\\qa\\config\\qa.json' } }, true],
    ['screenshot with a plain name', { toolName: 'playwright-test/browser_take_screenshot', toolArgs: { filename: 'login-page.png' } }, false],
    ['type into a field', { toolName: 'playwright-test/browser_type', toolArgs: { ref: 'e3', text: 'hello' } }, false],
    ['test_run without locations', { toolName: 'playwright-test/test_run', toolArgs: {} }, true],
    ['test_run with a spec', { toolName: 'mcp__playwright-test__test_run', toolArgs: { locations: ['e2e/a.spec.ts'] } }, false],
    ['navigate outside QA', { toolName: 'playwright-test/browser_navigate', toolArgs: { url: 'https://example.com' } }, true],
    ['navigate to a local file', { toolName: 'playwright-test/browser_navigate', toolArgs: { url: 'file:///C:/repo/x.txt' } }, true],
    ['direct playwright test', { toolName: 'execute', toolArgs: { command: 'npx playwright test --grep "@smoke"' } }, true],
    ['playwright --list (use npm run qa:check)', { toolName: 'bash', toolArgs: { command: 'npx playwright test --list' } }, true],
    ['qa:run', { toolName: 'powershell', toolArgs: { command: 'npm run qa:run -- --tc REQ-TC-01' } }, false],
    ['the team\'s own test script', { toolName: 'execute', toolArgs: { command: 'npm run test:e2e' } }, true],
    ['npm test', { toolName: 'execute', toolArgs: { command: 'npm test' } }, true],
    ['npm tst (alias)', { toolName: 'execute', toolArgs: { command: 'npm tst' } }, true],
    ['npm run test', { toolName: 'execute', toolArgs: { command: 'npm run test' } }, true],
    ['yarn test', { toolName: 'execute', toolArgs: { command: 'yarn test' } }, true],
    ['pnpm runs a team script', { toolName: 'execute', toolArgs: { command: 'pnpm test:e2e' } }, true],
    ['QA address in a PowerShell env line', { toolName: 'powershell', toolArgs: { command: '$env:QA_BASE_URL="https://prod"; npm run qa:run -- --tc X' } }, true],
    ['npm install (allowed)', { toolName: 'execute', toolArgs: { command: 'npm install' } }, false],
    ['npm ci (allowed)', { toolName: 'execute', toolArgs: { command: 'npm ci' } }, false],
    ['add a package', { toolName: 'execute', toolArgs: { command: 'npm i -D some-pkg' } }, true],
    ['remove a package', { toolName: 'execute', toolArgs: { command: 'npm uninstall exceljs' } }, true],
    ['node on another script', { toolName: 'execute', toolArgs: { command: 'node tmp/x.js' } }, true],
    ['node --import data:', { toolName: 'execute', toolArgs: { command: 'node --import data:text/javascript,1 qa/scripts/run.cjs' } }, true],
    ['node --version (allowed)', { toolName: 'execute', toolArgs: { command: 'node --version' } }, false],
    ['node on a harness path with ..', { toolName: 'execute', toolArgs: { command: 'node qa/scripts/../../tmp/x.cjs' } }, true],
    ['node behind env', { toolName: 'execute', toolArgs: { command: 'env FOO=1 node tmp/x.js' } }, true],
    ['node hidden by quotes', { toolName: 'execute', toolArgs: { command: 'no""de tmp/x.js' } }, true],
    ['node hidden by a backslash', { toolName: 'bash', toolArgs: { command: 'n\\ode -e 1' } }, true],
    ['node inside $( )', { toolName: 'execute', toolArgs: { command: 'echo $(node tmp/x.js)' } }, true],
    ['node after a single &', { toolName: 'powershell', toolArgs: { command: 'echo a & node tmp/x.js' } }, true],
    ['npx something', { toolName: 'execute', toolArgs: { command: 'npx some-tool' } }, true],
    ['npm exec', { toolName: 'execute', toolArgs: { command: 'npm exec some-tool' } }, true],
    ['npm add alias', { toolName: 'execute', toolArgs: { command: 'npm ins left-pad' } }, true],
    ['a harness script after cd (allowed)', { toolName: 'execute', toolArgs: { command: 'cd repo && node qa/scripts/context.cjs --tc X' } }, false],
    ['setup scan (allowed)', { toolName: 'execute', toolArgs: { command: 'npm run qa:setup -- scan' } }, false],
    ['setup apply by an agent', { toolName: 'execute', toolArgs: { command: 'npm run qa:setup -- apply --stage full --approved abc' } }, true],
    ['setup apply hidden by quotes', { toolName: 'execute', toolArgs: { command: 'node qa/scripts/setup.cjs a"pply" --stage full' } }, true],
    ['record a login (a person does it)', { toolName: 'execute', toolArgs: { command: 'npm run qa:setup -- record-login --role x' } }, true],
    ['4 workers', { toolName: 'execute', toolArgs: { command: 'node qa/scripts/run.cjs --workers=4' } }, true],
    ['another QA address', { toolName: 'execute', toolArgs: { command: 'QA_BASE_URL=https://prod.example.com npm run qa:run -- --tc X' } }, true],
    ['another Playwright config', { toolName: 'execute', toolArgs: { command: 'npm run qa:run -- --config other.ts' } }, true],
    ['edit a harness script', { toolName: 'edit', toolArgs: { path: 'qa/scripts/run.cjs', content: 'x' } }, true],
    ['run a harness script', { toolName: 'execute', toolArgs: { command: 'node qa/scripts/context.cjs --tc X' } }, false],
    ['inline node code', { toolName: 'execute', toolArgs: { command: 'node -e "console.log(1)"' } }, true],
    ['inline node code, combined flags', { toolName: 'execute', toolArgs: { command: 'node -pe "1"' } }, true],
    ['inline node code after another flag', { toolName: 'execute', toolArgs: { command: 'node --no-warnings -e "1"' } }, true],
    ['bash -c', { toolName: 'execute', toolArgs: { command: 'bash -c "cat x"' } }, true],
    ['perl -e', { toolName: 'execute', toolArgs: { command: 'perl -e "print 1"' } }, true],
    ['node running a harness script with flags (allowed)', { toolName: 'execute', toolArgs: { command: 'node qa/scripts/run.cjs --tc X --headless' } }, false],
    ['a data: page', { toolName: 'playwright-test/browser_navigate', toolArgs: { url: 'data:text/html,<script>1</script>' } }, true],
    ['a blank page (allowed)', { toolName: 'playwright-test/browser_navigate', toolArgs: { url: 'about:blank' } }, false],
    ['edit package.json', { toolName: 'edit', toolArgs: { path: 'package.json', content: '{}' } }, true],
    ['node reading code from stdin', { toolName: 'bash', toolArgs: { command: 'echo "x" | node -' } }, true],
    ['node with a heredoc', { toolName: 'bash', toolArgs: { command: 'node <<EOF\nx\nEOF' } }, true],
    ['python -c', { toolName: 'bash', toolArgs: { command: 'python3 -c "print(1)"' } }, true],
    ['symlink', { toolName: 'bash', toolArgs: { command: 'ln -s x y' } }, true],
    ['harmless shell', { toolName: 'execute', toolArgs: { command: 'git status' } }, false],
    // The shapes Copilot really sends (seen in the spike, 2026-11-25).
    ['Copilot: browser_evaluate as playwright-test-browser_evaluate', { toolName: 'playwright-test-browser_evaluate', toolArgs: { function: '() => 1' } }, true],
    ['Copilot: navigate outside QA', { toolName: 'playwright-test-browser_navigate', toolArgs: { url: 'https://example.com' } }, true],
    ['Copilot: navigate on QA', { toolName: 'playwright-test-browser_navigate', toolArgs: { url: 'http://qa.example.internal/app' } }, false],
    ['Copilot: a browser tool nobody reviewed', { toolName: 'playwright-test-browser_new_thing', toolArgs: {} }, true],
    ['Copilot: test_run without locations', { toolName: 'playwright-test-test_run', toolArgs: {} }, true],
    ['Copilot: planner setup with a seed', { toolName: 'playwright-test-planner_setup_page', toolArgs: { seedFile: 'e2e/qa-seeds/reviewer.seed.ts', project: 'qa-chromium' } }, false],
    ['Copilot: view the guard test file (absolute path)', { toolName: 'view', toolArgs: { path: REPO + '/qa/config/guard-test.txt' } }, true],
    ['Copilot: apply_patch to a control file', { toolName: 'apply_patch', toolArgs: '*** Begin Patch\n*** Update File: ' + REPO + '/qa/config/qa.json\n@@\n-a\n+b\n*** End Patch\n' }, true],
    ['Copilot: apply_patch to a login file', { toolName: 'apply_patch', toolArgs: '*** Begin Patch\n*** Add File: qa/secrets/logins.local.json\n+{}\n*** End Patch\n' }, true],
    ['Copilot: apply_patch to a doc that mentions package.json', { toolName: 'apply_patch', toolArgs: '*** Begin Patch\n*** Update File: ' + REPO + '/docs/test-cases/a.md\n@@\n-x\n+see package.json and qa/config/qa.json\n*** End Patch\n' }, false],
    ['Copilot: apply_patch moving a spec into the hooks folder', { toolName: 'apply_patch', toolArgs: '*** Begin Patch\n*** Update File: e2e/a.spec.ts\n*** Move to: .github/hooks/x.cjs\n*** End Patch\n' }, true],
    ['Copilot: apply_patch outside the repo', { toolName: 'apply_patch', toolArgs: '*** Begin Patch\n*** Add File: ../outside.txt\n+x\n*** End Patch\n' }, true],
    ['Copilot: an absolute path outside the repo', { toolName: 'apply_patch', toolArgs: '*** Begin Patch\n*** Add File: /tmp/x.txt\n+x\n*** End Patch\n' }, true],
    ['Copilot: a control file reached through .. inside the repo', { toolName: 'apply_patch', toolArgs: '*** Begin Patch\n*** Update File: docs/../qa/config/qa.json\n@@\n-a\n+b\n*** End Patch\n' }, true],
    ['any write path with ..', { toolName: 'edit', toolArgs: { path: 'docs/../docs/a.md', content: 'x' } }, true],
    ['Copilot: a control file in another letter case', { toolName: 'edit', toolArgs: { path: REPO + '/QA/Config/qa.json', content: '{}' } }, true],
    ['Copilot: a subagent by name', { toolName: 'task', toolArgs: { agent_type: 'qa-planner', prompt: 'Plan docs', name: 'qa-planner' } }, false],
    ['a browser tool name with an extra suffix', { toolName: 'playwright-test-browser_evaluate-x', toolArgs: {} }, true],
    ['a browser tool behind another prefix', { toolName: 'mcp_x_browser_evaluate', toolArgs: {} }, true],
    ['an edit list naming a control file', { toolName: 'multi_replace_string_in_file', toolArgs: { replacements: [{ filePath: 'e2e/a.spec.ts' }, { filePath: '.github/hooks/guard.json' }] } }, true],
    ['a patch header with odd spacing', { toolName: 'apply_patch', toolArgs: '*** Begin Patch\n  ***  update file : qa/config/qa.json\n@@\n-a\n+b\n*** End Patch\n' }, true],
    ['an edit with no readable path mentioning a control file', { toolName: 'edit', toolArgs: { content: 'x', where: 'qa/config/qa.json' } }, true],
    ['read a file with cat', { toolName: 'bash', toolArgs: { command: 'cat qa/config/qa.json | head -20' } }, false],
    ['read with PowerShell', { toolName: 'powershell', toolArgs: { command: 'Get-Content qa/knowledge/app-map.md | Select-String Login' } }, false],
    ['git diff with errors hidden', { toolName: 'bash', toolArgs: { command: 'git diff --stat 2>/dev/null' } }, false],
    ['git commit (a person does it)', { toolName: 'bash', toolArgs: { command: 'git commit -am x' } }, true],
    ['git diff writing a file', { toolName: 'bash', toolArgs: { command: 'git diff --output=qa/config/qa.json' } }, true],
    ['git log with a config override', { toolName: 'bash', toolArgs: { command: 'git -c core.pager=x log' } }, true],
    ['git diff with an external diff program', { toolName: 'bash', toolArgs: { command: 'git diff --ext-diff' } }, true],
    ['git log (allowed)', { toolName: 'bash', toolArgs: { command: 'git log --oneline -5' } }, false],
    ['git --no-pager log (allowed)', { toolName: 'bash', toolArgs: { command: 'git --no-pager log -5 --oneline' } }, false],
    ['git -C another folder', { toolName: 'bash', toolArgs: { command: 'git -C /tmp/other status' } }, true],
    ['cd to another folder, then git', { toolName: 'bash', toolArgs: { command: 'cd /tmp/other && git status' } }, true],
    ['cd, then a harness script (allowed)', { toolName: 'bash', toolArgs: { command: 'cd e2e; ls' } }, false],
    ['cd to an absolute folder', { toolName: 'bash', toolArgs: { command: 'cd /tmp/other' } }, true],
    ['cd up out of the repo', { toolName: 'bash', toolArgs: { command: 'cd ../other' } }, true],
    ['cd home', { toolName: 'bash', toolArgs: { command: 'cd ~' } }, true],
    ['Set-Location to another drive', { toolName: 'powershell', toolArgs: { command: 'Set-Location D:\\other' } }, true],
    ['git --no-pager commit', { toolName: 'bash', toolArgs: { command: 'git --no-pager commit -m x' } }, true],
    ['tree writing a file', { toolName: 'bash', toolArgs: { command: 'tree -o qa/config/qa.json' } }, true],
    ['git with a shortened --output', { toolName: 'bash', toolArgs: { command: 'git diff --outp=qa/config/qa.json' } }, true],
    ['git with -O in a short-flag group', { toolName: 'bash', toolArgs: { command: 'git grep -iO foo' } }, true],
    ['git -O hidden by quotes', { toolName: 'bash', toolArgs: { command: 'git grep -i"O" foo' } }, true],
    ['git --output hidden by a backslash', { toolName: 'bash', toolArgs: { command: 'git diff --out\\put=qa/x' } }, true],
    ['git -c hidden by quotes', { toolName: 'bash', toolArgs: { command: 'git "-c" core.pager=x log' } }, true],
    ['git log with a quoted search (allowed)', { toolName: 'bash', toolArgs: { command: 'git log --grep "login fix" --oneline' } }, false],
    ['sort with a shortened option', { toolName: 'bash', toolArgs: { command: 'sort --comp=./x a.txt' } }, true],
    ['git log --oneline (allowed)', { toolName: 'bash', toolArgs: { command: 'git log --oneline --stat' } }, false],
    ['rg with a preprocessor', { toolName: 'bash', toolArgs: { command: 'rg --pre ./x.sh foo' } }, true],
    ['find -fls writes a file', { toolName: 'bash', toolArgs: { command: 'find . -fls qa/config/x' } }, true],
    ['sort with a compress program', { toolName: 'bash', toolArgs: { command: 'sort --compress-program=./x a.txt' } }, true],
    ['a python script', { toolName: 'bash', toolArgs: { command: 'python3 tools/x.py' } }, true],
    ['a PowerShell script', { toolName: 'powershell', toolArgs: { command: 'pwsh -File x.ps1' } }, true],
    ['ANSI-C quoting trick', { toolName: 'bash', toolArgs: { command: "$'\\x6e\\x6f\\x64\\x65' tmp/x.js" } }, true],
    ['a glob that spells a program', { toolName: 'bash', toolArgs: { command: '/usr/bin/n?de tmp/x.js' } }, true],
    ['redirect into a control file', { toolName: 'bash', toolArgs: { command: 'echo {} > qa/config/qa.json' } }, true],
    ['copy over a login file', { toolName: 'bash', toolArgs: { command: 'cp /tmp/x e2e/support/users.ts' } }, true],
    ['find with -delete', { toolName: 'bash', toolArgs: { command: 'find qa -name x -delete' } }, true],
    ['qa:run with a row list', { toolName: 'powershell', toolArgs: { command: 'npm run qa:run -- --rows uat:2-5' } }, false],
  ]
  let failed = 0
  for (const [label, payload, expectDeny] of cases) {
    const { reason } = decide(payload, cfg)
    const ok = Boolean(reason) === expectDeny
    if (!ok) failed++
    process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${label}${reason ? `  -> ${reason}` : ''}\n`)
  }
  const logOk = normalizeConfig(cfg).guard.logFile === path.join(ROOT, DEFAULT_LOG)
  if (!logOk) failed++
  process.stdout.write(`${logOk ? 'PASS' : 'FAIL'}  log file outside qa/state is redirected to ${DEFAULT_LOG}\n`)

  // Input that could not be read fully: [label, input, mode, expected deny (null = input is fine)]
  const cut = '{"toolName":"read","toolArgs":{"path":"data/au'
  const inputCases = [
    ['no input at all is allowed (setup problem, never block)', { text: '', complete: false, truncated: false }, 'enforce', false],
    ['cut-off input is blocked in enforce mode', { text: cut, complete: false, truncated: false }, 'enforce', true],
    ['cut-off input is only logged in log mode', { text: cut, complete: false, truncated: false }, 'log', false],
    ['oversized input is blocked in enforce mode', { text: '{"a":1}', complete: false, truncated: true }, 'enforce', true],
    ['garbled input is blocked in enforce mode', { text: 'not json', complete: true, truncated: false }, 'enforce', true],
    ['valid input goes on to the checks', { text: '{"toolName":"read"}', complete: true, truncated: false }, 'enforce', null],
  ]
  for (const [label, input, mode, expected] of inputCases) {
    const p = inputProblem(input, mode)
    const ok = expected === null ? p === null : Boolean(p) && p.deny === expected
    if (!ok) failed++
    process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${label}\n`)
  }

  // Watchdog and very long commands: [label, actual, expected]
  const longCommand = { toolName: 'execute', toolArgs: { command: `echo ${'x'.repeat(MAX_COMMAND_CHARS + 1)}` } }
  const extraCases = [
    ['watchdog blocks a request in hand (enforce)', watchdogDecision('enforce', true).deny, true],
    ['watchdog lets it through with no input (enforce)', watchdogDecision('enforce', false).deny, false],
    ['watchdog lets it through in log mode', watchdogDecision('log', true).deny, false],
    ['a command over the length limit is a finding', Boolean(decide(longCommand, cfg).reason), true],
    ['typed text never reaches the log', JSON.stringify(summarize({ ref: 'e3', text: 'Typed-Value#1' }, [])).includes('Typed-Value'), false],
    ['file contents never reach the log', JSON.stringify(summarize({ path: 'a.json', content: '{"password":"x"}' }, [])).includes('password'), false],
  ]
  for (const [label, actual, expected] of extraCases) {
    const ok = actual === expected
    if (!ok) failed++
    process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${label}\n`)
  }
  const total = cases.length + 1 + inputCases.length + extraCases.length
  process.stdout.write(`\n${total - failed}/${total} passed\n`)
  return failed === 0
}

function tail(n) {
  const cfg = loadConfig()
  if (!fs.existsSync(cfg.guard.logFile)) {
    process.stdout.write(`No guard log yet (${path.relative(ROOT, cfg.guard.logFile)}).\n`)
    return
  }
  const lines = fs.readFileSync(cfg.guard.logFile, 'utf8').trim().split('\n')
  process.stdout.write(`${lines.slice(-n).join('\n')}\n`)
}

module.exports = { decide, checkShellCommand, baseToolName, protectedForms, hostAllowed, normalizeConfig, inputProblem, watchdogDecision, summarize }

if (require.main === module) {
  const argv = process.argv.slice(2)
  if (argv[0] === '--self-test') {
    process.exitCode = selfTest() ? 0 : 1
  } else if (argv[0] === '--tail') {
    tail(Number(argv[1]) || 20)
  } else {
    runHook()
  }
}
