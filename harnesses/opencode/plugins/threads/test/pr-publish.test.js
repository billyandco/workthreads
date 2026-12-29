import test from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { setup, repo, turn, git, commitFile, tmp } from "./helpers.js"
import { TOOLS, PR, URL1, thread, asked, tip, remoteCommit } from "./pr-helpers.js"

test("pr_publish pushes HEAD and opens a draft pull request", async () => {
  const s = await thread()
  const latest = s.lead.messages.at(-1).time.created
  const out = await s.publish({ title: "-x title", body: "line one\n\nline two" })
  assert.equal(s.gh.head("thread/a"), tip(s.wt))
  const [created] = s.gh.ran("create")
  assert.ok(created.argv.includes("--draft") && created.argv.includes("--title=-x title") && created.argv.includes("--base=main"))
  assert.equal(created.stdin, "line one\n\nline two")
  assert.deepEqual(s.pr(), { number: 1, url: URL1, state: "draft", head: tip(s.wt), at: latest })
  assert.ok(out.includes(`Pull request: ${URL1} (draft)`), out)
  assert.ok((await s.call("thread_list")).includes(`Pull request: ${URL1} (draft)`))
  assert.doesNotMatch(out, /pr_sync/)
})

test("every gh call is non-interactive and names the repository", async () => {
  const s = await asked()
  await s.merge()
  for (const { argv, env } of s.gh.calls()) {
    assert.deepEqual(env, ["1", "0"])
    if (argv[0] !== "repo") assert.equal(argv[argv.indexOf("-R") + 1], "o/r", argv.join(" "))
  }
})

test("creating needs a title and a body; nothing is pushed without them", async () => {
  const s = await thread()
  for (const input of [{}, { title: "T" }, { body: "B" }, { title: " ", body: "B" }, { title: 5, body: "B" }]) {
    assert.match(await s.publish(input), /^Refused:.*title and body/m)
  }
  assert.equal(s.gh.head("thread/a"), undefined)
  assert.equal(s.gh.ran("create").length, 0)
})

test("publishing again reuses the open pull request and edits only what is given", async () => {
  const s = await thread()
  await s.publish()
  const first = s.pr().at
  s.say("more")
  await s.publish({})
  assert.equal(s.pr().at, first, "nothing was pushed, so the user's last view still stands")
  commitFile(s.wt, "m.txt", "m")
  await s.publish({})
  assert.notEqual(s.pr().at, first)
  assert.equal(s.pr().head, tip(s.wt))
  assert.equal(s.gh.head("thread/a"), tip(s.wt))
  assert.equal(s.gh.ran("edit").length, 0)
  await s.publish({ title: "New" })
  assert.equal(s.gh.read().prs[0].title, "New")
  assert.equal(s.gh.read().prs[0].body, "B")
  assert.equal(s.gh.ran("create").length, 1)
})

test("an open pull request made by hand is reused; one from a fork is not", async () => {
  const s = await thread()
  const made = { number: 1, url: URL1, state: "OPEN", isDraft: false, headRefName: "thread/a", baseRefName: "main", title: "hand", body: "", isCrossRepository: false }
  s.gh.set({ prs: [made] })
  await s.publish({})
  assert.equal(s.gh.ran("create").length, 0)
  assert.deepEqual([s.pr().number, s.pr().state], [1, "ready"])
  const f = await thread()
  f.gh.set({ prs: [{ ...made, isCrossRepository: true }] })
  await f.publish()
  assert.equal(f.pr().number, 2)
})

test("after a merge, new commits get a new pull request and no new commits get none", async () => {
  const s = await thread()
  await s.publish()
  s.gh.pr(1, { state: "MERGED", headRefOid: tip(s.wt) })
  assert.match(await s.publish(), /^Refused:.*nothing to publish/m)
  commitFile(s.wt, "m.txt", "m")
  await s.publish()
  assert.equal(s.pr().number, 2)
})

