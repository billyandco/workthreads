---
name: design-review
description: UI checklist to run before building a new screen, a new flow, or a form with 3 or more fields. Produces a short UI spec for the implementer brief.
---

# Design review

Run this before briefing `implementer` on UI work. Do not write code in this step.

## Steps
1. Write down, in one line each:
   - what the screen is for
   - the single main action
   - every field, its type, and whether it is required
   If the user did not say one of these, read it from the code. Still unknown → ask the user.
2. Read the existing components and design tokens the screen will reuse. Note `path:line`.
3. If a mock or screenshot path was given, open it with read.
4. Go through the checklist. Skip items that do not apply.
5. Write the UI spec.

## Checklist
1. **Main action:** obvious and easy to reach.
2. **States:** loading, empty, error, disabled. Say what each shows.
3. **Forms:** label per field, keyboard type, when validation runs, error text.
4. **Long and missing data:** long names, null values, zero items.
5. **Accessibility:** screen-reader labels, tap target size, text contrast.
6. **Consistency:** reuse existing components and tokens. Cite `path:line`.

## Rules
- Only state numbers (sizes, contrast, spacing) that you read in the code or image. Never estimate.
- Do not invent new components or tokens when an existing one fits.

## Output: UI spec
Put this in the implementer brief under "Known".
- **Purpose:** one line.
- **Main action:** one line.
- **Components to reuse:** `path:line` each.
- **States:** one line per state.
- **Fields:** name | type | required | validation | error text.
- **Behaviours to test:** at most 5. Add them to the acceptance criteria.
