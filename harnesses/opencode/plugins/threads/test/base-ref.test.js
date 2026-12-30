import test from "node:test"
import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import path from "node:path"
import { setup, git, commitFile } from "./helpers.js"

const HEAD = (dir) => git(dir, "rev-parse", "HEAD")

test("criterion 4: baseRef that is another thread's key uses that thread's stored branch HEAD", async () => {
  const { w, call } = await setup()
  await call("thread_create", { key: "a", goal: "g" })
  const a = w.record("a")
  commitFile(a.worktree, "from-a.txt", "a")
  const tip = HEAD(a.worktree)
  assert.notEqual(tip, HEAD(w.canonical))

  const out = await call("thread_create", { key: "b", goal: "g", baseRef: "a" })
  assert.doesNotMatch(out, /^Refused|^Error/m)
  assert.equal(HEAD(w.record("b").worktree), tip)
  assert.equal(w.record("b").baseCommit, tip)
})

test("criterion 4: full branch name and commit both resolve", async () => {
  const { w, call } = await setup()
  await call("thread_create", { key: "a", goal: "g" })
  const a = w.record("a")
  commitFile(a.worktree, "from-a.txt", "a")
  const tip = HEAD(a.worktree)

  const byBranch = await call("thread_create", { key: "b", goal: "g", baseRef: a.branch })
  assert.doesNotMatch(byBranch, /^Refused|^Error/m)
  assert.equal(HEAD(w.record("b").worktree), tip)

  const byCommit = await call("thread_create", { key: "c", goal: "g", baseRef: tip })
  assert.doesNotMatch(byCommit, /^Refused|^Error/m)
  assert.equal(HEAD(w.record("c").worktree), tip)
})

test("criterion 4: legacy thread/<key> uses the literal branch when that branch exists", async () => {
  const { w, call } = await setup()
  const old = path.join(w.wtRoot, "old")
  git(w.canonical, "worktree", "add", "-q", "-b", "thread/old", old, "HEAD")
  commitFile(old, "legacy.txt", "legacy")
  const legacyTip = HEAD(old)

  const out = await call("thread_create", { key: "build", goal: "g", baseRef: "thread/old" })
  assert.doesNotMatch(out, /^Refused|^Error/m)
  assert.equal(HEAD(w.record("build").worktree), legacyTip)
})

test("criterion 4: thread/<key> falls back to that thread's stored suffixed branch", async () => {
  const { w, call } = await setup()
  await call("thread_create", { key: "a", goal: "g" })
  const a = w.record("a")
  assert.match(a.branch, /^thread\/a-[a-z0-9]{4}$/)
  commitFile(a.worktree, "from-a.txt", "a")
  const tip = HEAD(a.worktree)

  const out = await call("thread_create", { key: "b", goal: "g", baseRef: "thread/a" })
  assert.doesNotMatch(out, /^Refused|^Error/m)
  assert.equal(HEAD(w.record("b").worktree), tip)
})

test("criterion 4: a thread key wins over a git branch of the same name", async () => {
  const { w, call } = await setup()
  await call("thread_create", { key: "a", goal: "g" })
  const a = w.record("a")
  commitFile(a.worktree, "from-a.txt", "a")
  const threadTip = HEAD(a.worktree)
  const mainTip = HEAD(w.canonical)
  assert.notEqual(threadTip, mainTip)
  git(w.canonical, "branch", "a", mainTip)

  const out = await call("thread_create", { key: "b", goal: "g", baseRef: "a" })
  assert.doesNotMatch(out, /^Refused|^Error/m)
  assert.equal(HEAD(w.record("b").worktree), threadTip)
})

test("criterion 4: a literal branch thread/<key> wins over that thread key's stored branch", async () => {
  const { w, call } = await setup()
  const head = HEAD(w.canonical)
  const storedWt = path.join(w.wtRoot, "old-aaaa")
  git(w.canonical, "worktree", "add", "-q", "-b", "thread/old-aaaa", storedWt, "HEAD")
  commitFile(storedWt, "stored.txt", "stored")
  const storedTip = HEAD(storedWt)
  const session = w.newSession({
    agent: "lead",
    title: "thread: old",
    location: { directory: storedWt },
    metadata: { threadKey: "old", projectID: w.projectID },
    permissions: [],
  })
  w.storage.set(`thread/${w.projectID}/old`, {
    key: "old",
    goal: "g",
    sessionID: session.id,
    worktree: storedWt,
    branch: "thread/old-aaaa",
    baseCommit: head,
    status: "idle",
    summary: { decisions: [], filesChanged: [], openQuestions: [] },
    lastSeenMessageID: null,
    updatedAt: Date.now(),
    projectID: w.projectID,
  })
  git(w.canonical, "branch", "thread/old", head)

  const out = await call("thread_create", { key: "b", goal: "g", baseRef: "thread/old" })
  assert.doesNotMatch(out, /^Refused|^Error/m)
  assert.equal(HEAD(w.record("b").worktree), head)
  assert.notEqual(HEAD(w.record("b").worktree), storedTip)
})

test("criterion 4: an unknown baseRef is refused with no side effects", async () => {
  const { w, call } = await setup()
  const worktrees = git(w.canonical, "worktree", "list", "--porcelain")
  const out = await call("thread_create", { key: "ok", goal: "g", baseRef: "does-not-exist" })
  assert.match(out, /baseRef/i)
  assert.equal(w.record("ok"), undefined)
  assert.equal(w.creates.length, 0)
  assert.equal(w.sessions.size, 0)
  assert.deepEqual([...w.storage.keys()].filter((k) => k.startsWith("thread/")), [])
  assert.deepEqual(readdirSync(w.wtRoot), [])
  assert.equal(git(w.canonical, "branch", "--list", "thread/*"), "")
  assert.equal(git(w.canonical, "worktree", "list", "--porcelain"), worktrees)
})
