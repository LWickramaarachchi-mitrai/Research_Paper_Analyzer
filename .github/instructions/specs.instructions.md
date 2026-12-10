---
applyTo: "{{qa:specsGlob}}"
---

# Rules for Playwright specs

Run `npm run qa:context -- --tc <TC ID>` first. It prints the spec folder, the title, the tags, the roles and seed, the login call and the imports for this project.

- **New specs:**
  - Import `test` from the support folder's `testWithStepScreenshots` and `expect` from `@playwright/test`. The wrapper numbers each `test.step` and screenshots it for the evidence PDF.
  - Title: the project format from `qa:context` (it puts the TC ID and the tags in the right place), at most the length in the settings.
  - One `test.step` per step of the approved doc, with the same wording and no numbers.
  - Log in with `loginAs(page, '<role alias>')` from the login adapter. Never import a login file, and never type a password, a URL or an IP address.
- **Existing (legacy) specs:** keep them as they are until they fail. Don't change their title format, tags, imports or style. Fix with the smallest change. Strengthen a weak one only after a yes, in place, with the same TC ID.
- **Data:** values go in the area data file in the test data folder, taken from `qa/knowledge/test-data.md`. Never use real-looking personal data.
- **Page objects:** reuse the project's page objects. If a locator is missing, add a method to the page object; don't use inline XPath.
- **Waiting:** never `waitForTimeout`. Use web-first assertions (`toBeVisible`, `toHaveText`, `toHaveURL`) and `expect.poll(…, { timeout })` for slow lookups.
- **Assertions:**
  - Check the business outcome: the message, the status, the record number.
  - Never `toBeTruthy()` on something you could assert directly.
  - **Messages:** match by key words with `keyWords('<message>')` from the support folder's `messageMatch.ts`. Use exact text only when the doc says the wording itself is required.
- **Locators:** prefer `getByRole` → `getByLabel` → `getByPlaceholder` → `getByText` → CSS → XPath. Avoid generated class names and position-only selectors.
- **When done:** run `npm run qa:check -- <spec file>` and fix every ERROR. Then `npm run qa:scenarios -- synced --tc <TC ID>`.
