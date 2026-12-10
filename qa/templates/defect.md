---
id: DEF-YYYYMMDD-NNN
title: "<short summary of what is wrong>"
status: Open             # Open | In progress | Fixed | Verified | Closed | Rejected
severity: Medium         # Critical | High | Medium | Low
priority: P2             # P1 | P2 | P3
module: "<the area or module>"
area: "<area id from qa/knowledge/areas.csv>"
tc_id: "<TC ID>"
sheet_row: "<source:row>"
failing_test: "<spec file> › <test title>"
classification: Application Defect
environment: qa
url: "<QA address>"
app_version: "<appFooter from run-info.json>"
role: "<role alias> (level <n>)"
browser: "<browser from run-info.json>"
detected_on: YYYY-MM-DD
detected_by: "<QA engineer, or the agent that drafted it>"
record_id: "<the app's record number in the failing run, if any>"
run_id: "<run folder name>"
evidence_pdf: "run-artifacts/<run>/pdf-reports/<file>.pdf"
run_folder: "run-artifacts/<run>/"
duplicate_of: ""
---

# DEF-YYYYMMDD-NNN: <short summary>

## Expected behaviour

What should happen, according to the approved test-case doc (give its path) or the client scenario.

## Actual behaviour

What happened. Quote the exact message, status or value.

## Steps to reproduce

1. Log in as `<role alias>`.
2. …
3. Observed: …

## Evidence

- Evidence PDF: `<path>` (the failure page has the error and a screenshot)
- Failing step: "<NN - step title>"
- Error (with login values masked): …
- Screenshots and trace: inside the run folder
- Console/network: <summary from the trace, if relevant; otherwise "not relevant">

## Impact and escalation

The business impact and risk, the team that should fix it, and the issue reference, if there is one.
