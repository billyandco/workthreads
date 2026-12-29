# Design
Applies when: a UI file changed (widget, screen, page, component, style, theme, localisation file).
Also read: the UI spec from skill `design-review` when the brief has one, and the UI sections of the `AGENTS.md` files on the path of each changed file.

- DSN-01 Existing components and theme tokens are reused. No new hard-coded colour, font size, or spacing where a token exists.
- DSN-02 Every view that waits on data shows a loading, an empty, and an error state.
- DSN-03 User-facing text comes from the localisation files, in every language the project supports. No hard-coded strings.
- DSN-04 Tap targets are at least 44×44 pt (48 dp). Interactive elements have an accessible label.
- DSN-05 The layout holds at the project's breakpoints (mobile and desktop at least). Long text wraps or truncates without overflow.
- DSN-06 The UI matches the design-review spec when one exists: main action, states, fields.
