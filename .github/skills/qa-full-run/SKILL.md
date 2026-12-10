---
name: qa-full-run
description: "Run existing tests in one go with evidence, failure explanations and the coverage workbook: one test, many, an area, a tag or the whole sheet (npm run qa:full). It never writes or fixes tests."
---

1. `npm run qa:full -- <--tc IDs | --rows sel | --area a | --tag t | --all> --dry-run`. Tell the user how many tests, the time limit, and that the run uses no Copilot credits. Explain run all (`run-all` in `qa/templates/explanations.md`). Wait for a yes.
2. After the yes, run the same command without `--dry-run`. For a long run, give the user the command to run in their own terminal instead.
3. Report the counts, the evidence folders, the workbook, the failures (for `/qa-explain-failure` or qa-healer) and the rows without a test (for qa-lead).
