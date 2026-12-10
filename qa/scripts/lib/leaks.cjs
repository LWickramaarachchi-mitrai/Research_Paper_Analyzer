'use strict'
/**
 * Leak scan: finds known login values in files git tracks (or would track).
 * It prints only where a value was found (file:line), never the value itself.
 */
const fs = require('node:fs')
const path = require('node:path')
const { ROOT, git } = require('./repo.cjs')
const { config } = require('./config.cjs')
const { knownSecrets } = require('./secrets.cjs')

const TEXT = /\.(ts|tsx|js|cjs|mjs|json|md|csv|txt|ya?ml|html|env|feature|xml)$/i

/** [{ file, line }] for every known value found outside the credentials source itself. An unreadable source is a finding too. */
function findLeaks(secrets = knownSecrets(), project = config().project) {
  if (secrets.unreadable) return [{ file: secrets.unreadable, line: 0 }]
  if (!secrets.size) return []
  const tracked = git(['ls-files', '--cached', '--others', '--exclude-standard'])
  if (tracked == null) return []
  const allowed = new Set([project.login.credentials.path, project.login.credentials.envFile, project.login.teamHelper.file].filter(Boolean).map((p) => p.replace(/\\/g, '/')))
  const out = []
  for (const file of tracked.split('\n').map((s) => s.trim()).filter((f) => f && TEXT.test(f) && !allowed.has(f) && !f.startsWith('qa/secrets/'))) {
    let text
    try {
      const full = path.join(ROOT, file)
      if (fs.statSync(full).size > 2 * 1024 * 1024) continue
      text = fs.readFileSync(full, 'utf8')
    } catch {
      continue
    }
    const lines = text.split('\n')
    lines.forEach((l, i) => {
      for (const s of secrets) if (l.includes(s)) out.push({ file, line: i + 1 })
    })
  }
  return out
}

module.exports = { findLeaks }
