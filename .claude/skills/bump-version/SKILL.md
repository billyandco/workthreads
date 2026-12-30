---
name: bump-version
description: Decides whether a change to this repository is a major, minor or patch version and applies it. Use before opening any pull request here, and again if the version check fails.
---

# Bump the version

Every pull request raises the version exactly once, including documentation-only ones.

In a fork, use `upstream` instead of `origin` in every command below.

## 1. See what changes for users
```sh
git fetch origin main
git diff --stat origin/main...HEAD
git diff origin/main...HEAD
```
Judge the whole pull request, not the last commit. A user is someone who installed workthreads.

## 2. Pick the level
Stop at the first match:

1. **major**: someone who updates must change something, or loses something they rely on. Examples: a tool, agent, skill or installer option is removed or renamed; a tool's input changes in a way old calls break; stored threads stop working; `thread_close` deletes something it used to refuse; a newer Node or OpenCode is required.
2. **minor**: users can do something new, and everything that worked still works. Examples: a new tool, agent, skill, option or supported coding tool.
3. **patch**: everything else. Examples: a bug fix, clearer prompts, documentation, tests, refactoring, CI.

Between two levels and unsure → pick the higher one and say why.
**major** → ask the person you work for before applying it.

## 3. Apply it
```sh
node scripts/version.mjs bump <major|minor|patch>
node scripts/version.mjs check origin/main
```
Never edit the version by hand: it is stored in more than one file.
Already bumped in this branch, but the level is wrong, or `main` has moved on → merge `origin/main`, restore its version in both files, then bump once.

## 4. Say it in the pull request
Add this line to the description:
`Version: <old> -> <new> (<level>): <why, in one sentence>`
