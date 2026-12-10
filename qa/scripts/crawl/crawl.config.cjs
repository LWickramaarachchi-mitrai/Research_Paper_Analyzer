// Playwright config for "npm run qa:setup -- crawl". Read-only: it opens pages, never fills or submits forms.
const fs = require('fs')
const path = require('path')
const { defineConfig } = require('@playwright/test')

const root = process.env.QA_HARNESS_ROOT || path.resolve(__dirname, '..', '..', '..')
const read = (rel, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8'))
  } catch {
    return fallback
  }
}
const qa = read('qa/config/qa.json', {})
const project = read('qa/config/project.json', {})
const hosts = Array.isArray(qa.allowedHosts) ? qa.allowedHosts : []
const baseURL = process.env.QA_BASE_URL || qa.baseUrl || (hosts[0] ? `http://${hosts[0]}` : '')
const channel = (project.playwright && project.playwright.channel) || undefined

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: 'crawl.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 15 * 60_000,
  outputDir: path.join(process.env.REPORTS_DIR || path.join(root, 'qa', 'state', 'setup', 'crawl-output'), 'test-results'),
  reporter: 'line',
  use: { baseURL, headless: process.env.HEADLESS !== 'false', channel, ignoreHTTPSErrors: true },
})
