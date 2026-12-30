# Contributing to workthreads

Thanks for helping. Bug reports, documentation fixes and code are all welcome, and you do not need to be an expert.

## Report a bug or suggest an idea

Look through the [existing issues](https://github.com/billyandco/workthreads/issues) first, then open a new one.

For a bug, include:
- what you did, what you expected, and what happened, with the exact error text
- your operating system, and the output of `opencode --version` and `node --version`
- the workthreads version, from `package.json`

Remove keys, passwords and private project names before you post logs.

**Found a security problem, or a way to lose someone's work?** Do not open a public issue. Use [Report a vulnerability](https://github.com/billyandco/workthreads/security/advisories/new), which only the maintainers can see.

## Before you write code

- **Small fix**, such as a typo or a clear bug: go straight to a pull request.
- **Anything bigger**, such as a new feature, a changed behaviour or support for another coding tool: open an issue first, so we can agree on the approach before you spend time on it.

## Set up

You need git and Node 22 or newer. There is nothing to install: the project has no dependencies.

1. Click **Fork** on GitHub to get your own copy.
2. Download it and connect it to the original:

```sh
git clone https://github.com/<your-username>/workthreads.git
cd workthreads
git remote add upstream https://github.com/billyandco/workthreads.git
node --test
```

All tests should pass before you change anything. To try your changes in OpenCode itself, run `node harnesses/opencode/install.mjs`. It replaces the installed agents, skills and plugin, and makes a backup first.

## Make a change

1. Start a branch from the latest version:
   ```sh
   git fetch upstream
   git switch -c fix-short-description upstream/main
   ```
2. Make one change per pull request. Small ones are reviewed faster.
3. Add a test that fails without your change. Documentation changes do not need one.
4. Run `node --test`. Everything must pass.
5. Commit your work, with a message that says what changes, such as "Refuse to close a thread during a merge".
6. Raise the version, once per pull request, then commit that too:
   ```sh
   node scripts/version.mjs bump patch
   node scripts/version.mjs check upstream/main
   ```

| Level | Use it when | Example |
|---|---|---|
| `major` | People who update must change something, or lose something they rely on | Removing a tool |
| `minor` | People can do something new, and everything else still works | A new installer option |
| `patch` | Anything else | A bug fix, documentation, tests |

Not sure which? Make your best guess and say so in the pull request.

## Open the pull request

Push your branch with `git push -u origin HEAD`, then open the pull request on GitHub. In the description, say:
- what changes and why, with a link to the issue if there is one
- how you tested it, with the pass and fail counts
- the version line, such as `Version: 0.1.1 -> 0.1.2 (patch): fixes a typo`

GitHub then runs the tests on macOS, Linux and Windows and checks the version. All of it must pass before merging. On your first pull request, a maintainer may have to start these checks.

**The version check fails after someone else's change was merged?** That is normal: they took your number. Bring in the latest version and bump again:

```sh
git fetch upstream
git merge upstream/main
git checkout upstream/main -- package.json harnesses/opencode/plugins/threads/package.json
node scripts/version.mjs bump patch
git commit -am "Raise the version"
```

If the merge stops with a conflict in only those two files, run the `git checkout` line and the ones after it. That settles the conflict.

## Using a coding agent

That is fine. Point it at [AGENTS.md](AGENTS.md), which holds the detailed rules. You are responsible for what you submit: read the whole change, and be ready to explain it.

## Be kind

Be respectful and assume good intent. Criticise code, not people.

## License

By contributing, you agree that your work is shared under the project's [MIT License](LICENSE).
