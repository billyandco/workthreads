---
name: test-plan
description: Decides which test levels each criterion needs (unit, integration against the local env with seeded data, widget + golden, end-to-end) and writes a test spec with exact fixtures and expected values. Run by lead in skill implement, after slicing and before the brief, or when the user types /test-plan.
metadata:
  opencode/slash: "true"
---

# Test plan

You decide what is tested and with which values. The implementer only turns your rows into code.
You write the plan. You never write the tests.

## Step 1: load the project test profile

Read `.opencode/testing.md` in the project root.

Missing →
1. Run `scout` with the goal: "Fill the test profile template at `~/.config/opencode/skills/test-plan/profile-template.md` for this project. Report the filled template only."
2. Show the draft to the user. Ask them to confirm or correct each `NOT FOUND` line.
3. After they confirm, run `implementer` with `Mode: DIRECT`: write the confirmed text to `.opencode/testing.md`.

**Gate 1:** the profile exists and has a command for each level the project supports.

## Step 2: pick the levels per criterion

For each criterion, take every row that matches:

| The criterion is about | Required level |
|---|---|
| pure logic: calculation, mapping, validation, state change | **unit** |
| a boundary: API call, database, Firestore/Storage rules, auth, file storage, cache | **integration** against the local env with seeded data |
| something the user sees: widget, screen, state (loading, empty, error) | **widget** + **golden** |
| a flow across screens, or navigation | **e2e**, if the profile has an e2e command |

A criterion can need several levels. A level the profile does not support → write `Not verified: <level> (profile has no command)`. Never replace it with a lower level.

## Step 3: write the spec rows

One row per criterion per level:

```
<crit> | <level> | given: <fixture or seed id> | when: <action> | then: <exact expected value> | <test file>
```

Rules:
- **then** is an exact value: a number, a string, a list length, a widget found by key or text, a status code. "Works", "is correct", "shows data" are not values.
- **given** names a fixture. Integration fixtures live where the profile says. Each test has its own fixture with fixed ids and a fixed clock.
- **Edge rows:** add rows for empty, null, error, too long, and not authorised when the criterion can meet them.
- **Golden rows:** one row per screen state. The `then` lists the profile's sizes × themes × locales × text scales to render, for example `mobile 390×844, desktop 1280×900 · light · fr, en · 1.0, 2.0`.

## Step 4: integration setup

For integration rows, write in the plan:
- **env up:** the profile's start command, and how to check it is ready
- **seed:** the profile's seed command and the fixture files to create
- **reset:** how state is reset between tests
- **env down:** the stop command

Rules:
- Never production data and never a shared remote env. Local only.
- The env cannot start (missing tool, port taken, no emulator) → those rows are `Not verified: integration (<reason>)`. Do not let them become mocked unit tests.

## Step 5: save the plan

Append the spec to `~/.opencode/plan/<task>.md` under `## Test plan`. Put its path in each brief under `Known:`.

**Gate 5:** every criterion has at least one row, every `then` is an exact value, and every level gap is written as `Not verified`.
