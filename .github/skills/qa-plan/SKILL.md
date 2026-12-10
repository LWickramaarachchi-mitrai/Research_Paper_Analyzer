---
name: qa-plan
description: "qa-planner's procedure: fill and check Draft test-case docs in the live app, fill the knowledge files, and set Approved only after the user approved. Never writes tests or runs suites."
user-invocable: false
---

# Plan test-case docs

Input from qa-lead: doc paths (and new TC IDs). Output: Draft docs filled from the live app, and a plain-language report with every open question.

## Read first

- `npm run qa:context -- --tc <ID>` for each doc: area, roles, seed, flows.
- `qa/knowledge/flows.md`, `app-map.md`, `roles.md`, `test-data.md`, `decisions.md`.
- The linked existing spec, if the doc names one. It shows what the team already checks. Treat it as a hint, not the truth.
- Empty knowledge shells (a new project): fill them from the live app first, marked Draft. A QA engineer reviews them in git.

## Check in the live app

- Start logged in: `planner_setup_page` with `seedFile` (from `qa:context`) and `project` (the Playwright project name). Never without a seed.
- Look at what the doc needs: the screens, labels, placeholders, buttons, dialogs, messages, and the page or status where the flow ends.
- You may create at most one record per area to see the later screens. Write its record number under Notes.
- Stay on the QA hosts. Don't change records that aren't yours.
- Follow "Try before you ask" in `.github/copilot-instructions.md` for anything you can't find.

## Write the doc

- **Steps:** one action and one exact, checkable expected result each. Keep the sheet's steps when it has them, corrected to what the app really does. Pick a flow from `flows.md` when one fits.
- **Data:** concrete values from `test-data.md` or the area data file. Never real-looking personal data.
- **Linked existing test:** describe what the row needs. If the test checks less, say so under Notes ("weak: does not check …").
- **Locators seen:** for each step, the element and how you found it (role and name, label or placeholder).
- **Notes:** every gap or question. Before you list a gap, follow "Try before you ask".
- **Front matter:** keep `status: Draft`. Set `tc_id` if it was TBD (from `qa:context`).
- **Approval:** only when qa-lead says the user approved, set `status: Approved`, `approved_by` and `approved_on`. Change nothing else. After a passing run, qa-lead may ask you to set `status: Automated`.
- **Knowledge:** save anything new in `qa/knowledge/` (see "Keep the knowledge base up to date").

## Never

- Use `browser_run_code_unsafe`, `browser_evaluate` or the cookie and storage tools. The guard blocks them; use click, type, fill form, select and the verify tools.

- Write or edit specs or page objects. Run tests. Change harness files.
- Put a password in a doc.
