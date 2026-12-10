'use strict'
/**
 * Is a test's spec still in step with its test-case doc?
 *
 * The spec is built from the doc's "Steps" and "Final check" sections. When those change, the spec
 * must be updated before the test runs again. Two signals show a change:
 *   1. The doc's front matter line `spec_synced` holds a short fingerprint of those two sections,
 *      written when the spec was last updated (npm run qa:scenarios -- synced --tc <TC_ID>).
 *      A different fingerprint now means the doc changed after that.
 *   2. Docs without that line: the two sections differ from the last commit, but the spec doesn't.
 * Front matter changes (status, approved_by …) never count: only the steps and the final check do.
 */
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { P, ROOT, rel, walk, readFrontMatter, git } = require('./repo.cjs')

const full = (p) => (path.isAbsolute(p) ? p : path.join(ROOT, p))

/** The "Steps" and "Final check" sections of a doc, with spacing made uniform. */
function stepsText(docText) {
  const body = String(docText || '').replace(/^---\r?\n[\s\S]*?\r?\n---/, '')
  const parts = []
  for (const name of ['Steps', 'Final check']) {
    const m = body.match(new RegExp(`^##\\s+${name}\\s*$([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, 'mi'))
    if (m) parts.push(`${name}: ${m[1].replace(/\s+/g, ' ').trim()}`)
  }
  return parts.join('\n')
}

/** A short fingerprint of the doc's steps and final check. */
const fingerprint = (docText) => crypto.createHash('sha256').update(stepsText(docText)).digest('hex').slice(0, 12)

/** TC ID -> doc path (repo-relative), from the docs' front matter. */
function docsByTc(dir = P.testCaseDocs) {
  const out = new Map()
  if (!fs.existsSync(dir)) return out
  for (const file of walk(dir, (f) => f.endsWith('.md'))) {
    const tc = readFrontMatter(fs.readFileSync(file, 'utf8')).tc_id
    if (tc && !out.has(tc)) out.set(tc, rel(file))
  }
  return out
}

/** True when a file differs from the last commit, or is new. */
function changedSinceCommit(file) {
  const diff = git(['diff', '--name-only', 'HEAD', '--', file])
  const untracked = git(['ls-files', '--others', '--exclude-standard', '--', file])
  return Boolean((diff && diff.trim()) || (untracked && untracked.trim()))
}

/**
 * The sync state of one test. Returns { tcId, doc, spec, state, why }.
 * state: 'ok' | 'changed' (the spec is out of date) | 'no-doc' | 'no-spec'.
 * specFor(tcId) gives the spec file when the doc's front matter doesn't name one.
 */
function syncState(tcId, docs = docsByTc(), specFor = () => '') {
  const doc = docs.get(tcId)
  if (!doc) return { tcId, doc: '', spec: '', state: 'no-doc', why: 'no test-case doc' }
  const text = fs.readFileSync(full(doc), 'utf8')
  const fm = readFrontMatter(text)
  const spec = fm.spec_file || specFor(tcId) || ''
  if (!spec || !fs.existsSync(full(spec))) return { tcId, doc, spec, state: 'no-spec', why: 'no spec yet' }
  const now = fingerprint(text)
  if (fm.spec_synced) {
    return fm.spec_synced === now
      ? { tcId, doc, spec, state: 'ok', why: 'the spec was updated from these steps' }
      : { tcId, doc, spec, state: 'changed', why: "the doc's steps or final check changed after the spec was last updated" }
  }
  const before = git(['show', `HEAD:${doc}`])
  if (before != null && fingerprint(before) !== now && !changedSinceCommit(spec)) {
    return { tcId, doc, spec, state: 'changed', why: "the doc's steps or final check were edited (not committed yet), but the spec was not" }
  }
  return { tcId, doc, spec, state: 'ok', why: 'no change found' }
}

/** Write the current fingerprint into the doc's front matter as spec_synced. Returns the fingerprint. */
function markSynced(doc) {
  const abs = full(doc)
  const text = fs.readFileSync(abs, 'utf8')
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const fp = fingerprint(text)
  const line = `spec_synced: "${fp}"`
  let out
  if (/^spec_synced:.*$/m.test(text)) out = text.replace(/^spec_synced:.*$/m, line)
  else if (/^spec_file:.*$/m.test(text)) out = text.replace(/^spec_file:.*$/m, (m) => `${m}${eol}${line}`)
  else out = text.replace(/^(---\r?\n[\s\S]*?)(\r?\n---)/, `$1${eol}${line}$2`)
  if (out === text && !text.includes(line)) throw new Error(`${doc} has no front matter`)
  fs.writeFileSync(abs, out)
  return fp
}

/** How to fix a spec that is out of date, in one line. */
const SYNC_FIX = 'Update the spec to match every step and expected result of the doc (qa-generator), run qa:check, then: npm run qa:scenarios -- synced --tc '

module.exports = { stepsText, fingerprint, docsByTc, syncState, markSynced, SYNC_FIX }
