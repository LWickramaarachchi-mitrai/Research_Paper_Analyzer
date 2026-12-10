---
applyTo: "{{qa:pagesGlob}}"
---

# Rules for page objects

- **Reuse first.** Read the project's page objects before writing a new one. Extend a class with a new method; never change what an existing method does, because existing tests depend on it.
- **One class per screen or workflow.** A new one follows `qa/templates/project/PageExample.ts.tmpl`.
- **Methods:** one meaningful action each, with a readable name. Never put a password or other typed secret in a step name.
- **Locators:** stable ones (role, label, placeholder, text), kept as `readonly` fields or small locator functions. Use `browser_generate_locator` in the live app.
- **Waits:** web-first checks (`toBeVisible`, `toHaveText`). Never `waitForTimeout`.
- **Messages:** match by key words (`keyWords()` from the support folder's `messageMatch.ts`).
- **Knowledge:** when you add or fix a locator, update `qa/knowledge/app-map.md` too.
