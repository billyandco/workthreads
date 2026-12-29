# Working on workthreads

For coding agents changing this repository. To install it instead, see README.md.

## Before every push or pull request
1. Run `node --test` from the repository root. It takes a few seconds.
2. Every test must pass. If one fails, do not push and do not open a pull request. Fix the cause, then run the whole suite again.
3. Never skip, delete or loosen a test to make it pass. If you think a test is wrong, say so and ask.
4. Opening a pull request → raise the version first. Follow `.claude/skills/bump-version/SKILL.md`: it picks major, minor or patch. GitHub rejects a pull request that does not raise it by exactly one step.
5. Put the final `pass` and `fail` counts and the version line in the pull request description.

After pushing, check that GitHub Actions passes on macOS and Linux. It is slower than your machine, so a test that depends on speed can fail only there. Fix the test's timing assumption; do not just run it again.

## Making changes
- New behaviour or a bug fix needs a test that fails without the change.
- No runtime dependencies. Plain JavaScript modules, Node 22 or newer.
- `harnesses/<tool>/` holds everything for one tool. Do not move code into a shared place until a second tool needs it.
- In `agents/` and `config/`, use `{{HOME}}`, `{{CONFIG_DIR}}`, `{{DATA_DIR}}` and `{{MODEL}}`. Never write a real home path, name, email, private project name or key anywhere in the repository.
- Changed what a tool or the installer does → update README.md and the agent prompts that mention it.

## Take extra care with
- **`thread_close`** (`plugins/threads/index.js`, `lib/ignored.js`, `lib/worktree.js`): it deletes worktrees. When unsure whether something can be lost, refuse. Never pass `force: true`. Test with real git.
- **`pr_publish` and `pr_merge`** (`plugins/threads/lib/pr.js`): they publish code and change the default branch. Never force-push, never bypass branch protection, and never merge a version the user has not had the chance to see.
- **`install.mjs`:** it writes to the user's own config. Back up before replacing, and change nothing if the settings cannot be read.
- **OpenCode's API:** the tests use a fake one (`test/helpers.js`), which can pass while the real one fails. After changing a call to `ctx`, also try it on a private server (`opencode serve --port <port>`) with a throwaway repository, and say in the pull request whether you did.