test("a closed pull request needs the user; reopen makes a new one", async () => {
  const s = await thread()
  await s.publish()
  s.gh.pr(1, { state: "CLOSED", headRefOid: tip(s.wt) })
  const pushed = s.gh.head("thread/a")
  commitFile(s.wt, "m.txt", "m")
  assert.match(await s.publish(), /^Refused:.*closed.*ask the user.*reopen/ims)
  assert.equal(s.gh.head("thread/a"), pushed)
  await s.run("pr_publish", { ...PR, reopen: true })
  assert.equal(s.pr().number, 2)
})

test("a dirty tree or an operation in progress is refused", async () => {
  const s = await thread()
  writeFileSync(path.join(s.wt, "u.txt"), "u")
  assert.match(await s.publish(), /^Refused:.*uncommitted or untracked/m)
  assert.match(await s.run("pr_sync"), /^Refused:.*uncommitted or untracked/m)
  rmSync(path.join(s.wt, "u.txt"))
  writeFileSync(path.join(s.wt, "n.txt"), "changed")
  assert.match(await s.publish(), /^Refused:.*uncommitted or untracked/m)
  git(s.wt, "checkout", "-q", "n.txt")
  writeFileSync(path.resolve(s.wt, git(s.wt, "rev-parse", "--git-path", "MERGE_HEAD")), `${tip(s.wt)}\n`)
  assert.match(await s.publish(), /^Refused:.*merge is in progress/m)
  assert.match(await s.run("pr_sync"), /^Refused:.*merge is in progress/m)
  assert.equal(s.gh.head("thread/a"), undefined)
})

test("no commits beyond the default branch is nothing to publish", async () => {
  const s = await thread({ work: false })
  assert.match(await s.publish(), /^Refused:.*nothing to publish/m)
  assert.equal(s.gh.head("thread/a"), undefined)
})

test("the default branch itself is never pushed", async () => {
  const s = await thread()
  s.gh.set({ repo: { defaultBranchRef: { name: "thread/a" } } })
  assert.match(await s.publish(), /^Refused:.*default branch/m)
  assert.equal(s.gh.head("thread/a"), undefined)
})

test("a secret-looking file in any commit stops the push, even if deleted later", async () => {
  const s = await thread()
  const names = [".env", "sub/.env.local", "a/b/cert.pem", "x.key", "c.p12", "c.pfx", "s.jks", "r.keystore", "android/key.properties", "id_rsa", ".ssh/id_ed25519", "odd \"dir\"\n/.env", "prod.env", ".envrc", ".npmrc", ".netrc", ".pypirc", "credentials.json", "my-service-account.json", "serviceAccountKey.json"]
  for (const name of names) {
    mkdirSync(path.dirname(path.join(s.wt, name)), { recursive: true })
    writeFileSync(path.join(s.wt, name), "secret")
  }
  git(s.wt, "add", "-A", "-f")
  git(s.wt, "commit", "-qm", "add")
  for (const name of names) rmSync(path.join(s.wt, name))
  git(s.wt, "add", "-A")
  git(s.wt, "commit", "-qm", "remove")
  const out = await s.publish()
  assert.match(out, /^Refused:.*nothing was pushed/ims)
  for (const name of names) assert.ok(out.includes(name.includes("\n") ? JSON.stringify(name) : name), name)
  assert.equal(s.gh.head("thread/a"), undefined)
})

test("a modified secret file is refused too; examples and public keys are not", async () => {
  const s = await thread()
  for (const name of ["example.env", ".env.example", ".env.sample", ".env.template", "id_rsa.pub", "env.js"]) commitFile(s.wt, name, "x")
  assert.match(await s.publish(), /Pull request: /)
  remoteCommit(s.gh, "main", ".env", "A=1")
  git(s.wt, "fetch", "-q", "origin")
  git(s.wt, "merge", "-q", "--no-edit", "origin/main")
  assert.doesNotMatch(await s.publish({}), /^Refused:/m, "already on the default branch")
  commitFile(s.wt, ".env", "A=2")
  assert.match(await s.publish({}), /^Refused:.*\.env/ms)
})

