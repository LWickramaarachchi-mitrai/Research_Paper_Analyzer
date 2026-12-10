/**
 * Read-only walk of the app as one role, for qa-setup. It logs in through the login adapter, then follows
 * links on the allowed hosts. It never fills a form, never submits, and skips links that change data or log out.
 * For each page it records: path, title, headings, menu links, buttons, form fields, table headers and messages.
 */
import fs from 'fs'
import path from 'path'
import { test } from '@playwright/test'

const root = process.env.QA_HARNESS_ROOT || path.resolve(__dirname, '..', '..', '..')
const project = JSON.parse(fs.readFileSync(path.join(root, 'qa', 'config', 'project.json'), 'utf8'))
const qa = JSON.parse(fs.readFileSync(path.join(root, 'qa', 'config', 'qa.json'), 'utf8'))
const role = String(process.env.QA_CRAWL_ROLE || '')
const out = String(process.env.QA_CRAWL_OUT || path.join(root, 'qa', 'state', 'setup', `crawl-${role}.json`))
const maxPages = Number(process.env.QA_CRAWL_MAX || 40)
const allowed = new Set<string>(qa.allowedHosts || [])
const RISKY = /log ?out|sign ?out|delete|remove|approve|reject|return|hold|submit|cancel|archive|disable|reset|__/i

test('crawl', async ({ page }) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { loginAs } = require(path.join(root, project.login.adapter))
  await loginAs(page, role)
  await page.waitForLoadState('domcontentloaded')
  const start = new URL(page.url())
  const queue: string[] = [start.pathname + start.search]
  const seen = new Set<string>()
  // Record pages repeat (/requests/REQ-000123, /requests/REQ-000124): at most 2 per URL shape.
  const shapes = new Map<string, number>()
  const shapeOf = (p: string) => p.replace(/[A-Za-z]*[-_]?\d+/g, '#')
  const pages: unknown[] = []
  while (queue.length && pages.length < maxPages) {
    const next = queue.shift() as string
    if (seen.has(next)) continue
    seen.add(next)
    const res = await page.goto(next, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => null)
    if (!res) continue
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined)
    const info = await page.evaluate(() => {
      const shown = (el: Element) => Boolean((el as HTMLElement).offsetWidth || (el as HTMLElement).offsetHeight || el.getClientRects().length)
      const text = (el: Element) => ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80)
      const label = (el: HTMLInputElement) => (el.labels && el.labels[0] ? text(el.labels[0]) : el.getAttribute('aria-label') || '')
      return {
        title: document.title,
        heading: [...document.querySelectorAll('h1')].filter(shown).map(text)[0] || '',
        headings: [...document.querySelectorAll('h1,h2,h3')].filter(shown).map(text).slice(0, 20),
        links: [...document.querySelectorAll('a[href]')].filter(shown).map((a) => ({ text: text(a), href: (a as HTMLAnchorElement).href })).slice(0, 80),
        buttons: [...document.querySelectorAll('button,[role=button],input[type=submit]')].filter(shown).map((b) => text(b) || (b as HTMLInputElement).value || '').filter(Boolean).slice(0, 40),
        fields: [...document.querySelectorAll('input,select,textarea')].filter(shown).filter((f) => !['hidden', 'password'].includes((f as HTMLInputElement).type))
          .map((f) => ({ kind: f.tagName.toLowerCase(), type: (f as HTMLInputElement).type || '', label: label(f as HTMLInputElement), placeholder: (f as HTMLInputElement).placeholder || '', name: (f as HTMLInputElement).name || '' })).slice(0, 40),
        tables: [...document.querySelectorAll('table')].filter(shown).map((t) => [...t.querySelectorAll('th')].map(text)).slice(0, 10),
        messages: [...document.querySelectorAll('[role=alert],[role=status],.toast,.notice,.alert')].filter(shown).map(text).filter(Boolean).slice(0, 10),
      }
    })
    const url = new URL(page.url())
    pages.push({ path: url.pathname + url.search, ...info })
    for (const l of info.links) {
      try {
        const u = new URL(l.href)
        if (!allowed.has(u.hostname) || RISKY.test(`${l.text} ${u.pathname}`)) continue
        const key = u.pathname + u.search
        const shape = shapeOf(key)
        if (seen.has(key) || queue.includes(key) || (shapes.get(shape) || 0) >= 2) continue
        shapes.set(shape, (shapes.get(shape) || 0) + 1)
        queue.push(key)
      } catch {
        // Not a web link.
      }
    }
  }
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, `${JSON.stringify({ role, at: new Date().toISOString(), pages }, null, 2)}\n`)
})
