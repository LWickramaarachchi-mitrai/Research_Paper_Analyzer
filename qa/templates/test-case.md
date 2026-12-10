---
tc_id: "<TC ID>"
source: "<sheet source, e.g. uat>"
scenario_key: "<from the scenario map>"
sheet_row: "<source:row>"
client_id: "<the client's own ID, if the sheet has one>"
sheet_scenario: "<exact title from the client sheet>"
area: "<area id from qa/knowledge/areas.csv>"
flow: ""                 # a flow id from qa/knowledge/flows.md
roles: [<role alias>, <role alias>]
tags: "<tags>"
priority: Medium         # High | Medium | Low
status: Draft            # Draft -> Approved (by a QA engineer) -> Automated
approved_by: ""
approved_on: ""
spec_file: ""
spec_synced: ""          # set by npm run qa:scenarios -- synced, when the spec matches these steps
replaces: ""             # a weak existing test this one strengthens in place (file:line)
waiting_for: ""          # what must be answered before approval or the build
fixme: ""                # reason the test must stay test.fixme for now
---

# <TC ID> - <Name>

## Purpose

One or two sentences: which business rule this test proves.

## Preconditions

- **Users** (role aliases only): …
- **Data** (from `qa/knowledge/test-data.md` or the area's data file): …

## Steps

| # | Action | Expected result |
|---|---|---|
| 01 | Log in as `<role>` | <what the app shows after login> |
| 02 | … | … |

## Final check

Who logs in, which page or tab is opened, which status or value is shown, and anything else that proves the flow ended correctly.

## Notes

Open questions, and any gap between the client sheet and the app.

### Locators seen

The planner lists each element it used and how it found it (role and name, label or placeholder). qa-generator starts from these.