test("a secret added by a merge commit itself is found", async () => {
  const s = await thread()
  git(s.w.canonical, "branch", "side", "main")
  git(s.wt, "merge", "-q", "--no-ff", "--no-commit", "side")
  remoteCommit(s.gh, "main", "r.txt")
  git(s.wt, "fetch", "-q", "origin")
  git(s.wt, "merge", "-q", "--no-commit", "origin/main")
  writeFileSync(path.join(s.wt, "evil.key"), "k")
  git(s.wt, "add", "-A")
  git(s.wt, "commit", "-qm", "merge")
  git(s.wt, "rm", "-q", "evil.key")
  git(s.wt, "commit", "-qm", "drop")
  assert.match(await s.publish(), /^Refused:.*evil\.key/ms)
  assert.equal(s.gh.head("thread/a"), undefined)
})

test("GitHub having commits the thread lacks is refused, never forced", async () => {
  const s = await thread()
  await s.publish()
  remoteCommit(s.gh, "thread/a", "theirs.txt")
  const theirs = s.gh.head("thread/a")
  commitFile(s.wt, "mine.txt", "mine")
  assert.match(await s.publish(), /^Refused:.*GitHub has commits.*pr_sync/m)
  assert.equal(s.gh.head("thread/a"), theirs)
})

test("tags are not pushed", async () => {
  const s = await thread()
  git(s.wt, "config", "push.followTags", "true")
  git(s.wt, "tag", "-a", "-m", "v", "v1")
  await s.publish()
  assert.equal(git(s.gh.bare, "tag"), "")
})

test("threads.pullRequest: draft and ready, also from the global config", async () => {
  for (const [value, draft] of [["ready", false], ["draft", true]]) {
    const s = await thread()
    git(s.w.canonical, "config", "threads.pullRequest", value)
    await s.publish()
    assert.equal(s.gh.ran("create")[0].argv.includes("--draft"), draft, value)
    assert.equal(s.pr().state, draft ? "draft" : "ready")
  }
  const s = await thread()
  const global = path.join(s.gh.dir, "gitconfig")
  writeFileSync(global, "[threads]\n\tpullRequest = ready\n")
  process.env.GIT_CONFIG_GLOBAL = global
  await s.publish()
  assert.equal(s.pr().state, "ready")
})

test("a branch behind the default is published with a pointer to pr_sync", async () => {
  const s = await thread()
  remoteCommit(s.gh, "main", "r.txt")
  const out = await s.publish()
  assert.match(out, /behind.*pr_sync/)
  assert.equal(s.pr().number, 1)
})

test("without a usable GitHub origin, publishing says why and keeps the work", async () => {
  const cases = [
    [(s) => git(s.w.canonical, "remote", "remove", "origin"), /no `origin` remote/],
    [(s) => git(s.w.canonical, "remote", "set-url", "origin", "https://user:s3cret@example.com/o/r.git"), /not on GitHub.*https:\/\/example\.com\/o\/r\.git/s],
    [(s) => s.gh.set({ error: { code: 4, message: "To get started with GitHub CLI, please run:  gh auth login" } }), /not logged in/],
    [(s) => {
      const bin = tmp()
      symlinkSync(execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim(), path.join(bin, "git"))
      process.env.PATH = bin
    }, /gh is not installed/],
  ]
  for (const [breaks, reason] of cases) {
    const s = await thread()
    const PATH = process.env.PATH
    breaks(s)
    for (const name of ["pr_publish", "pr_sync"]) {
      const out = await s.run(name, PR)
      assert.match(out, reason)
      assert.match(out, /committed on (the |this )?branch.*no pull request was made/is)
      assert.doesNotMatch(out, /^Error:|s3cret/m)
    }
    assert.equal(s.gh.head("thread/a"), undefined)
    process.env.PATH = PATH
  }
})

