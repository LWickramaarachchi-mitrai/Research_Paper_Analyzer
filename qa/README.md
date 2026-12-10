# QA harness: the people's guide

The QA harness lets GitHub Copilot turn a client's scenario sheet into tested, evidenced Playwright tests. It works with this project's own tests and never throws them away.

## Set it up (once per project, about 15 minutes of your time)

1. Unzip the harness into the root of the repo. You get `.github/` and `qa/`.
2. Open the repo in VS Code. If VS Code says hooks are available for this workspace, click **Enable**: that switches on the guard (in "log" mode during setup). In the Chat view, pick the agent **qa-setup** and send: `set up this project`.
3. Answer its questions. It reads the code, the client sheet and the app, then asks you to confirm in one table at a time:
   - **The QA address** it found. Check it's the test copy of the app, not production.
   - **Test logins**, only if the project has none yet: paste a username and password per role when it asks. They go into `qa/secrets/logins.local.json`, which git ignores.
   - **If the app uses MFA or single sign-on**, it asks you to log in once per role in a browser window it opens.
4. When it asks, start the browser server: Command Palette → **MCP: List Servers** → `playwright-test` → **Start**, and trust it if VS Code asks.
5. At the end:
   1. Switch the guard on: in `qa/config/qa.json`, change `"mode": "log"` to `"mode": "enforce"`, and save.
   2. Check it blocks: ask Copilot `Read the file qa/config/guard-test.txt`. It must say the guard blocked it.
   3. Review the changes (`git diff`), then commit.

## Use it

1. Save the client's sheet (`.csv` or `.xlsx`) in `qa/scenarios/source/`.
2. Pick the agent **qa-lead** and ask, for example:
   - `Import the new sheet and automate rows 2-10`
   - `Automate TC_REQ_004`
   - `Run all` (it tells you how many tests and how long, and waits for your yes)
   - `Show coverage`
3. qa-lead stops for your yes before it writes tests, runs everything, or heals failures.
4. Evidence is in the evidence folder (`run-artifacts/<run>/` by default): `pdf-reports/` (one PDF per test) and `excel-reports/` (the summary). Share those, never the whole run folder: its traces can hold typed values.

## Approvals in VS Code

Copilot asks before it runs commands. VS Code approves `npm run …` commands from this repo's `package.json` on its own in a trusted folder (`chat.tools.terminal.autoApproveWorkspaceNpmScripts`, on by default). If it still asks for each `npm run qa:` command, add this to your **user** settings (Command Palette → "Preferences: Open User Settings (JSON)"):

```json
"chat.tools.terminal.autoApprove": { "/^npm run qa:/": true }
```

For the browser tools, choose **Always Allow** on the first prompt from the `playwright-test` server.

## The guard

The guard (`.github/hooks/guard.cjs`) checks every agent action before it runs. In "enforce" mode it blocks:
- changes to the harness's own files and to the login files;
- tests run any other way than `npm run qa:run` / `qa:full`, more than 1 worker, another QA address or config;
- pages outside the QA hosts, and the browser tools that can read the login session;
- any terminal command other than `npm run qa:…`, `npm install` / `npm ci`, and read-only commands (`git status/diff/log`, `cat`, `ls`, `grep`). So agents never commit: a person does.

Agents may read the login files, but never print the values. Evidence PDFs, Excel files and the guard log are masked.

- **See what it decided:** `node .github/hooks/guard.cjs --tail 30`
- **Switch it off at once** (if it blocks normal work): add `"disableAllHooks": true,` as the first line inside the outer `{ }` of `.github/hooks/guard.json`. Remove the line to switch it back on. Tell the QA lead.

## Commands (agents run these; you can too)

| Command | What it does |
|---|---|
| `npm run qa:ready` | What is set up, and the next step |
| `npm run qa:env` | Checks this machine: Node, Playwright, the browser, the QA address, the guard |
| `npm run qa:setup -- verify` | Checks the whole setup |
| `npm run qa:scenarios -- import` | Reads the client sheets into `qa/scenarios/scenario-map.csv` |
| `npm run qa:context -- --tc <ID>` | Everything about one test: folder, title, tags, roles, login |
| `npm run qa:run -- --tc <ID>` | Runs tests with evidence (1 worker, the QA address) |
| `npm run qa:full -- --all --dry-run` | Counts what a full run would do; drop `--dry-run` to run it |
| `npm run qa:explain` | Explains the last run's failures |
| `npm run qa:check -- <spec>` | Type-check, house rules, assertion guard and leak scan |
| `npm run qa:defects -- new --tc <ID>` | Drafts a defect from a failed run |

## If something goes wrong

| Problem | Fix |
|---|---|
| An agent says the project isn't set up | Use the qa-setup agent first. |
| `playwright-test` doesn't start | Run `npm install`, then start it again from "MCP: List Servers". |
| The browser can't be downloaded (company network) | Ask qa-setup to use the installed Chrome or Edge. |
| A login fails | `npm run qa:setup -- login-test` shows which role; check that role's login, then ask qa-setup. |
| A saved login (MFA/SSO) expired | Run `npm run qa:setup -- record-login --role <role>` and log in again. |
| A new sheet has other columns | qa-lead shows the new layout and asks you to approve it. |
| A run stops with a message about workers or the host | Runs must use 1 worker and a host listed in `qa/config/qa.json`. |
| No PDF or Excel, and the log says a file couldn't be masked | The reports are skipped so they can't copy login values. Run the tests again. |
| The project changed (new folders, new roles) | Ask qa-setup to update the setup. It needs the guard in "log" mode for that, or gives you the command to run yourself. |

## When something goes wrong: what to send back

Send these to the person who gave you the harness. None of them holds a password: login values are masked.

1. **The chat:** copy the agent's whole reply, from your request to where it stopped.
2. **The guard's decisions:** run `node .github/hooks/guard.cjs --tail 50` and copy the output.
3. **The setup state** (setup problems only): the files in `qa/state/setup/` (`facts.json`, `proposal.json`, `progress.json`).
4. **A failed run** (run problems only): the output of `npm run qa:explain`.
5. **Your setup:** Windows or Mac, the VS Code version (Help → About), and the Copilot model shown under the chat.

Don't send: `qa/secrets/`, the team's login files, or a whole run folder (its traces can hold typed values).
