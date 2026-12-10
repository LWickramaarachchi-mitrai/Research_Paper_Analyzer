'use strict'
/** Reading Allure results and run folders, with login values masked. */
const fs = require('node:fs')
const path = require('node:path')
const { P } = require('./repo.cjs')
const { tcIdPattern, recordPatterns } = require('./config.cjs')
const { knownSecrets, HIDDEN } = require('./secrets.cjs')

const LOGIN_STEP = /log\s*-?\s*in|sign\s*-?\s*in/i
const FILL_STEP = /^Fill "((?:[^"\\]|\\.)*)"/

/** Values typed under a login step (usernames, passwords) in one Allure result, plus the known login values. */
function loginSecrets(result) {
  const known = knownSecrets()
  const values = new Set(known)
  if (known.unreadable) values.unreadable = known.unreadable
  const walk = (steps, inLogin) => {
    for (const s of steps || []) {
      const here = inLogin || LOGIN_STEP.test(s.name || '')
      const m = (s.name || '').match(FILL_STEP)
      if (here && m) {
        // Both forms: escaped as in the step name (a\"b) and plain as in messages (a"b).
        for (const v of [m[1], m[1].replace(/\\(.)/g, '$1')]) if (v.length >= 4) values.add(v)
      }
      walk(s.steps, here)
    }
  }
  walk(result.steps, false)
  return values
}

function maskText(text, secrets) {
  if (secrets && secrets.unreadable) return HIDDEN
  let out = String(text ?? '')
  // Longest first, so a value that contains another one is masked whole.
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) out = out.split(s).join('*****')
  return out.replace(/\u001b\[[0-9;]*m/g, '')
}

function readResults(allureDir) {
  if (!fs.existsSync(allureDir)) return []
  return fs
    .readdirSync(allureDir)
    .filter((f) => f.endsWith('-result.json'))
    .map((f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(allureDir, f), 'utf8'))
      } catch {
        return null
      }
    })
    .filter(Boolean)
}

const tcIdOf = (name) => (String(name).match(tcIdPattern()) || [])[1] || ''

/** One line per test: { tcId, name, status, durationSec }. */
function summarize(results) {
  return results.map((r) => ({
    tcId: tcIdOf(r.name),
    name: r.name,
    status: r.status,
    durationSec: r.start && r.stop ? Math.round((r.stop - r.start) / 1000) : null,
  }))
}

/** The chain of step names down to the first failed/broken step, and that step's attachments. */
function failingStep(result) {
  const walk = (steps, chain) => {
    for (const s of steps || []) {
      if (s.status === 'failed' || s.status === 'broken') {
        const deeper = walk(s.steps, [...chain, s.name])
        return deeper || { chain: [...chain, s.name], step: s }
      }
    }
    return null
  }
  return walk(result.steps, [])
}

/** Run folders under the evidence folder, newest first. */
function runFolders() {
  if (!fs.existsSync(P.runArtifacts)) return []
  return fs
    .readdirSync(P.runArtifacts, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(P.runArtifacts, e.name, 'allure-results')))
    .map((e) => path.join(P.runArtifacts, e.name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
}

/** The app's own record number in a result's step names, e.g. { name: "Request ID", value: "REQ-000123" }, or null. */
function recordIdOf(result) {
  const patterns = recordPatterns()
  if (!patterns.length) return null
  let found = null
  const walk = (steps) => {
    for (const s of steps || []) {
      for (const p of patterns) {
        const m = !found && String(s.name || '').match(p.re)
        if (m) found = { name: p.name, value: m[1] || m[0] }
      }
      walk(s.steps)
    }
  }
  walk(result.steps)
  return found
}

module.exports = { loginSecrets, maskText, readResults, summarize, failingStep, runFolders, tcIdOf, recordIdOf }
