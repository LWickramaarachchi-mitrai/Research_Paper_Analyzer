---
name: qa-setup
description: "Set up the QA harness for this project: scan the code, learn the live app and the client sheet, propose settings with evidence, get the person's yes in chat, then write and verify everything. Also re-run when the project or the sheet layout changes."
---

# Set up the QA harness

The goal: after this, a QA person only fills in the client sheet and asks qa-lead to automate. Work in plain language. The person is new to the harness. Keep a todo list of the phases below.

**An empty repo is normal.** A repo that holds only the harness (`.github/`, `qa/`), a client sheet and a README is a new QA project: the app is the live QA site, not code in this repo. Never stop because there is no app code or no `package.json`. The bootstrap creates what is missing.

**Run every command yourself.** Never ask the person to run one, except `record-login`. The read-only steps need no approval; ask only at the checkpoints below.

**Which command form to use.** Before the bootstrap there may be no `package.json`, so `npm run …` can't work yet. Until then run the scripts with node: `node qa/scripts/setup.cjs <command>` and `node qa/scripts/scenarios.cjs <command>`. After the bootstrap, `npm run qa:setup -- <command>` works too. Every "Next:" line the script prints uses the form that works now. Below, `qa:setup <command>` means either form.

**Approval rule (every checkpoint).** Show the tables that `npm run qa:setup -- check-proposal` prints. Add your recommendation and the evidence for each item (file:line, or the page you saw). Explain each item in the words of `qa/templates/explanations.md`. Ask one question. Apply only the exact hash the script printed, only after a clear yes. If you change the proposal after the yes, show it again.

## 0. Where are we?

1. Run `node qa/scripts/setup.cjs status`. If setup is done, this is an **update**: go to "Update" at the end.
2. The guard is in "log" mode during setup (no `qa/config/qa.json` yet means log mode). If `qa/config/qa.json` says "enforce", setup can't write files: ask the person to set it to "log" for the setup, or to run each apply command in their own terminal.

## 1. Read the project

1. Run `node qa/scripts/setup.cjs scan`, then `node qa/scripts/setup.cjs draft`. The draft is `qa/state/setup/proposal.json`. In a new project the scan finds little: that is expected. Fill the gaps from the README, the client sheet and the person's answers.
2. Read, and note the evidence:
   - `package.json` scripts and packages; the team's Playwright config (if any); the README.
   - The login helper and the login file the scan found. Learn the role names. Never print a value.
   - 3 to 5 existing specs: imports, fixtures, how they log in, their title format, TC IDs and tags.
   - The page objects, test data folders and CI workflows.
