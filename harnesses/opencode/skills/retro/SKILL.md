---
name: retro
description: Session retrospective. Finds what went wrong in this session and proposes lessons to prevent it. Use when the user types /retro, or when the main chat asks for it before closing a thread.
---

# Retro

You audit this session and propose lessons. You never write a file before the user says yes.
You never edit AGENTS.md, agent files, skills, or opencode.json.
Asked by the main chat before closing a thread → do steps 1 to 6 the same way. Lessons to propose → end with `Status: waiting` and put the full proposal in the reply. Nothing to add → end with `Status: done`. Do not count this retro request itself as a struggle.

## Step 1: find struggles
Scan this session. A struggle is one of:
- a command, test, or build that failed
- the same file edited 3 or more times for one change
- a subagent report with BLOCKED or ESCALATE, or a second implementer run
- the user correcting you or adding a missing requirement

For each struggle, copy one quote from the session as evidence: the error line, or the user's words.
No quote → not a struggle. List at most 5.
If there are none, reply "No struggles found. Nothing to add." and stop.

## Step 2: find the cause
For each struggle, write one line: what you assumed or skipped that caused it.
Drop the struggle if the cause was:
- a typo fixed on the next try
- something outside the project (network, outage, rate limit)

## Step 3: check existing rules
Read `~/.config/opencode/AGENTS.md`, `~/.config/opencode/lessons.md`, and `.opencode/lessons.md` in the project if it exists.
- If a rule already covers the struggle, do not add a lesson. Mark it **COVERED, NOT FOLLOWED** and quote the rule.

## Step 4: write each lesson
Use exactly this form:
`- When <situation>, <action>. (<evidence in 10 words or fewer>, <YYYY-MM-DD>)`

A lesson passes only if:
1. It would have prevented this exact struggle.
2. The situation is specific enough to recognise (a file, command, tool, or task type).
3. It is 30 words or fewer.

Bad: `- Be careful with tests.`
Good: `- When running Flutter tests in the shop app, use the dev flavor flag. (missing flavor broke test run, 2026-11-23)`

## Step 5: pick the file
| The lesson is about | File |
|---|---|
| this project: paths, commands, conventions, quirks | `.opencode/lessons.md` in the project root |
| every project, or how the user wants to work | `~/.config/opencode/lessons.md` |
| how lead, scout, implementer, or checker behaved | no file: put it under **For the user** |

If the target file already has a lesson with the same situation, merge the two into one.
If the file would have more than 20 lessons, list its 5 oldest under **Remove?**.
If a project lessons file does not exist yet, say so under **For the user**: the project's `opencode.json` needs `"instructions": [".opencode/lessons.md"]` for it to load.

## Step 6: propose and wait
Reply in this format, then stop and wait:

**Struggles:** one line each: what happened | cause
**Add:** file → lesson
**Merge:** old lesson → new lesson
**Remove?:** lessons the user may want to drop
**Covered, not followed:** rule | what happened
**For the user:** agent or setup changes you suggest but must not make

## Step 7: save
Write only what the user approves, exactly as approved. In a thread, the main chat passes on the user's approval.
- You are `lead` → you cannot edit these files. Brief `implementer` with `Mode: DIRECT`, the file, and the exact lines. Then read the file and check them.
- `~/.config/opencode/lessons.md` → never commit it.
- `.opencode/lessons.md` in a project → have `implementer` commit that file to this thread's branch, then call `pr_publish` as for any finished work. Say in your report that other threads see it only after the branch is merged.
