---
name: qa-run
description: "Run tests the harness way, with evidence: by TC ID, sheet rows, area or tag (npm run qa:run). 1 worker, the QA address, a PDF per test and an Excel summary."
---

Run `npm run qa:run -- --tc <IDs>` (or `--rows <sel>`, `--area <area>`, `--tag <tag>` without "@"). A whole area or tag can take long: say how many tests first (`npm run qa:full -- --area <area> --dry-run`) and wait for a yes. Report each result and the PDF paths. If it warns that a doc changed after its spec, say that this run tested the old steps.
