---
applyTo: "{{qa:docsGlob}}"
---

# Rules for test-case docs

- **Template:** `qa/templates/test-case.md`. Keep the front-matter keys. `npm run qa:scenarios -- docs` writes the Draft; the planner fills it.
- **Steps:** one action and one exact, checkable expected result per step. Use role aliases, never names. Use values from `qa/knowledge/test-data.md` or the area data file.
- **Flow:** pick a flow id from `qa/knowledge/flows.md` when one fits, and follow its steps. Write any difference from the sheet under Notes.
- **Existing tests:** a doc for a linked test describes what that test should prove. When the test is weaker than the doc, say so under Notes (the test is strengthened only after a yes).
- **Status:** `Draft` until a QA engineer approves it in chat. Then `Approved`, with `approved_by` and `approved_on`. Then `Automated` once its test passed.
- **waiting_for:** what must be answered before approval or the build. **fixme:** the reason a test must stay `test.fixme`.
- **Locators seen:** list each element the planner used, and how it found it.
