---
name: qa-explain-failure
description: "Explain why tests failed, in plain words, with login values masked: from the newest run, a given run folder, or a CI Excel file (npm run qa:explain)."
---

Run `npm run qa:explain` (or `-- --run <folder>`, `-- --tc <ID>`, `-- --xlsx <file>`). For each failure, say in plain words: which step failed, what the app showed, the screenshot and PDF paths, and the likely cause (locator, timing, data, environment or an app problem). Suggest qa-healer for a test problem, `/qa-raise-defect` for an app problem.
