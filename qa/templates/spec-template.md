# Spec template (a new test)

Use it for a **missing** row only. Run `npm run qa:context -- --tc <TC ID>` first: it gives the file folder, the exact title, the tags, the roles, the seed and the import paths for this project. Existing tests keep their own style.

- One `test.step` per step of the approved doc, with the same wording and no numbers.
- Reuse the project's page objects. Add a method when a locator is missing.
- Values come from the area data file, never typed into the spec.
- Messages are checked by key words (`keyWords`), unless the doc requires the exact wording.

```ts
import { expect } from '@playwright/test'
import { test } from '<relative path>/qa-support/testWithStepScreenshots'
import { loginAs } from '<relative path>/qa-support/login'
import { keyWords } from '<relative path>/qa-support/messageMatch'
import { PageExample } from '<relative path to the page object>'
import { areaData as data } from '<relative path to the area data file>'

test('<title from qa:context>', async ({ page }) => {
  const screen = new PageExample(page)

  await test.step('<step 1 from the doc>', async () => {
    await loginAs(page, '<role alias>')
    await expect(screen.heading).toBeVisible()
  })

  await test.step('<step 2 from the doc>', async () => {
    await screen.save()
    await expect(page.getByRole('alert')).toHaveText(keyWords('<record> saved successfully'))
  })

  await test.step('<final check from the doc>', async () => {
    await expect(page.getByTestId('status')).toHaveText('<expected status>')
  })
})
```
