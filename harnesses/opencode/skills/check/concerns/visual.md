# Visual
Applies when: a golden image (`*.png` in a goldens folder) was added or changed, or a UI file changed and the test plan has golden rows.
Also read: the project test profile `.opencode/testing.md` (Golden constraints), the UI spec from skill `design-review` when the brief has one, and the golden rows of the test plan.
Open every golden image listed in the brief with read. Judge the image, not the code.

- VIS-01 Every size × theme × locale × text scale the test plan lists has an image. Cite missing ones.
- VIS-02 No overflow, clipping, or cut-off text: no overflow stripes, no text running out of its box, no element off screen.
- VIS-03 The main action from the UI spec is visible without scrolling at every size.
- VIS-04 Each state the plan lists (loading, empty, error, data) has an image that shows that state.
- VIS-05 Text is in the image's locale: no other language and no raw keys (like `home_title`) on screen.
- VIS-06 At the largest text scale, text wraps or truncates and stays readable. Nothing overlaps.
- VIS-07 Colours, spacing, and components match the UI spec and the neighbouring screens' goldens. Cite the image you compared against.
- VIS-08 Text and icons are readable against their background in every theme.
- VIS-09 A changed golden shows only the change the criteria ask for. Compare it with the previous image the brief lists and name any other difference.

Report for each FAIL: the image path, the area in words ("top right, the save button"), and the rule.
