'use strict'
/** Small CSV reader/writer (RFC 4180 quoting, CRLF or LF, optional BOM). No dependencies. */
const fs = require('node:fs')

function parseCsv(text) {
  const src = String(text).replace(/^﻿/, '')
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else {
      field += ch
    }
  }
  if (field !== '' || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

function quote(value) {
  const s = value == null ? '' : String(value)
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function toCsv(rows) {
  return `${rows.map((r) => r.map(quote).join(',')).join('\n')}\n`
}

/** Read a CSV file with a header row into { headers, rows: [{header: value}] }. */
function readCsvObjects(file) {
  const [headers = [], ...data] = parseCsv(fs.readFileSync(file, 'utf8'))
  const rows = data
    .filter((r) => r.some((c) => c !== ''))
    .map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ''])))
  return { headers, rows }
}

function writeCsvObjects(file, headers, rows) {
  fs.writeFileSync(file, toCsv([headers, ...rows.map((r) => headers.map((h) => r[h] ?? ''))]))
}

module.exports = { parseCsv, toCsv, readCsvObjects, writeCsvObjects }
