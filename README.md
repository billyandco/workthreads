# workthreads

An orchestrator for AI coding tools. You talk to one main chat. It sends each piece of work to a persistent **thread**, which has its own session, git worktree and branch. The main chat stays free while threads work, and tells you when they report back.

## Supported tools

| Tool | Status | Folder |
|---|---|---|
| [OpenCode](https://opencode.ai) | Works. Tested with **2.6.7** only. | `harnesses/opencode` |

Other tools are planned, not built. See [Adding another tool](#adding-another-tool).

> The OpenCode plugin relies on behaviour that other versions may change. Run the tests and try it on a throwaway repo after upgrading OpenCode.

Windows is tested by the automated tests only, not yet with a real OpenCode on Windows.

## How it works

```mermaid
flowchart LR
  you([You]) <--> orch[orchestrator]
  orch -- thread_send --> lead1[lead · thread/a-k7f2]
  orch -- thread_send --> lead2[lead · thread/b-m3q9]
  lead1 -- report / escalate --> orch
  lead1 --> sub[scout · implementer · checker]
  orch -. questions .-> ro[answerer · read-only]
```

| Agent | Job |
|---|---|
| `orchestrator` | Picks or creates a thread, writes its prompt, reports the result. Cannot read or edit files. |
| `lead` | Runs one thread: sizes the task, plans, briefs subagents, verifies their work. Does not edit project files. |
| `implementer` | The agent that changes files. Failing tests first, then code. |
| `scout`, `checker` | Read-only: find where a change belongs; check a diff against one concern. |
| `answerer` | Read-only answers about the main checkout and the thread worktrees. |

The plugin adds these tools:

| Tool | What it does |
|---|---|
| `thread_create` | New worktree and session on branch `thread/<key>-<4 random lowercase letters or digits>` in folder `<key>-<4>`. A closed thread's key can be used again; its old branch is kept. `baseRef: "<other key>"` builds on another thread's unmerged work; full branch names, tags, commits and legacy `thread/<key>` also work. |
| `thread_send` | Sends work and returns at once. The report arrives in the main chat by itself. |
| `thread_status`, `thread_list` | Live progress and the latest report. |
| `thread_close` | Removes the worktree and archives the session. Keeps the branch and the conversation. |
| `pr_publish`, `pr_sync` | For threads: push the branch and open or update its pull request; bring in the latest default branch. |
| `pr_ready`, `pr_merge` | For threads, only when you ask: take it out of draft; merge it. |
| `escalate` | A thread hands work back to the main chat, which decides where it goes next. |

## Install for OpenCode

Needs git, Node 22 or newer, and OpenCode 2. Pull requests also need the GitHub CLI.

### Let your agent do it

Paste this into OpenCode, or any coding agent that can run commands on your computer:

```text
Install workthreads for OpenCode on this computer: https://github.com/billyandco/workthreads

1. Check the requirements: git, Node 22 or newer, OpenCode 2 (`opencode --version`). If one is missing or too old, tell me and stop. Do not install or upgrade it yourself. Also run `gh auth status`: if the GitHub CLI is missing or signed out, tell me that threads cannot open pull requests until I fix that, and go on.
2. Clone the repository into ~/workthreads. If that folder exists and is this repository, run `git pull --ff-only` in it. If it is anything else, ask me where to clone.
3. Read the "Install for OpenCode" and "Limits" sections of README.md, and all of harnesses/opencode/install.mjs.
4. Run `node harnesses/opencode/install.mjs --dry-run`. It writes nothing.
5. Stop and show me:
   - which of my existing agents, skills and plugins would be replaced
   - what would change in my opencode.json
   Then ask me two things: which model to use, as provider/model (suggest the one I already use), and whether the orchestrator may become my default agent. Wait for my answers.
6. Run `node harnesses/opencode/install.mjs --model <my answer>`. Add `--keep-default-agent` if I said no.
7. Check it: `opencode debug agents --standalone` lists orchestrator, lead, implementer, scout, checker and answerer.
8. Tell me what was installed, where the backup is, and to run `opencode service restart` myself. Do not run it: it could end this session.

If a step fails, show me the exact error and stop. Do not edit my config by hand or work around the installer. If I have an opencode.jsonc, the installer leaves it alone: show me what to add and let me decide.
```

### Do it yourself

```sh
git clone https://github.com/billyandco/workthreads.git && cd workthreads
node harnesses/opencode/install.mjs --dry-run
node harnesses/opencode/install.mjs --model <provider/model>
opencode service restart
```

### What the installer changes

The installer copies agents, skills and the plugin into your OpenCode config folder. **It replaces agents and skills that have the same name**, after copying the old ones to a `backup-<date>` folder there. It adds the settings it needs to `opencode.json` and keeps the rest of the file. It also:

- makes `orchestrator` the default agent (`--keep-default-agent` to skip)
- disables the built-in `explore` and `general` agents, which `scout` and `implementer` replace

All agents use one model. `checker` uses that model's `max` variant; if yours has none, remove `#max` in `harnesses/opencode/agents/checker.md`.

To update, pull and run the installer again. To undo, copy the backup folder's contents back.

## Use

The project needs:

- a git repository with at least one commit
- a GitHub repository as the `origin` remote, and the [GitHub CLI](https://cli.github.com) signed in (`gh auth login`)

If something is missing, the first thread is not started and you get the commands to fix it. To work without GitHub, run `git config threads.pullRequest off` in the project.

Then start OpenCode in the project:

- **Start work:** "Add a dark mode toggle." The orchestrator creates a thread and reports when it is done.
- **Work inside a thread:** `opencode --session <id>`, with the ID the orchestrator gives you.
- **Hand work back:** inside a thread, "send this back to the main chat".
- **Close:** "close thread dark-mode". A short retrospective runs first and may propose lessons; nothing is saved without your approval. "Close it without a retro" skips it.

## Pull requests

Work reaches your default branch only through a pull request on GitHub.

1. A thread finishes and verifies its work, then pushes its branch and opens a **draft** pull request. Later work in the thread updates the same one.
2. The thread waits. Ask for changes whenever you like.
3. "Mark it ready" takes it out of draft. If you say "merge it" while it is a draft, the thread asks you first.
4. "Merge it" merges it, but only if GitHub allows it and no check is failing or still running. A repository without checks merges without them. If the thread pushed something you have not had the chance to see, it shows you the link first.

Conflicts are solved on the thread's branch, never on your default branch. Nothing is force-pushed, and GitHub's protection rules are never bypassed. Your main checkout is not changed: run `git pull` after a merge.

**This publishes your code to the project's GitHub repository without asking each time.** Threads refuse to push commits containing files that look like secrets, such as `.env` or `*.pem`, but that check only looks at file names. If such a file is safe to publish, push the branch yourself once; the thread carries on from there.

| Setting | Values |
|---|---|
| `git config threads.pullRequest` | `draft` (default), `ready` (skip the draft step), `off` (local only, unless you ask for one). Anything else counts as `off`. |
| `git config threads.mergeMethod` | `merge`, `squash` or `rebase`. Default: the first of these the repository allows. |

Add `--global` to set it for every project.

## What closing protects

`thread_close` never deletes a branch or a session. It refuses when the worktree has:

- uncommitted or untracked files, including edits hidden by `skip-worktree` or `assume-unchanged`
- a merge, rebase, cherry-pick, revert or bisect in progress
- files in an uninitialised submodule folder
- a checked-out commit that neither the thread's branch nor the main checkout reaches
- ignored files that are not known build output, such as `.env`, until you have seen the list and agreed

Known build and cache folders (`build/`, `node_modules/`, `.dart_tool/` and similar) are deleted without asking, **with everything in them**. See `harnesses/opencode/plugins/threads/lib/ignored.js`.

## Limits

- **Isolation is not a security boundary.** File tools and `cd` cannot reach another thread's worktree, but a shell command such as `cat ../other/file` can. The push and merge rules match command text and can be bypassed.
- Two clones of the same GitHub repository share one project ID, and OpenCode remembers one folder for that project. If that is a different clone from the one you are in, `thread_create` refuses and prints the command to switch OpenCode's remembered folder to the current clone; it never switches it by itself.
- Pull requests work with GitHub only, always target the default branch, and are opened in the `origin` repository itself, not from a fork.
- A worktree with an initialised submodule can only be closed with `keepWorktree`.
- Permission rules are stored when a thread is created, so changes reach new threads only.
- Thread keys are lowercase letters, digits and hyphens, up to 48 characters. A new branch is `thread/<key>-<4>` (at most 60 characters) and its worktree folder `<key>-<4>` (at most 53), which fit git's ref limits and Windows path limits.

## Adding another tool

Each tool gets its own folder under `harnesses/`, with its own agents, installer and tests. What carries over from OpenCode:

- **Mostly reusable:** the agent and skill prompts, apart from tool names, paths and permission rules, and the git safety checks in `plugins/threads/lib/` (`git.js`, `ignored.js`, `worktree.js`).
- **Has to be written for each tool:** creating and resuming sessions, sending a prompt, noticing that a session has finished, waking the main chat, storing thread records, and enforcing permissions.

Shared code should move out of `harnesses/opencode` when a second tool needs it.

## Develop

```sh
node --test
```

All tests must pass before you push or open a pull request, and every pull request raises the version with `node scripts/version.mjs bump <major|minor|patch>`. See [CONTRIBUTING.md](CONTRIBUTING.md) for the steps. Coding agents: follow [AGENTS.md](AGENTS.md).

Tests use real git and a fake OpenCode. A fake cannot prove the real API behaves the same, so also try changes on a private server (`opencode serve --port <port>`) with a throwaway repo.

## License

MIT
