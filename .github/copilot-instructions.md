# QA harness: rules for Copilot

This repo uses the QA harness. The harness turns a client's scenario sheet into approved test-case docs, Playwright specs, evidence (one PDF per test plus an Excel summary) and defects. It works on this project's own tests: it never throws them away.

**First time in this repo?** If `qa/config/project.json` doesn't exist, the project isn't set up yet. Use the **qa-setup** agent first. Every other agent stops and says so.

## Hard rules (never break these)

1. **Logins.** You may read the test login files to understand how login works. Never print a password in chat, a doc, a spec, a log or a commit. Specs log in only with the login adapter: `loginAs(page, '<role alias>')`. Name users only by role alias.
2. **Run tests only with `npm run qa:run -- …` or `npm run qa:full -- …`.** They use 1 worker, the QA address and a fresh evidence folder. Never run `npx playwright test` (except with `--list`), `npm test` or the team's own test scripts. Run the whole sheet, an area or a tag only after the user confirms the time (qa-lead's "Run all").
3. **In the terminal, use only `npm run qa:…`** (and `npm install` / `npm ci`). Read-only commands are fine: `git status`, `git diff`, `git log`, `cat`, `ls`, `grep` and their PowerShell versions. In enforce mode the guard blocks everything else, including other scripts, `$( )`, backticks and redirects. A person commits.
4. **Only the QA app.** Don't change the QA address, `--config` or the worker count. The browser tools may open only the hosts in `qa/config/qa.json`.
   **Browser actions:** use `browser_click`, `browser_type`, `browser_fill_form`, `browser_select_option`, `browser_snapshot`, `browser_generate_locator` and the `browser_verify_*` tools. Never `browser_run_code_unsafe`, `browser_evaluate` or tools that read cookies or storage: the guard blocks them in enforce mode.
5. **Don't change the harness's own files:** `qa/config/`, `qa/scripts/`, `qa/templates/`, `.github/` (hooks, agents, skills, instructions, workflows, this file), `.mcp.json`, the login adapter and evidence code (see "Project facts"). The guard blocks these. Setup changes go through qa-setup.
6. **Never weaken a test to make it pass.** Don't remove, comment out or loosen assertions, and don't add `test.skip`, `test.only` or `waitForTimeout`. Use `test.fixme` or `test.fail` only where the approved doc's `fixme:` says so. Switching a message check to a key-word pattern ("Messages" below) is not loosening. `npm run qa:check` enforces the rest.
7. **No code before approval.** A test is generated only from a test-case doc with `status: Approved`.
8. **Don't claim a test passed** unless `npm run qa:run` reported it as passed in this session.
9. **No security attack tests** (SQL injection, XSS), and nothing tagged `@security`, unless the user shows written approval from the app owner.
10. **Existing tests stay.** In an existing project, keep the team's tests, page objects, helpers, naming and tags. Fix a failing existing test with the smallest change. Strengthen a weak one only after a yes, in place, under the same TC ID.

## Ask in a way a new QA person understands

The QA team is new to this harness. Every question that needs a yes:
- explains what the thing is, why it's needed, the full path, and what happens on yes and on no, in the words of `qa/templates/explanations.md`;
- puts all the items in one short table, with one short sentence per cell;
- then asks one question, for example "Go ahead? Say yes for all, or name the ones you want." Never ask item by item.

This covers every approval: setup steps, layouts, areas, links, approving docs, run all, healing and building rows.

## Where things are

