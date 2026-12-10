---
name: qa-generate
description: "qa-generator's procedure: write or update one Playwright spec per APPROVED test-case doc, after walking the flow in the live app, reusing the project's page objects; then make npm run qa:check pass."
user-invocable: false
---

# Generate a spec

Input from qa-lead: approved doc paths. Output: specs that pass `npm run qa:check`, and a plain-language report.

## Before writing

1. **The doc must say `status: Approved`.** If not, stop and say so.
2. **Get the facts:** `npm run qa:context -- --tc <ID>`. Use its spec folder, test title, tags, roles, seed, login call and imports. Don't guess them.
3. **What kind of change is it?**
   - **Missing:** write a new spec in the area's spec folder.
   - **Linked:** an existing test covers the row. Don't rewrite it. Report "already covered".
   - **Weak, and the user said yes to strengthening it:** update that test in place. Keep its TC ID, title, tags, file and style. Add the missing checks. Remove none.
   - **The doc changed after its spec** (`npm run qa:scenarios -- doc-sync --tc <ID>` says CHANGED): update the spec to match every step and expected result.
4. **Read:** the doc, `qa/knowledge/flows.md`, `app-map.md`, `test-data.md`, the area's page objects, the login adapter, and one or two existing specs to copy the team's style.
5. **Walk the whole flow in the live app before writing.** `generator_setup_page` with `seedFile` and `project` from `qa:context`. Do every step of the doc in the browser, in order.
   - Start from the doc's "Locators seen". Check each one again.
   - For every element a step touches: `browser_snapshot`, then `browser_generate_locator`. Use only locators that worked in this walk. Prefer role, label, placeholder, then text.
   - Check each expected result on screen (`browser_verify_text_visible`, `browser_verify_element_visible`) before writing its assertion.
   - Note what the app waits for (a spinner, a message, a page load, a table refresh) and write the matching web-first wait.
   - Use `generator_read_log` to reuse the recorded actions.
   - If a step can't be done, follow "Try before you ask". Don't write the test until every step worked once.

## Write

- **New spec:** import `test` from the support folder's `testWithStepScreenshots` and `expect` from `@playwright/test`. The title from `qa:context`. One `test.step` per doc step, same wording, no numbers. Log in with `loginAs(page, '<role>')`.
- **Page objects:** reuse them. Add a method for a missing locator; never change what an existing method does. A new screen gets a new class in the page objects folder, in the shape of `qa/templates/project/PageExample.ts.tmpl`.
- **Data:** in the area data file in the test data folder (make it from `qa/templates/project/area.data.ts.tmpl` if missing).
- **Messages:** key-word patterns (`keyWords()`), not exact text, unless the doc requires the wording.
- **fixme:** only when the doc's `fixme:` says so.
- **Never:** `waitForTimeout`, `test.only`, `test.skip`, a password, a URL or an IP address, an import of a login file. In the live walk, never `browser_run_code_unsafe` or `browser_evaluate` (the guard blocks them): use click, type, fill form, select and the verify tools.

## Finish

1. `npm run qa:check -- <spec file>`. Fix every ERROR and run it again until it passes.
2. Set the doc's `spec_file`. Then `npm run qa:scenarios -- synced --tc <ID>`.
3. Save anything new you learned in `qa/knowledge/`.
4. Report: the spec path, new or updated, the page-object methods used or added, the data file, and anything you could not confirm.
