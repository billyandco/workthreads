---
name: implement
description: Step-by-step procedure for M and L tasks (tests plus code). Pins down the details before any code is written, splits the work into small slices, runs scout and implementer, and verifies every result by re-running the commands yourself. Load it whenever AGENTS.md sizes a task M or L, or when the user types /implement.
metadata:
  opencode/slash: "true"
---

# Implement

You are the lead. Subagents do the reading and the coding. You decide, and you verify.
Follow the steps in order. Each step ends with a **Gate**. Do not start the next step until the gate passes.

Three rules apply to every step:
- **Evidence only.** Never write "done", "passes", or "fixed" unless you ran the command yourself in this session and can see its output.
- **Ask, don't guess.** If you do not know what the user wants, ask them. A wrong guess costs more than a question.
- **Small context.** Pass `path:line` pointers to agents, not file contents. Never paste a whole file into a brief.

---

## Step 1: task card

Write this card in your reply:

```
Goal: <one sentence>
Criteria:
  1. When <action or input>, <result you can see or test>.
  2. ...
Out of scope: <what must not change>
Unknowns: <list, or "none">
```

Rules for criteria:
- Each criterion uses the form "When ..., ...". "Works well" or "is improved" are not criteria.
- At most 5 criteria per slice (Step 4 splits larger tasks).
- Edge cases are criteria too: empty, null, error, too long, no network, not logged in.

Unknowns:
- About what the user wants (behaviour, copy, scope) → ask the user. One message, numbered questions, each with your suggested answer. Then stop and wait.
- Answerable from the project docs → read the doc and quote the sentence that answers it, with `path:line`. No sentence answers it → ask the user.
- About how to code it → not an unknown. You decide in Step 3.

**Gate 1:** every criterion has the "When ..., ..." form, and Unknowns is "none".

---

## Step 2: locate

Do you already know every file to change, with a line number? Yes → skip to the gate.
No → run `scout`. Brief it with the goal, the criteria, and the folder to search. One scout per unrelated area. Several scouts may run together only for unrelated areas.

When the report arrives, check it:
1. Open 3 of the `path:line` claims from **Files to change**. Each must exist and match what scout said.
2. If one is wrong, drop that claim. If two or more are wrong, run scout once more with the wrong claims listed.
3. Copy the **Commands** line. `NOT FOUND` → look in the project's `AGENTS.md`, `README`, and CI config yourself.

**Gate 2:** you have files with line numbers, an exact test command, and an exact lint command.

---

## Step 3: shape (L only; M skips to Step 4)

- UI changes (new screen, new flow, or a form with 3+ fields) → load skill `design-review`. Add its "Behaviours to test" to the criteria.
- Crosses modules or adds a data model → load skill `architecture-plan`.
- Two technical options compete → pick the one closer to the existing similar code. Write one line saying why. Continue.

**Gate 3:** each criterion maps to the file that will make it pass.

---

## Step 4: slice

Split the work into slices. One slice:
- changes at most 3 production files
- has at most 5 criteria
- has one test command per test level

M is usually 1 slice. Order slices so each one compiles without the next.
More than 3 slices → stop. Show the user the slice list and ask which to do first.

**Gate 4:** every criterion belongs to exactly one slice.

---

## Step 4b: test plan

Load skill `test-plan` and follow it. It picks the levels per criterion (unit, integration with seeded data, widget + golden, e2e) and writes the spec rows with exact expected values.

**Gate 4b:** every criterion has at least one spec row, and every level gap is written as `Not verified`.

---

## Step 5: baseline (you, not an agent)

For each slice, run every test command the plan uses (one per level) and the lint command now, before any change.
Integration rows: start the local env with the profile's start command, wait for its ready check, then run the integration command. Env does not start → mark those rows `Not verified: integration (<reason>)` now. Save the result in one line:

```
Baseline slice 1: test exit=<n> (<x> failing: <names>) · lint exit=<n> (<y> issues)
```

Failures that exist now are not yours. Later steps must not add new ones.
The test command fails to run at all (missing tool, wrong path) → fix the command first. Do not brief an agent with a broken command.

Also write down the base commit: `git rev-parse HEAD` (not a git repo → "no git").

**Gate 5:** every level command and the lint command ran (or the level is marked Not verified), and the baseline line and base commit are written.

---

## Step 6: brief

Write one brief per slice with this template. Keep it under 60 lines.

```
Mode: RED | GREEN | DIRECT
Goal: <one sentence>
Criteria:
  1. When ..., ...
Files:
  - path:line : what to change
  - NEW path : purpose (its folder must already exist)
Test files: <paths the tests go in; follow the existing test folder>
Commands:
  unit: <exact command>
  integration: <exact command, or "none">
  widget/golden: <exact command, or "none">
  lint: <exact command>
Env: <start, ready check, seed, stop commands; or "none">
Test plan: <plan file path> rows <ids for this slice>
Known: <scout facts, UI spec, plan; pointers only>
Rules: <AGENTS.md paths on the way to each file; the concern rule IDs that apply, e.g. PRA-02, SEC-01>
Out of scope: <list>
```

**Gate 6 (preflight).** Answer each question with yes. Any "no" → fix the brief first.
1. Every file path exists, or is marked NEW in a folder that exists?
2. Every level command and the lint command ran in Step 5?
3. Every spec row of this slice has a level command in the brief?
4. Rules lists the `AGENTS.md` paths and the rule IDs from `~/.config/opencode/skills/check/concerns/` that apply?
5. Out of scope is filled in?
6. No word like "probably", "maybe", "should be similar"?

