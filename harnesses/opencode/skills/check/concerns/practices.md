# Practices
Applies when: any source file changed.
Also read: every `AGENTS.md` on the path from the repo root to each changed file. Its rules count; cite them as `path:line`.

- PRA-01 New code follows the pattern of the nearest similar code (the brief names it). A new pattern is stated in the report with the reason.
- PRA-02 No generated file is edited by hand (`*.g.dart`, `*.freezed.dart`, `*.gr.dart`, `*.config.dart`, `*.gen.dart`, or any file whose header says it is generated).
- PRA-03 No new dependency in a manifest (`pubspec.yaml`, `package.json`, …) unless the brief asked for it.
- PRA-04 No file changed outside the brief's files and test files.
- PRA-05 No commented-out code, unused import, or unused parameter added.
- PRA-06 No whole-file reformatting: changed hunks only touch lines this change needs.
- PRA-07 No error swallowed silently: every catch handles, rethrows, or logs with context.
- PRA-08 No public API, stored data format, or route renamed or removed unless the brief asked for it.
- PRA-09 Every rule in the `AGENTS.md` files listed above is followed.
