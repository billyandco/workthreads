# Test profile
Lives at `.opencode/testing.md` in the project root. Read by skill `test-plan`.
Write `NOT FOUND` for anything you cannot cite. Every command must come from a manifest, script, CI config, README or AGENTS.md: cite `path:line`.

## Commands
- unit: `<command>`  (source: path:line)
- integration: `<command>`  (source: path:line)
- widget: `<command>`  (source: path:line)
- golden run: `<command>`  (source: path:line)
- golden update: `<command, e.g. --update-goldens>`  (source: path:line)
- e2e: `<command>`  (source: path:line)
- lint: `<command>`  (source: path:line)

## Local env (integration)
- start: `<command>`  (emulators, local backend, docker)
- ready check: `<command or URL that answers when the env is up>`
- seed: `<command>`
- fixtures folder: `<path>`
- reset between tests: `<how>`
- stop: `<command>`
- never touch: `<prod and shared env names>`

## Golden constraints
- sizes: `<e.g. mobile 390×844, tablet 800×1024, desktop 1280×900>`
- themes: `<light, dark>`
- locales: `<fr, en>`
- text scales: `<1.0, 2.0>`
- platform that renders goldens: `<e.g. macOS only; fonts differ elsewhere>`
- golden files folder: `<path>`
- failures folder (git-ignored): `<path>`

## Test folders
- unit and widget: `<path pattern>`
- integration: `<path pattern>`
- e2e: `<path pattern>`
