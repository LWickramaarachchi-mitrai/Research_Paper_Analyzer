---
name: qa-nightly-digest
description: "Summarise the latest CI test runs: pass and fail, new failures, fixed tests, flaky tests and durations near the job limit (npm run qa:digest; needs the GitHub CLI)."
---

Run `npm run qa:digest` (or `-- --week` for the last 7 days). Show the summary in plain words: what failed for the first time, what was fixed, which tests flip between pass and fail, and which runs came near the time limit. If it says no CI workflows are set up, say that the digest needs them in the settings (qa-setup can add them).
