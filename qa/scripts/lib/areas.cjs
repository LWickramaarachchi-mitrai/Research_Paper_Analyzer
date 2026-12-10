'use strict'
/**
 * Areas: which test folder, docs folder, TC series, tags and roles a scenario belongs to.
 * One line per area in qa/knowledge/areas.csv. The first matching line wins, so specific lines go first.
 *
 * Columns: area_id, status, source, match_group, match_title, match_area_value, spec_folder, docs_folder,
 *          tc_prefix, tags, roles, page_objects, flows, notes
 *   match_group       the sheet group (whole words, any case); blank = any group
 *   match_title       words the title must contain; several choices separated by ";"; blank = any title
 *   match_area_value  the sheet's own area column must equal this; blank = ignore
 *   tags, roles, flows  lists separated by ";" (roles: the first one is the default login)
 */
const fs = require('node:fs')
const { readCsvObjects, writeCsvObjects } = require('./csv.cjs')
const { P } = require('./repo.cjs')
const { config, roleAliases } = require('./config.cjs')

const AREA_COLUMNS = ['area_id', 'status', 'source', 'match_group', 'match_title', 'match_area_value', 'spec_folder', 'docs_folder',
  'tc_prefix', 'tags', 'roles', 'page_objects', 'flows', 'notes']

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim()
const list = (s) => String(s || '').split(';').map((x) => x.trim()).filter(Boolean)
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The docs folder as a name under the test-case docs folder ("requests"), even when written as a full path. */
function docsFolderName(value, project = config().project) {
  let v = String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  const base = String(project.folders.testCaseDocs).replace(/\/+$/, '')
  while (v.startsWith(`${base}/`)) v = v.slice(base.length + 1)
  return v
}

function loadAreas(file = P.areas) {
  return fs.existsSync(file) ? readCsvObjects(file).rows.map((a) => ({ ...a, docs_folder: docsFolderName(a.docs_folder) })) : []
}

function saveAreas(rows, file = P.areas) {
  writeCsvObjects(file, AREA_COLUMNS, rows)
}

/** Does one area line match a scenario { source, group, title, area }? */
function areaMatches(a, s) {
  if (a.source && norm(a.source) !== norm(s.source)) return false
  if (a.match_group && !new RegExp(`(^|\\b)${escapeRe(norm(a.match_group))}(\\b|$)`).test(norm(s.group))) return false
  if (a.match_title && !list(a.match_title).some((w) => norm(s.title).includes(norm(w)))) return false
  if (a.match_area_value && norm(a.match_area_value) !== norm(s.area)) return false
  return true
}

/** The first area that matches, or null. */
const findArea = (areas, s) => areas.find((a) => areaMatches(a, s)) || null

const areaById = (areas, id) => areas.find((a) => a.area_id === id) || null

/** Problems with an area line before it is added. Plain messages; empty = fine. */
function validateArea(a, others = [], project = config().project) {
  const errors = []
  if (!/^[a-z0-9][a-z0-9-]*$/.test(String(a.area_id || ''))) errors.push('area_id must be lower case letters, digits and -')
  if (others.some((o) => o.area_id === a.area_id)) errors.push(`area_id "${a.area_id}" is already used`)
  const folder = String(a.spec_folder || '')
  if (!folder || /\.\.|^\/|^[A-Za-z]:/.test(folder)) errors.push('spec_folder must be a folder inside the project')
  if (!String(a.docs_folder || '') || /\.\.|^\//.test(a.docs_folder)) errors.push('docs_folder must be a folder name under the test-case docs folder')
  else if (docsFolderName(a.docs_folder, project) !== String(a.docs_folder).replace(/\/+$/, '')) errors.push(`docs_folder is a name under ${project.folders.testCaseDocs}/: write "${docsFolderName(a.docs_folder, project)}", not "${a.docs_folder}"`)
  const prefix = String(a.tc_prefix || '')
  if (!prefix) errors.push('tc_prefix is required, for example TC_REQ_')
  else {
    const sample = `${prefix}${'1'.padStart(project.tcId.digits, '0')}`
    if (!new RegExp(`^(?:${project.tcId.regex})$`).test(sample)) errors.push(`tc_prefix ${prefix} doesn't fit the TC ID pattern ${project.tcId.regex} (a new ID would be ${sample})`)
  }
  for (const t of list(a.tags)) if (!/^@[\w-]+$/.test(t)) errors.push(`tag "${t}" must look like @word`)
  const known = roleAliases(project)
  for (const r of list(a.roles)) if (known.length && !known.includes(r)) errors.push(`role "${r}" is not in the project's roles (${known.join(', ')})`)
  return errors
}

module.exports = { AREA_COLUMNS, docsFolderName, loadAreas, saveAreas, areaMatches, findArea, areaById, validateArea, list, norm }