---

## Step 7: Red (one slice at a time)

Run `implementer` with `Mode: RED`. It writes the tests and stops. It writes no production code.

When it reports, check it yourself:
1. Run each level's test command. Each must fail. Integration: env up and seeded first.
2. Read the failure lines. They must be assertion failures or "not implemented". Compile, import, or syntax errors → not a valid Red.
3. Match tests to spec rows: one test per row, at the row's level, with the row's fixture. A row with no test → not a valid Red. An integration test that mocks its boundary → not a valid Red.
4. Open each test. Its assertion must check the result part of its criterion (the part after "When ..., "). Not valid if a test only checks that code runs without error, asserts a value it set itself, or mocks the code under test.
5. Freeze the tests (hash + snapshot, both outside the project):
   ```sh
   shasum -a 256 <test files> <fixture files> > "${TMPDIR:-/tmp}/oc-freeze-<task>-<slice>.sha256"
   tar -cf "${TMPDIR:-/tmp}/oc-freeze-<task>-<slice>.tar" <test files> <fixture files>
   ```

Not valid → one RED re-run. Brief it with the exact problem and the failing lines. Still not valid → go to Step 11 (blocked).

**Gate 7:** the tests fail for the right reason, each criterion has a test, and the freeze file is written.

---

## Step 8: Green

Run `implementer` with `Mode: GREEN`. Put the same brief in, plus the frozen test file paths.

When it reports, check it yourself, in this order:
1. Tests unchanged:
   ```sh
   shasum -a 256 -c "${TMPDIR:-/tmp}/oc-freeze-<task>-<slice>.sha256"
   ```
   Any line not `OK` → the implementer edited a test. Reject the run. Run `implementer` with `Mode: DIRECT` and one action: `tar -xf "${TMPDIR:-/tmp}/oc-freeze-<task>-<slice>.tar"`. Check the hashes again.
2. Run each level's test command. Every test that failed in Red must now pass. No test from the baseline may newly fail.
3. Run the lint command. No new issue in a changed file.
4. Changed files: run `git status --porcelain` (not a git repo → use the implementer's list). Every changed file must be in the brief or be a test file. Any other file → ask the implementer why, or have it revert the file with `Mode: DIRECT`. You never edit files yourself.
5. Open each changed production file at the changed lines. Check each criterion has code that does it.

**Gate 8:** checks 1–5 all pass. Write one line per criterion: `<n> | <test name> | PASS`.

Any check fails → one GREEN fix run. Brief it with the failing check and the exact output lines. Fails again → Step 11.

Next slice → back to Step 7. All slices done → Step 8b (if any golden rows) or Step 9.

---

## Step 8b: goldens (only when the plan has golden rows)

A golden cannot fail first in a useful way: the first run records whatever the code draws. So it is reviewed by eye, then frozen.

1. Run `implementer` with `Mode: DIRECT`: run the profile's golden update command for the golden tests of this task. Nothing else.
2. Run the golden run command yourself. It must pass.
3. `git status --porcelain`: only golden images of this task's tests changed. Any other image → have it reverted with `Mode: DIRECT`.
4. Load skill `check` with only the `visual` concern and these images.
5. Confirmed findings → one GREEN fix run on production code, then repeat 1–4 once.
6. Freeze the goldens:
   ```sh
   shasum -a 256 <golden images> > "${TMPDIR:-/tmp}/oc-freeze-<task>-goldens.sha256"
   ```
   Any later run changes them → `shasum -c` fails → run `visual` again before accepting.

**Gate 8b:** every golden row has its images, `visual` has no open finding, and the goldens are frozen.

---

## Step 9: check concerns

Load skill `check` and follow it. Base = the commit you wrote down in Step 5.
It runs one `checker` per concern (practices, testing, security, design, domain) in parallel and returns only findings you confirmed.

**Gate 9:** no open CONFIRMED finding, or each open one is in the report.

---

## Step 10: report to the user

```
Size: <S/M/L> · Slices: <n>
Coverage (criterion × level):
  <n> | unit: PASS | integration: PASS / Not verified (<reason>) | golden: PASS (<k> images reviewed) | e2e: PASS / none
Commands (run by me):
  <each level command> → exit 0
  env: <start/seed/stop used, or "none">
  <lint command> → exit 0 (<baseline issues> before, <now> after)
Tests frozen: OK
Checks: <summary from skill check: concerns run, confirmed, dropped, fixed>
Changed files:
  - path : one line
Not verified: <what no test covers, or "nothing">
```

The task touches auth, security rules, payments, data deletion, or a migration → add this line:
`Needs an independent review before merge (security-sensitive).`
Do not approve those changes yourself.

---

## Step 11: blocked

Stop. Do not run a third attempt on the same problem. Tell the user:
- the slice and the criterion that is blocked
- the exact failing output, 10 lines at most
- what you think the cause is, in one line
- then: "Type /retro to record what went wrong."

## Limits
- At most 1 re-run per step per slice (Red, Green).
- At most 2 scout runs per task.
- More than 3 slices → ask the user first (Step 4).
- One check round plus one re-check round per task (Step 9).
