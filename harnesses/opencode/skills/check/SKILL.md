---
name: check
description: Checks a finished diff against separate concerns (practices, testing, security, design, domain) with one read-only checker agent per concern, run in parallel. Verifies every finding before acting on it. Used by skill implement before the report, or when the user types /check.
metadata:
  opencode/slash: "true"
---

# Check

One `checker` agent per concern, all in parallel. You pick the concerns, brief them, then verify every FAIL yourself. Checkers make mistakes: a finding you did not confirm is not a finding.

Concern files: `~/.config/opencode/skills/check/concerns/<concern>.md`
Project additions, if the file exists: `.opencode/checks/<concern>.md` in the project root.

## Step 1: list the changes
Pick the base: the commit before the task started (from `implement`), or `HEAD` for uncommitted work.
```sh
git diff --name-only <base>
git ls-files --others --exclude-standard
```
Not a git repo → use the changed-files list from the implementer reports.

## Step 2: pick the concerns
Open each concern file and read only its **Applies when** line. Match it against the changed files.

| Concern | Usually runs when |
|---|---|
| practices | always |
| testing | always |
| domain | business logic changed |
| design | a UI file changed |
| security | auth, rules, payments, deletion, migration, network, logging, analytics, or user input |
| visual | a golden image was added or changed |

Unsure whether a concern applies → run it.

## Step 3: list the rule sources
For each changed file, list every `AGENTS.md` from the repo root down to its folder:
```sh
for f in <changed files>; do d=$(dirname "$f"); while :; do [ -f "$d/AGENTS.md" ] && echo "$d/AGENTS.md"; [ "$d" = "." ] && break; d=$(dirname "$d"); done; done | sort -u
```
Add the project addition file for each concern if it exists. For `domain`, add the spec, ticket, or doc paths from the task card. Never paste their content into the brief: paths only.

## Step 4: brief and run in parallel
Start all checkers in the same message. Brief each with:
```
Concern file: <absolute path>
Project additions: <path or "none">
Rule sources: <AGENTS.md paths; for domain also the doc paths>
Criteria: <task card criteria, numbered>
Diff command: git diff <base> -- <changed files>
Changed files: <list>
UI spec: <from design-review, or "none">
Test plan: <plan file path>
Golden images: <changed .png paths; visual only>
Previous images: <$TMPDIR copies of the old versions; visual only>
```

For `visual`, copy the old version of each changed golden first (skip new ones):
```sh
git show <base>:<path> > "${TMPDIR:-/tmp}/oc-prev-<name>.png"
```

## Step 5: verify every FAIL
For each FAIL in every report:
1. Open the changed line at `path:line`. The quoted code must be there and be part of this diff. For an image finding, open the image: the problem must be visible in the area named.
2. Open the rule (concern file ID, or `path:line` of a project rule). It must say what the checker claims.
3. Both true → **CONFIRMED**. Otherwise → **DROPPED** (one line why).

Two checkers report the same line → keep one.

## Step 6: act on confirmed findings
| Concern | Action |
|---|---|
| domain, testing (missing behaviour or test) | Add a criterion. Back to the Red step in `implement` for that slice. |
| visual | One implementer GREEN fix run on the production code, then regenerate the goldens (Step 8b of `implement`) and re-run `visual`. |
| practices, design | One implementer GREEN fix run. Paste the findings into the brief. Tests stay frozen. |
| security | One implementer GREEN fix run, and list it in the report under **Security**. The report must say "Needs an independent review before merge". |

After fixes, re-run only the concerns that had confirmed FAILs. Once. Still failing → report it as blocked.

## Step 7: summary
```
Concerns run: <list> (skipped: <list + reason>)
Confirmed: <n> · Dropped: <n> · Fixed: <n>
<ID> | <path:line> | CONFIRMED → fixed / open
Security: <findings, or "none">
```

## Limits
- One checker per concern, at most 5 in parallel.
- One check round plus one re-check round per task.