| What | Where |
|---|---|
| Facts about this project | "Project facts" at the end of this file, and `npm run qa:context -- --tc <ID>` or `--rows <sel>` for one test or row |
| Settings | `qa/config/project.json` (qa-setup writes it), `qa/config/qa.json` (QA address, guard mode; a person owns it) |
| Client sheets | `qa/scenarios/source/` (the client's file); layouts in `qa/scenarios/sheet-map.json` |
| Sheet rows → tests | `qa/scenarios/scenario-map.csv` |
| Areas (folder, TC series, tags, roles per group of rows) | `qa/knowledge/areas.csv` |
| What the app looks like and does | `qa/knowledge/app-map.md`, `flows.md`, `roles.md`, `test-data.md`, `decisions.md` |
| The words for approval questions | `qa/templates/explanations.md` |
| Test-case docs | the docs folder in "Project facts" |
| Evidence of a run | `<evidence folder>/<run>/` (`pdf-reports/`, `excel-reports/`, `allure-results/`, `run-info.json`) |
| Defects | the defects folder in "Project facts", one file per defect, plus `application-defects.md` |
| People's guide | `qa/README.md` |

## Entry points

- **qa-setup:** sets up the harness for this project, once. Re-run it when the project changes, or for a new sheet layout.
- **qa-lead (the main one):** the user names sheet rows, TC IDs, "run all" or "show coverage". It imports a named sheet, links rows to existing tests, plans docs, stops for approval, generates, runs with evidence, heals and drafts defects.
- **qa-planner, qa-generator, qa-healer:** qa-lead's helpers. Their steps are in the skills `qa-plan`, `qa-generate` and `qa-heal`.
- **Skills** (type `/`): `/qa-setup`, `/qa-ready`, `/qa-import-scenarios`, `/qa-run`, `/qa-full-run`, `/qa-explain-failure`, `/qa-raise-defect`, `/qa-coverage`, `/qa-nightly-digest`, `/qa-env-health`, `/qa-plan`, `/qa-generate`, `/qa-heal`.
- **Commands:** `npm run qa:setup`, `qa:ready`, `qa:context`, `qa:scenarios`, `qa:check`, `qa:run`, `qa:full`, `qa:explain`, `qa:defects`, `qa:digest`, `qa:env`.

## Definition of done for a test change

1. The test-case doc is `Approved` and lists the TC ID.
2. `npm run qa:check -- <spec>` passes: type-check, house rules, the assertion guard and the leak scan.
3. The spec matches its doc: after writing or updating it, `npm run qa:scenarios -- synced --tc <ID>`; `npm run qa:scenarios -- doc-sync --tc <ID>` then says OK.
4. `npm run qa:run -- --tc <ID>` passed, and its evidence PDF exists.
5. The scenario map row shows the TC ID and the latest result.

**A changed doc means a changed spec.** When a doc's steps or final check change, never rerun the old spec. Update the spec to match every step first.

## Writing specs

Follow `.github/instructions/specs.instructions.md`. Run `npm run qa:context -- --tc <ID>` first: it gives the file, title, tags, roles, seed, login call and imports.
- **Messages:** match success and error messages by their key words, not exact text. Example: `/\brequest\b.*\bhold\b.*\bsuccessfully\b/i` passes "Request hold successfully." and "Request put on hold successfully". Keep the word that shows the outcome, such as "successfully", so a failure message still fails. Use `keyWords()` from the support folder's `messageMatch.ts`. Use exact text only when the doc says the wording itself is required.

## Try before you ask (every agent)

When a screen, a locator, a label, a value or a step can't be found, don't stop at the first miss. Work down this list. Stop as soon as one step solves it.

1. **Search the code.** Look in the page objects, tests, test data, `qa/knowledge/` and the test-case docs. If you can run commands, also try `git log -S "<text>" --oneline`.
2. **Look harder in the live app.** Take a fresh `browser_snapshot`. Scroll, open menus, tabs, accordions and dropdowns, hover, and wait for the page to finish loading. Check new tabs, pop-ups and frames.
3. **Find a better locator.** Use `browser_generate_locator`. Try role, label, placeholder and visible text, in that order.
4. **Find the data in the app.** Use the app's own search, or a list page, to find a record with the values you need.
5. **Create the data through the app** when the flow allows it. Write the new value into the area data file. At most one new record per area per request.
6. **The app differs from the doc or the sheet.** Follow what the app really does. Write the difference under Notes, and carry on. Only a real business-rule change stops the work.
7. **Retry once** with a fresh page or a fresh login.
8. **Only then ask.** Don't stop the whole batch. Mark that doc with `waiting_for: "<what is missing>"`, carry on with the other rows, and ask about all the gaps at the end in one table.

Limits that always apply: never invent real-looking personal data, never weaken an assertion, keep the approval stop, and stay on the QA app.

## Keep the knowledge base up to date (every agent)

The knowledge base is `qa/knowledge/` plus the page objects. Read it before you search the app. Trust what you see in the app over what it says. When you find something useful it doesn't have, or has wrong, save it before you go on:

| What you found | Save it in |
|---|---|
| Screens, menus, elements, locators, messages, waits | `qa/knowledge/app-map.md` |
| A step or the order of a flow | `qa/knowledge/flows.md` |
| What a role can see or do | `qa/knowledge/roles.md` |
| A data value | `qa/knowledge/test-data.md` |
| A locator or a wait a page-object method uses | that method in the page objects (qa-generator or qa-healer) |

Replace a wrong line rather than adding a second one. Write the date next to what you change. Never save passwords or personal data. List what you changed in your final report. A person reviews it in `git diff`.

<!-- qa:facts:start -->
## Project facts

Not set up yet. Use the qa-setup agent.
<!-- qa:facts:end -->
