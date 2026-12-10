---
name: qa-raise-defect
description: "Draft an application defect from a failed run, in the project's defect format, after a duplicate check (npm run qa:defects)."
---

1. `npm run qa:defects -- new --tc <ID> [--run <run folder>]`. If it lists possible duplicates, show them and ask whether to add to an existing one instead.
2. Fill in the draft: Expected (from the approved doc), Actual (the exact message or status), Steps to reproduce (role aliases), Impact, severity and priority.
3. `npm run qa:defects -- index`.
4. Say it is a draft for a QA engineer to confirm. Never put a password in it.
