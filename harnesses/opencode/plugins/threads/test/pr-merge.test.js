import test from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { existsSync, writeFileSync } from "node:fs"
import { repo, git, commitFile } from "./helpers.js"
import { thread, asked, tip, remoteCommit, unmerged } from "./pr-helpers.js"

test("pr_sync merges the default branch into the thread only", async () => {
  const s = await thread()
  assert.match(await s.run("pr_sync"), /already up to date/i)
  remoteCommit(s.gh, "main", "r.txt")
  const main = tip(s.w.canonical)
  const out = await s.run("pr_sync")
  assert.match(out, /tests.*pr_publish/is)
  assert.ok(existsSync(path.join(s.wt, "r.txt")))
  assert.equal(git(s.wt, "rev-list", "--count", "--merges", "main..HEAD"), "1")
  assert.equal(tip(s.w.canonical), main)
  assert.equal(git(s.w.canonical, "status", "--porcelain"), "")
})

test("a pr_sync conflict is left in the thread and the main checkout is untouched", async () => {
  const s = await thread()
  remoteCommit(s.gh, "main", "n.txt", "theirs")
  const main = tip(s.w.canonical)
  const out = await s.run("pr_sync")
  assert.match(out, /conflict.*n\.txt.*implementer.*tests/is)
  assert.ok(git(s.wt, "rev-parse", "--verify", "MERGE_HEAD"))
  assert.equal(tip(s.w.canonical), main)
  assert.equal(git(s.w.canonical, "status", "--porcelain"), "")
  assert.match(await s.publish(), /^Refused:.*in progress/m)
})

test("pr_ready marks the pull request ready and back", async () => {
  const s = await thread()
  assert.match(await s.ready(), /^Refused:.*no open pull request/m)
  await s.publish()
  assert.match(await s.ready(), /ready for review/)
  assert.deepEqual([s.gh.read().prs[0].isDraft, s.pr().state], [false, "ready"])
  await s.run("pr_ready", { undo: true })
  assert.deepEqual([s.gh.read().prs[0].isDraft, s.pr().state], [true, "draft"])
  commitFile(s.wt, "m.txt", "m")
  assert.match(await s.ready(), /^Refused:.*unpushed/m)
  assert.equal(s.gh.ran("ready").length, 2)
})

test("pr_merge merges the version the user saw, and nothing else changes", async () => {
  const s = await asked("Looks good.  Please\nMERGE it")
  const main = tip(s.w.canonical)
  const out = await s.merge("please merge it")
  const [{ argv }] = s.gh.ran("merge")
  assert.equal(argv[argv.indexOf("--match-head-commit") + 1], tip(s.wt))
  assert.ok(argv.includes("--merge"))
  assert.doesNotMatch(argv.join(" "), /--admin|--auto|--delete-branch|--author-email|--force/)
  assert.match(out, /merged.*main checkout was not changed.*pull/is)
  assert.equal(s.pr().state, "merged")
  assert.equal(tip(s.w.canonical), main)
  assert.doesNotMatch(out, /no checks/i)
})

test("userWords must be in the latest user message", async () => {
  const s = await asked()
  for (const words of [undefined, "", "  ", 5, "ship it"]) unmerged(s, await s.run("pr_merge", { userWords: words }), /userWords|exact words/i)
  s.say("wait")
  unmerged(s, await s.merge(), /latest message/)
})

test("in a composed prompt, only the user's original message counts", async () => {
  const s = await thread({ said: false })
  await s.publish()
  s.gh.pr(1, { isDraft: false }) // on the website
  s.w.behavior = async () => {}
  s.w.msg(s.lead, { type: "idle", outcome: "succeeded" })
  await s.call("thread_send", { key: "a", prompt: "## The user's original message\nland the change", original: "please finish up" })
  await new Promise((r) => setTimeout(r, 20))
  for (const words of ["land the change", "pr_merge", "Report contract"]) {
    unmerged(s, await s.run("pr_merge", { userWords: words }), /latest message/)
  }
  assert.match(await s.run("pr_merge", { userWords: "please finish up" }), /merged/i)
})

test("a version pushed after the user last spoke cannot be merged until they speak again", async () => {
  const s = await thread()
  s.say("fix it and merge")
  await s.publish()
  s.gh.pr(1, { isDraft: false }) // on the website
  unmerged(s, await s.run("pr_merge", { userWords: "merge" }), /not seen.*(report|link).*stop/is)
  s.say("merge")
  commitFile(s.wt, "m.txt", "m")
  await s.publish({})
  unmerged(s, await s.run("pr_merge", { userWords: "merge" }), /not seen/)
  s.say("ok merge")
  assert.match(await s.run("pr_merge", { userWords: "merge" }), /merged/i)
})

test("merge needs a recorded pull request", async () => {
  const s = await thread()
  s.say("merge")
  unmerged(s, await s.run("pr_merge", { userWords: "merge" }), /no pull request.*pr_publish/)
})

