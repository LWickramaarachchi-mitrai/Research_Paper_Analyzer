'use strict'
/**
 * Writing project files for qa-setup: render templates, then write them safely.
 *
 * Every file the harness writes is recorded with its hash in qa/harness-manifest.json. On a later run:
 *   - a missing file is created;
 *   - an identical file is left alone;
 *   - a file the harness wrote and nobody changed since is updated;
 *   - any other file (a team file, or one the team edited) is left alone, unless the approved
 *     proposal lists it as a change ("team-update" items, such as adding npm scripts to package.json).
 */
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const MANIFEST = 'qa/harness-manifest.json'
const sha = (text) => crypto.createHash('sha256').update(String(text).replace(/\r\n/g, '\n')).digest('hex')
const posix = (p) => p.split(path.sep).join('/')

/** Replace {{qa:name}} placeholders. Unknown names stay, so the leftover check finds them. */
function render(text, vars) {
  return String(text).replace(/\{\{qa:([A-Za-z0-9_]+)\}\}/g, (m, name) => (Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : m))
}

function readManifest(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, MANIFEST), 'utf8'))
  } catch {
    return { version: '', files: {} }
  }
}

function writeManifest(root, manifest) {
  fs.mkdirSync(path.join(root, 'qa'), { recursive: true })
  const sorted = Object.fromEntries(Object.entries(manifest.files).sort(([a], [b]) => a.localeCompare(b)))
  fs.writeFileSync(path.join(root, MANIFEST), `${JSON.stringify({ ...manifest, files: sorted }, null, 2)}\n`)
}

/**
 * What would happen to one planned file: { action: create | same | update | keep-team | team-update, why }.
 * item: { path (relative to root), content, owner: 'harness' | 'team' | 'person', teamUpdate?: true }
 */
function decide(root, item, manifest) {
  const abs = path.join(root, ...item.path.split('/'))
  if (!fs.existsSync(abs)) return { action: 'create', why: 'new file' }
  const now = fs.readFileSync(abs, 'utf8')
  if (sha(now) === sha(item.content)) return { action: 'same', why: 'already up to date' }
  if (item.owner === 'person') return { action: 'keep-team', why: 'a person owns this file; it is never overwritten' }
  if (item.teamUpdate) return { action: 'team-update', why: item.why || 'an approved change to a team file' }
  const recorded = manifest.files[item.path]
  if (recorded && recorded === sha(now)) return { action: 'update', why: 'written by the harness and unchanged since' }
  return { action: 'keep-team', why: recorded ? 'changed by the team since the harness wrote it: left as it is' : 'a team file: left as it is' }
}

/** Plan every item: [{ ...item, action, why }]. */
function plan(root, items) {
  const manifest = readManifest(root)
  return items.map((item) => ({ ...item, ...decide(root, item, manifest) }))
}

/** Write the planned items. Returns { written: [path], kept: [{path, why}] }. Updates the manifest. */
function apply(root, planned, version) {
  const manifest = readManifest(root)
  const written = []
  const kept = []
  for (const p of planned) {
    if (p.action === 'same') {
      if (p.owner === 'harness') manifest.files[p.path] = sha(p.content)
      continue
    }
    if (p.action === 'keep-team') {
      kept.push({ path: p.path, why: p.why })
      continue
    }
    const abs = path.join(root, ...p.path.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, p.content)
    if (p.owner === 'harness') manifest.files[p.path] = sha(p.content)
    written.push(p.path)
  }
  manifest.version = version || manifest.version
  writeManifest(root, manifest)
  return { written, kept }
}

/** package.json with the qa:* scripts (and missing dev packages) added; the team's own scripts stay. */
function packageJsonWith(text, scripts, devDependencies = {}) {
  const pkg = text ? JSON.parse(text) : { name: 'qa-tests', private: true }
  pkg.scripts = { ...(pkg.scripts || {}) }
  for (const [k, v] of Object.entries(scripts)) pkg.scripts[k] = v
  const have = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }
  const add = Object.fromEntries(Object.entries(devDependencies).filter(([k]) => !have[k]))
  if (Object.keys(add).length) pkg.devDependencies = { ...(pkg.devDependencies || {}), ...add }
  const indent = (String(text).match(/^\{\r?\n([ \t]+)/) || [])[1] || '  '
  return `${JSON.stringify(pkg, null, indent)}\n`
}

/** .gitignore with the lines added that are not there yet. */
function gitignoreWith(text, lines) {
  const have = new Set(String(text || '').split(/\r?\n/).map((l) => l.trim()))
  const add = lines.filter((l) => !have.has(l))
  if (!add.length) return String(text || '')
  const base = String(text || '')
  return `${base}${base && !base.endsWith('\n') ? '\n' : ''}${base ? '\n' : ''}# QA harness\n${add.join('\n')}\n`
}

/** Replace the text between two marker lines (or add the block at the end). */
function withBlock(text, start, end, body) {
  const block = `${start}\n${body.trim()}\n${end}`
  const s = text.indexOf(start)
  const e = text.indexOf(end)
  if (s >= 0 && e > s) return `${text.slice(0, s)}${block}${text.slice(e + end.length)}`
  return `${text.replace(/\s*$/, '')}\n\n${block}\n`
}

/** A relative import path from one file to another (posix, with ./ and no .ts). */
function importPath(fromFile, toFile) {
  let r = posix(path.relative(path.dirname(fromFile), toFile)).replace(/\.(ts|tsx|js|mjs|cjs)$/, '')
  if (!r.startsWith('.')) r = `./${r}`
  return r
}

module.exports = { MANIFEST, sha, render, readManifest, writeManifest, decide, plan, apply, packageJsonWith, gitignoreWith, withBlock, importPath, posix }