3. Decide and fill the proposal:
   - `kind`: `existing` (Playwright tests exist: adopt them) or `new`. Another test tool (Cypress, Selenium) means `new`, with Playwright in its own folder; never touch those tests.
   - `qa.baseUrl` and `qa.allowedHosts`: from the candidates (the README counts). If none was found, ask the person for the QA address.
   - `login.roles` in a new project: take the roles from the client sheet (its role column, or the titles, e.g. "Reviewer approves…"), then confirm them with the person.
   - `login.style`: `team-helper` when the team has a login helper the tests use; `form` when there is none; `storage-state` for MFA or single sign-on.
   - `login.roles`: every role alias, with a plain label. `login.credentials`: the team's login file, or `qa/secrets/logins.local.json` when there is none.
   - `app.name`, `teamTestScripts`, `folders` (keep the team's folders), `playwright.channel` (blank unless the browser download is blocked).
   - Existing project: keep the team's naming (`tcId.regex`, `tcId.titleFormat`, `tcId.digits`, `tags.always` empty unless every test has a tag).

## 2. Checkpoint A, then the bootstrap

1. Run `node qa/scripts/setup.cjs check-proposal --stage bootstrap`. Fix any problem it lists.
2. Show the tables with your recommendations. The person must confirm the QA address. Explain: `setup-bootstrap`, `qa-address`, `login-style`, `team-file-change`. Ask one question.
3. After the yes: `node qa/scripts/setup.cjs apply --stage bootstrap --approved <hash>`. It creates `package.json` if needed, adds the `qa:*` scripts, and installs the packages and the browser. From here on, `npm run qa:setup -- …` works.
4. Logins:
   - `harness-file` and no file yet: ask the person to paste, for each role, the username and password of a test account. Write them to `qa/secrets/logins.local.json` as `{ "<role>": { "username": "…", "password": "…" } }`. Don't repeat them in chat.
   - `form` style: run `npm run qa:setup -- login-page`. Put the suggested locators in `proposal.login.form`, show them, and after a yes run check-proposal and apply the bootstrap again.
   - `storage-state` style: the person runs `npm run qa:setup -- record-login --role <role>` in their own terminal, once per role, and logs in in the window that opens.
5. Ask the person to start the browser server: Command Palette → "MCP: List Servers" → `playwright-test` → Start (trust it if asked). If the agents or skills don't show up, reload the window.
6. Run `npm run qa:setup -- login-test`. For a failure, follow "Try before you ask": the logins, the login locators (`login-page`), the QA address. Then ask.

## 3. Learn the app

1. For each role: `npm run qa:setup -- crawl --role <role>`. Read `qa/state/setup/crawl-<role>.json`. It never fills or submits forms.
2. Open the main screens with the browser tools: `planner_setup_page` with `seedFile` set to the role's seed (see `qa:context` or the seeds folder) and `project` set to the Playwright project name. Look at menus, forms, tables, messages and waits.
3. With the person's yes, walk one create → submit flow, to learn the flow steps, the messages and the record number. Use `browser_fill_form`, `browser_type`, `browser_click` and `browser_select_option`; never `browser_run_code_unsafe` or `browser_evaluate`.
4. Write what you learned (date each line):
   - `qa/knowledge/app-map.md`: screens, how to reach them, key elements with working locators, messages, waits.
   - `qa/knowledge/roles.md`: each role, what it can see and do (compare the crawls).
   - `qa/knowledge/flows.md`: each flow with an id, its steps, and who does each step.
   - `qa/knowledge/test-data.md`: safe values the app accepts.
   - `qa/knowledge/decisions.md`: each setup decision and who approved it.
5. Put in the proposal: `records` (the app's record numbers, e.g. `REQ-\d{6}`), `app.version` (a locator and pattern for the version on the page), and any sign-in host. A new host must go into `qa/config/qa.json`: a person adds it there (show the exact line).

## 4. The client sheet, areas and naming

1. For each sheet in `qa/scenarios/source/`: `npm run qa:scenarios -- inspect <file> --source <short name> --draft`. Check the draft in `qa/state/sheets/`: the header row, which column is which, fill-down groups, steps on several rows, and the row key (the client's ID column if there is one). Fix it, then copy it into `proposal.layouts`.
2. Areas (`proposal.areas`): one per group or module of rows. For each: `area_id`, `source`, `match_group` (and `match_title` if needed), `spec_folder`, `docs_folder` (just the folder name under the test-case docs folder, e.g. `requests`), `tc_prefix`, `tags`, `roles` (first = the usual login), `page_objects`, `flows`.
   - Existing project: use the team's folders and TC series (see the scan's `tcIdShapes` and the spec folders).
   - New project: recommend `<test folder>/<area>`, a prefix like `TC_<ABBR>_`, and a tag like `@<area>`.
3. New project naming: recommend `tcId.regex` `TC_[A-Z0-9_]+`, `titleFormat` `{tags} @{id} - {name}`, `digits` 3, `tags.always` `["@regression"]`.

## 5. Checkpoint B, then the full stage

1. Run `npm run qa:setup -- check-proposal --stage full`.
2. Show its tables, plus a short summary of what you learned (screens per role, flows, record numbers). Explain `setup-full`, `sheet-layout`, `area`, `knowledge`. Ask one question.
3. After the yes: `npm run qa:setup -- apply --stage full --approved <hash>`.
4. Run `npm run qa:scenarios -- import`.
5. Existing project: run `npm run qa:scenarios -- link`. Read each candidate test and set the decision in `qa/state/link-candidates.csv`: linked, weak or missing. Show one table, explain `link`, ask one question. After the yes: `npm run qa:scenarios -- link --approved qa/state/link-candidates.csv`.
6. Run `npm run qa:scenarios -- docs`.

## 6. Verify and finish

1. Run `npm run qa:setup -- verify`. Fix each FAIL ("Try before you ask"), then run it again.
2. Existing project: run one linked test with evidence: `npm run qa:run -- --tc <ID>`. Show the PDF path.
3. Report in one short table what was set up, then what you learned, then the person steps that are left:
   1. Switch the guard on: in `qa/config/qa.json`, set `"mode": "enforce"`.
   2. If VS Code still asks to approve the `npm run qa:` commands, add the Always-Allow setting from `qa/README.md`.
   3. Review `git diff`, then commit.
4. End with: "Put the client sheet in `qa/scenarios/source/` and ask qa-lead, for example: Automate rows 2-10."

## Update (setup already done)

- Run `npm run qa:setup -- scan`. Compare the facts with `qa/state/setup/proposal.json` (if it's missing, run `draft --force` and fill it from `qa/config/project.json`).
- Show only what changed, as one table, and ask one question.
- Apply needs log mode. In enforce mode, give the person the exact apply command to run in their own terminal.
- A new sheet layout or new areas: steps 4 and 5 only.
