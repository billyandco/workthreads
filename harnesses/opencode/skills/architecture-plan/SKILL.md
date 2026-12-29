---
name: architecture-plan
description: Structure checklist to run before a change that crosses modules or adds a data model. Produces a short file and interface plan for the implementer brief.
---

# Architecture plan

Run this before briefing `implementer` on a cross-module change. Do not write code in this step.

## Steps
1. Read the scout report. If there is none, run `scout` first.
2. Read the "Similar code" files it lists. The new code must follow the same pattern.
3. Go through the checklist.
4. Write the plan.

## Checklist
1. **Placement:** which existing folder and layer does each new file belong to? Follow the similar code.
2. **Interfaces:** the name, inputs, and outputs of each new public function or class.
3. **Data:** new or changed fields, their types, and defaults for existing records.
4. **Callers:** which existing code must change to use the new code? Cite `path:line`.
5. **Must not change:** public APIs, stored data formats, and files outside this task.
6. **Order:** which file must be written first so the others compile?

## Rules
- Reuse the existing pattern. Propose a new pattern only if no similar code exists, and say so.
- No new dependency unless the user asked for it.
- If two structures both fit, pick the one closer to the similar code and state why in one line.

## Output: plan
Put this in the implementer brief under "Files" and "Known".
- **New files:** path | purpose.
- **Changed files:** `path:line` | change.
- **Interfaces:** signature | one-line behaviour.
- **Data changes:** field | type | default.
- **Must not change:** list.
- **Build order:** numbered list.
