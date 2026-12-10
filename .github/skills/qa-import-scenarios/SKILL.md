---
name: qa-import-scenarios
description: "Import the client's scenario sheet from qa/scenarios/source/ into the scenario map, approve a new sheet layout or new areas, link rows to existing tests, and write Draft docs."
---

1. The sheet must be in `qa/scenarios/source/`. If it isn't, ask the user to copy it there.
2. `npm run qa:scenarios -- import`.
3. A sheet that matches no approved layout: `npm run qa:scenarios -- inspect <file> --draft`. Show the column mapping and 5 parsed rows in one table, explain it (`sheet-layout` in `qa/templates/explanations.md`), ask one question. After a yes: `npm run qa:scenarios -- approve-layout --draft <draft file>`, then import again.
4. Suggested areas: show them in one table, explain (`area`), ask one question. After a yes: `npm run qa:scenarios -- add-areas --approved <ids|all>`.
5. Existing project: `npm run qa:scenarios -- link`, decide each row (linked, weak, missing) by reading the candidate tests, show one table, explain (`link`), and after a yes: `npm run qa:scenarios -- link --approved qa/state/link-candidates.csv`.
6. `npm run qa:scenarios -- docs`. Report new rows, removed rows, links, and the Draft docs.
