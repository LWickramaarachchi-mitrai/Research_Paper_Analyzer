---
name: qa-heal
description: "qa-healer's procedure: find the root cause of a failing test and apply the smallest safe fix, or draft an application defect. Never weakens assertions."
user-invocable: false
---

# Heal a failing test

Input from qa-lead: a TC ID and the run folder of the failed `qa:run`.

## 1. Look before changing anything

1. `npm run qa:scenarios -- doc-sync --tc <ID>`. If it says CHANGED, don't heal: the spec is out of date with its doc. Report it to qa-lead (qa-generator updates the spec first).
2. `npm run qa:explain -- --run <run folder> --tc <ID>`: the failing step, the masked error, screenshots, the PDF, the record number.
3. Read the spec, the page-object methods it calls, and the approved doc (the doc is the truth). `npm run qa:context -- --tc <ID>` gives the paths.
4. Reproduce with `test_debug`, giving `locations: ["<spec file>"]`. Inspect the page with `browser_snapshot`, the console and the network list.

## 2. Pick the root cause

| Cause | What to do |
|---|---|
| Locator | A better locator (role, label, placeholder, text), put in the page object |
| Timing | A web-first wait (`toBeVisible`, `toHaveText`, `expect.poll`); never `waitForTimeout` |
| Navigation | Fix the path or menu step |
| Test logic | Fix the step so it matches the approved doc |
| Test data | Use the data file and `test-data.md`; don't rely on old records |
| A reworded message | A key-word pattern (`keyWords()`), and fix the text in `app-map.md`. Not a defect. |
| Environment | The QA app is down, a user is locked, the network is slow: change nothing; report it |
| Business rule change | Stop and ask: the doc must be updated and approved again first |
| **Application defect** | The app doesn't do what the approved doc says: **don't change the test**; draft a defect (step 4) |

## 3. Fix (test problems only)

- The smallest change that fixes the root cause. Keep the TC ID, title, tags and the team's style.
- **Forbidden:** removing, commenting out or loosening assertions; `toBeTruthy()` instead of a real check; `test.skip`, `test.fixme`, `test.only`; `waitForTimeout`; a password, URL or IP address.
- Then: `npm run qa:check -- <spec file>` (the assertion guard compares with the last commit), then `npm run qa:run -- --tc <ID>`. Report the result and the PDF path.
- At most 3 tries per test, then stop and report.

## 4. Application defect

1. `npm run qa:defects -- new --tc <ID> --run <run folder>`. If it lists possible duplicates, stop and report them.
2. Fill in the draft: Expected (from the approved doc, with its path), Actual (the exact message or status), Steps to reproduce (role aliases), Impact, severity and priority.
3. `npm run qa:defects -- index`.
4. Say clearly the defect is a **draft** for a QA engineer to confirm.

## Report

The root cause, the files changed (or the defect file), the `qa:check` and `qa:run` results, what changed in the knowledge base, and the remaining risk.
