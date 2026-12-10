'use strict'
/**
 * The known login values, read from the project's credentials source. Used to mask evidence and logs,
 * and to find leaks in tracked files. Values are never printed: callers print only where a value was found.
 *
 * Fails closed: when a credentials source exists but can't be read, the set carries `unreadable` (a plain
 * message). Callers then hide text that could hold a login value, and the leak scan reports a problem.
 *
 * Passwords and tokens are always included. A username is included only when it looks unique (an email,
 * or it holds a digit or a symbol), so plain words like "requester" don't blank out ordinary text.
 */
const fs = require('node:fs')
const path = require('node:path')
const { ROOT, config } = require('./config.cjs')

const SECRET_KEY = /pass|pwd|secret|token|api[-_]?key/i
const USER_KEY = /user|login|email|account/i
const MIN = 4
const COMMON = new Set(['true', 'false', 'null', 'undefined', 'password', 'username', 'string'])

const looksUnique = (v) => /[@\d]|[^A-Za-z0-9_ -]/.test(v)

function add(out, key, value) {
  const v = String(value ?? '')
  if (v.length < MIN || COMMON.has(v.toLowerCase())) return
  if (SECRET_KEY.test(key)) out.add(v)
  else if (USER_KEY.test(key) && looksUnique(v)) out.add(v)
}

function fromJson(data, out, key = '') {
  if (data && typeof data === 'object') for (const [k, v] of Object.entries(data)) fromJson(v, out, k)
  else if (typeof data === 'string') add(out, key, data)
}

const readText = (file) => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')

/** Every known login value for this project (a Set). A missing source gives an empty set; an unreadable one sets `unreadable`. */
function knownSecrets(project = config().project, root = ROOT) {
  const out = new Set()
  const c = project.login.credentials || {}
  const file = c.path ? path.join(root, c.path) : ''
  try {
    if (c.type === 'harness-file' && file && fs.existsSync(file)) fromJson(JSON.parse(readText(file)), out)
    if (c.type === 'team-module' && file && fs.existsSync(file)) {
      const src = readText(file)
      for (const m of src.matchAll(/([A-Za-z_$][\w$]*)\s*[:=]\s*(['"`])((?:(?!\2)[^\\]|\\.)*)\2/g)) add(out, m[1], m[3])
    }
    const envFile = c.envFile ? path.join(root, c.envFile) : c.type === 'env' ? file : ''
    if (envFile && fs.existsSync(envFile)) {
      for (const line of readText(envFile).split(/\r?\n/)) {
        const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][\w]*)\s*=\s*(.*)$/)
        if (m) add(out, m[1], m[2].trim().replace(/^(['"])(.*)\1$/, '$2'))
      }
    }
  } catch (error) {
    out.unreadable = `the login source (${c.path || c.envFile}) could not be read: ${error.message}`
  }
  return out
}

/** Text shown instead, when the login values are unknown (fail closed). */
const HIDDEN = '[hidden: the login values could not be read, so this text may hold one. Fix the login source, then run again.]'

/** Replace every known value with ***** (longest first). Unknown values: the whole text is hidden. */
function maskKnown(text, secrets) {
  if (secrets && secrets.unreadable) return HIDDEN
  let out = String(text ?? '')
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) out = out.split(s).join('*****')
  return out
}

module.exports = { knownSecrets, maskKnown, HIDDEN }