test("merge refuses anything that is not exactly the recorded, open, ready version", async () => {
  const cases = [
    [(s) => writeFileSync(path.join(s.wt, "u.txt"), "u"), /uncommitted or untracked/],
    [(s) => writeFileSync(path.resolve(s.wt, git(s.wt, "rev-parse", "--git-path", "MERGE_HEAD")), `${tip(s.wt)}\n`), /in progress/],
    [(s) => commitFile(s.wt, "m.txt", "m"), /differs from.*pull request/],
    [(s) => { remoteCommit(s.gh, "thread/a", "theirs.txt"); git(s.wt, "fetch", "-q", "origin"); git(s.wt, "merge", "-q", "--ff-only", "origin/thread/a") }, /not the version.*pr_publish/],
    [(s) => s.gh.pr(1, { state: "CLOSED" }), /closed, not open/],
    [(s) => s.gh.pr(1, { isDraft: true }), /draft.*ask the user.*ready: true/is],
    [(s) => s.gh.pr(1, { baseRefName: "release" }), /release.*not the default branch/],
    [(s) => s.gh.set({ statuses: ["BEHIND"] }), /behind.*pr_sync/is],
    [(s) => s.gh.set({ statuses: ["DIRTY"] }), /conflicts.*pr_sync/is],
    [(s) => s.gh.set({ statuses: ["DRAFT"] }), /draft/i],
    [(s) => s.gh.set({ statuses: ["UNKNOWN"] }), /still calculating/],
    [(s) => s.gh.set({ statuses: ["SOMETHING_NEW"] }), /SOMETHING_NEW/],
    [(s) => s.gh.pr(1, { mergeStateStatus: "BLOCKED", statusCheckRollup: [], reviewDecision: "REVIEW_REQUIRED" }), /review/i],
  ]
  for (const [breaks, reason] of cases) {
    const s = await asked()
    breaks(s)
    unmerged(s, await s.merge(), reason)
  }
})