test("only the thread's own lead session, open and on its branch, may use the tools", async () => {
  const s = await thread()
  await turn(s.w, s.call, "main-readonly", "q")
  const child = s.w.child(s.lead)
  child.metadata = s.lead.metadata
  for (const name of TOOLS) {
    for (const id of ["ses_orch", child.id, undefined, s.w.session("main-readonly").id]) {
      assert.match(await s.run(name, { ...PR, userWords: "merge" }, id ?? null), /^Refused:/m, `${name} ${id}`)
    }
  }
  git(s.wt, "switch", "-q", "-c", "other")
  for (const name of TOOLS) assert.match(await s.run(name, PR), /^Refused:.*branch/m, name)
  git(s.wt, "switch", "-q", "--detach")
  for (const name of TOOLS) assert.match(await s.run(name, PR), /^Refused:.*branch/m, name)
  git(s.wt, "switch", "-q", "thread/a")
  await s.call("thread_close", { key: "a" })
  for (const name of TOOLS) assert.match(await s.run(name, PR), /^Refused:.*closed/m, name)
  assert.equal(s.gh.calls().length, 1, "only the create-time setup check")
})

test("with pull requests off, or set to something unknown, only the user's request publishes", async () => {
  for (const value of ["off", "false", "nonsense"]) {
    const s = await thread()
    git(s.w.canonical, "config", "threads.pullRequest", value)
    for (const input of [PR, { ...PR, userWords: "open a pull request" }]) assert.match(await s.publish(input), /^Refused:.*threads\.pullRequest/m)
    assert.equal(s.gh.head("thread/a"), undefined)
    s.say("please open a pull request")
    await s.publish({ ...PR, userWords: "open a pull request" })
    assert.equal(s.pr().state, "draft")
  }
})

test("a push URL that leads to another repository is refused; the same one by another URL is not", async () => {
  const s = await thread()
  const other = path.join(tmp(), "other.git")
  git(tmp(), "init", "-q", "--bare", other)
  s.gh.set({ others: { [other]: { nameWithOwner: "x/y", url: "https://github.com/x/y" } } })
  git(s.w.canonical, "remote", "set-url", "--push", "origin", other)
  assert.match(await s.publish(), /^Refused:.*push/m)
  git(s.w.canonical, "remote", "set-url", "--add", "--push", "origin", s.gh.bare)
  assert.match(await s.publish(), /^Refused:.*push/m)
  assert.equal(git(other, "for-each-ref"), "")
  assert.equal(s.gh.head("thread/a"), undefined)
  s.gh.set({ others: { [other]: {} } })
  assert.doesNotMatch(await s.publish(), /^Refused/m)
})

test("a failure after the push says the code is already on GitHub", async () => {
  const s = await thread()
  s.gh.set({ fail: { create: "Draft pull requests are not supported in this repository" } })
  assert.match(await s.publish(), /^Error: the branch is on GitHub.*Draft pull requests are not supported/m)
  assert.equal(s.gh.head("thread/a"), tip(s.wt))
  s.gh.set({ fail: {} })
  await s.publish()
  s.gh.set({ fail: { edit: "boom" } })
  commitFile(s.wt, "m.txt", "m")
  assert.match(await s.publish(), /^Error: the branch is on GitHub.*boom/m)
  assert.equal(s.pr().head, tip(s.wt), "the new version is recorded as unseen")
})

test("a secret-looking file the user already pushed does not block later work", async () => {
  const s = await thread()
  commitFile(s.wt, "cert.pem", "test fixture")
  assert.match(await s.publish(), /^Refused:.*look like secrets/m)
  git(s.wt, "push", "-q", "origin", "HEAD:refs/heads/thread/a")
  commitFile(s.wt, "m.txt", "m")
  assert.doesNotMatch(await s.publish(), /^Refused/m)
  commitFile(s.wt, "two.pem", "x")
  assert.match(await s.publish(), /^two\.pem$/m)
})
