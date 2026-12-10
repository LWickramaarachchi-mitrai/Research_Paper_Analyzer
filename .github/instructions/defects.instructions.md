---
applyTo: "{{qa:defectsGlob}}"
---

# Rules for defects

- **One file per defect,** in the format of `qa/templates/defect.md`. Create drafts with `npm run qa:defects -- new --tc <TC ID> [--run <run folder>]`. It fills the facts from the run and checks for duplicates first.
- **A defect is an application problem only.** Locator, timing, test-data and environment problems are not defects; the healer fixes the test or reports the environment.
- **Fill in:**
  - **Expected:** from the approved test-case doc; give its path.
  - **Actual:** the exact message or status.
  - **Steps to reproduce:** use role aliases.
  - **Impact**, then severity and priority.
- **Status:** a draft stays `Open` until a QA engineer confirms it. Then run `npm run qa:defects -- index`.
- Never paste a password into a defect.