test("blocked and unstable name the failing and pending checks", async () => {
  const statusCheckRollup = [
    { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE" },
    { __typename: "CheckRun", name: "slow", status: "IN_PROGRESS", conclusion: "" },
    { __typename: "CheckRun", name: "fine", status: "COMPLETED", conclusion: "SKIPPED" },
    { __typename: "StatusContext", context: "ci/old", state: "ERROR" },
    { __typename: "StatusContext", context: "ci/wait", state: "PENDING" },
  ]
  for (const mergeStateStatus of ["BLOCKED", "UNSTABLE"]) {
    const s = await asked()
    s.gh.pr(1, { mergeStateStatus, statusCheckRollup })
    const out = await s.merge()
    unmerged(s, out, /Failing checks: lint, ci\/old/)
    assert.match(out, /Pending checks: slow, ci\/wait/)
    assert.doesNotMatch(out, /fine/)
  }
})

test("UNKNOWN is retried; HAS_HOOKS merges; no checks is noted", async () => {
  const s = await asked()
  s.gh.set({ statuses: ["UNKNOWN", "UNKNOWN", "HAS_HOOKS"] })
  s.gh.pr(1, { statusCheckRollup: [] })
  const out = await s.merge()
  assert.equal(s.gh.ran("merge").length, 1)
  assert.match(out, /no checks ran/i)
})

test("the merge method follows threads.mergeMethod and what the repository allows", async () => {
  for (const [config, allowed, expected] of [
    ["squash", {}, "--squash"],
    ["rebase", {}, "--rebase"],
    [undefined, { mergeCommitAllowed: false }, "--squash"],
    [undefined, { mergeCommitAllowed: false, squashMergeAllowed: false }, "--rebase"],
  ]) {
    const s = await asked()
    s.gh.set({ repo: allowed })
    if (config) git(s.w.canonical, "config", "threads.mergeMethod", config)
    await s.merge()
    assert.ok(s.gh.ran("merge")[0].argv.includes(expected), expected)
  }
  for (const [config, allowed] of [["squash", { squashMergeAllowed: false }], ["fast", {}], ["--admin", {}]]) {
    const s = await asked()
    s.gh.set({ repo: allowed })
    git(s.w.canonical, "config", "threads.mergeMethod", config)
    unmerged(s, await s.merge(), /threads\.mergeMethod/)
  }
})

test("a GitHub noreply address is passed as the author, except for rebase", async () => {
  const email = "1+x@users.noreply.github.com"
  for (const [method, passed] of [["merge", true], ["squash", true], ["rebase", false]]) {
    const s = await asked()
    git(s.w.canonical, "config", "user.email", email)
    git(s.w.canonical, "config", "threads.mergeMethod", method)
    await s.merge()
    const { argv } = s.gh.ran("merge")[0]
    assert.equal(argv.includes("--author-email"), passed, method)
    if (passed) assert.equal(argv[argv.indexOf("--author-email") + 1], email)
  }
})

test("after the merge call, the state GitHub reports is what is told", async () => {
  for (const [merge, pattern, state] of [
    ["queue", /queued.*not merged/is, "ready"],
    ["lost", /Status: merged/, "merged"],
    ["fail", /^Error:.*not mergeable/m, "ready"],
  ]) {
    const s = await thread()
    await s.publish()
    await s.ready()
    s.gh.set({ merge })
    s.say("merge")
    assert.match(await s.run("pr_merge", { userWords: "merge" }), pattern, merge)
    assert.equal(s.pr().state, state)
  }
})

test("a message queued while the lead was still pushing does not approve that push", async () => {
  const s = await thread()
  await s.publish()
  s.gh.pr(1, { isDraft: false }) // on the website
  s.type("merge it")
  unmerged(s, await s.run("pr_merge", { userWords: "merge it" }), /not seen/)
  s.say("merge it")
  assert.match(await s.run("pr_merge", { userWords: "merge it" }), /merged/i)
})

test("after compaction, a queued message still approves nothing and a new one does", async () => {
  const s = await thread()
  await s.publish()
  s.gh.pr(1, { isDraft: false }) // on the website
  s.lead.messages.length = 0
  s.type("merge it")
  unmerged(s, await s.run("pr_merge", { userWords: "merge it" }), /not seen/)
  s.say("merge it")
  assert.match(await s.run("pr_merge", { userWords: "merge it" }), /merged/i)
})

test("pr_sync also brings in commits made to the branch on GitHub", async () => {
  const s = await thread()
  await s.publish()
  remoteCommit(s.gh, "thread/a", "theirs.txt")
  commitFile(s.wt, "mine.txt", "mine")
  assert.match(await s.run("pr_sync"), /1 commit.* on GitHub/)
  assert.ok(existsSync(path.join(s.wt, "theirs.txt")))
  assert.doesNotMatch(await s.publish({}), /^Refused/m)
  assert.equal(s.gh.head("thread/a"), tip(s.wt))
})

test("pr_ready needs the user's words; undo does not", async () => {
  const s = await thread()
  await s.publish()
  s.say("nice work")
  for (const userWords of [undefined, "", "mark it ready"]) assert.match(await s.run("pr_ready", { userWords }), /^Refused:.*exact words/m)
  assert.equal(s.gh.ran("ready").length, 0)
  await s.ready()
  assert.equal(s.pr().state, "ready")
  await s.run("pr_ready", { undo: true })
  assert.equal(s.pr().state, "draft")
})

test("a noreply address GitHub rejects stops the merge instead of exposing the real one", async () => {
  const s = await asked()
  git(s.w.canonical, "config", "user.email", "1+me@users.noreply.github.com")
  s.gh.set({ merge: "email" })
  assert.match(await s.merge(), /^Refused: not merged.*real address[^]*settings\/emails/m)
  assert.equal(s.gh.ran("merge").length, 1)
  assert.equal(s.pr().state, "ready")
})

test("one message cannot both mark a draft ready and merge it, however it is quoted", async () => {
  const later = /one message/
  const first = await thread()
  await first.publish()
  first.say("Merge it.")
  unmerged(first, await first.run("pr_merge", { userWords: "Merge it." }), /draft/)
  unmerged(first, await first.run("pr_merge", { userWords: "Merge it.", ready: true }), /ask/i)
  assert.match(await first.run("pr_ready", { userWords: "merge" }), later)
  assert.equal(first.gh.ran("ready").length, 0)
  const second = await thread()
  await second.publish()
  second.say("Merge it.")
  await second.run("pr_ready", { userWords: "Merge it." })
  unmerged(second, await second.run("pr_merge", { userWords: "merge" }), later)
  second.say("Merge it.")
  assert.match(await second.run("pr_merge", { userWords: "Merge it." }), /merged/i)
})

test("once asked about the draft, a plain yes marks it ready and merges it", async () => {
  const s = await thread()
  await s.publish()
  s.say("Merge it.")
  await s.run("pr_merge", { userWords: "Merge it." })
  s.say("yes")
  s.gh.set({ statuses: ["DRAFT", "CLEAN"] })
  assert.match(await s.run("pr_merge", { userWords: "yes", ready: true }), /^Status: merged/m)
  assert.equal(s.gh.ran("ready").length, 1)
  const changed = await thread()
  await changed.publish()
  changed.say("Merge it.")
  await changed.run("pr_merge", { userWords: "Merge it." })
  commitFile(changed.wt, "m.txt", "m")
  await changed.publish()
  changed.say("yes")
  unmerged(changed, await changed.run("pr_merge", { userWords: "yes", ready: true }), /ask/i)
  assert.equal(changed.gh.ran("ready").length, 0)
})
