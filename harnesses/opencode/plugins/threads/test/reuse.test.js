import test from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import path from "node:path"
import { setup, git, commitFile, stubSuffix, turn } from "./helpers.js"
import { sameFolder } from "../lib/git.js"

const HEAD = (dir) => git(dir, "rev-parse", "HEAD")

test("criterion 3: create stores the suffixed branch and close uses a renamed stored branch", async (t) => {
  const { w, call } = await setup()
  stubSuffix(t, ["aaaa"])
  await call("thread_create", { key: "a", goal: "g" })
  const record = w.record("a")
  assert.equal(record.branch, "thread/a-aaaa")
  assert.equal(path.basename(record.worktree), "a-aaaa")

  commitFile(record.worktree, "n.txt", "n")
  const oldTip = HEAD(record.worktree)
  git(record.worktree, "switch", "-qc", "renamed")
  w.storage.set(`thread/${w.projectID}/a`, { ...record, branch: "renamed" })

  const out = await call("thread_close", { key: "a" })
  assert.match(out, /Status: closed/)
  assert.ok(out.includes("renamed"), out)
  assert.match(out, /kept/i)
  assert.ok(!existsSync(record.worktree))
  assert.equal(git(w.canonical, "rev-parse", "refs/heads/renamed"), oldTip)
  assert.equal(git(w.canonical, "rev-parse", "refs/heads/thread/a-aaaa"), oldTip)
})

test("criterion 3: status and send use the stored branch and worktree", async (t) => {
  const { w, call } = await setup()
  stubSuffix(t, ["aaaa"])
  await call("thread_create", { key: "a", goal: "g" })
  const record = w.record("a")

  const status = await call("thread_status", { key: "a" })
  assert.ok(status.includes(`Branch: ${record.branch}`), status)
  assert.ok(status.includes(`Worktree: ${record.worktree}`), status)

  const wake = await turn(w, call, "a")
  assert.ok(wake.includes(`Branch: ${record.branch}`), wake)
  assert.ok(wake.includes(`Worktree: ${record.worktree}`), wake)
  const prompt = w.prompts.at(-1).text
  assert.ok(prompt.includes(`branch ${record.branch}`), prompt)
})

test("criterion 5: a closed key is reused with a different suffix and the old branch and folder stay", async (t) => {
  const { w, call } = await setup()
  stubSuffix(t, ["aaaa", "bbbb"])
  await call("thread_create", { key: "a", goal: "g" })
  const first = w.record("a")
  assert.equal(first.branch, "thread/a-aaaa")
  commitFile(first.worktree, "n.txt", "n")
  const oldTip = HEAD(first.worktree)

  const closed = await call("thread_close", { key: "a" })
  assert.match(closed, /Status: closed/)
  assert.ok(!existsSync(first.worktree))
  assert.equal(git(w.canonical, "rev-parse", "refs/heads/thread/a-aaaa"), oldTip)

  const created = await call("thread_create", { key: "a", goal: "again" })
  assert.doesNotMatch(created, /^Refused|^Error/m)
  const second = w.record("a")
  assert.equal(second.branch, "thread/a-bbbb")
  assert.notEqual(second.branch, first.branch)
  assert.notEqual(second.worktree, first.worktree)
  assert.equal(path.basename(second.worktree), "a-bbbb")
  assert.ok(existsSync(second.worktree))
  assert.ok(!existsSync(first.worktree))
  assert.equal(git(w.canonical, "rev-parse", "refs/heads/thread/a-aaaa"), oldTip)
})

test("criterion 5: keepWorktree close leaves the old folder and reuse uses a different suffix and folder", async (t) => {
  const { w, call } = await setup()
  stubSuffix(t, ["aaaa", "bbbb"])
  await call("thread_create", { key: "a", goal: "g" })
  const first = w.record("a")
  assert.equal(first.branch, "thread/a-aaaa")
  const oldFolder = first.worktree
  commitFile(oldFolder, "n.txt", "n")
  const oldTip = HEAD(oldFolder)

  const closed = await call("thread_close", { key: "a", keepWorktree: true })
  assert.match(closed, /Status: closed/)
  assert.ok(existsSync(oldFolder))
  assert.equal(git(w.canonical, "rev-parse", "refs/heads/thread/a-aaaa"), oldTip)

  const created = await call("thread_create", { key: "a", goal: "again" })
  assert.doesNotMatch(created, /^Refused|^Error/m)
  const second = w.record("a")
  assert.equal(second.branch, "thread/a-bbbb")
  assert.notEqual(second.worktree, oldFolder)
  assert.equal(path.basename(second.worktree), "a-bbbb")
  assert.ok(existsSync(oldFolder))
  assert.ok(existsSync(second.worktree))
  const worktrees = git(w.canonical, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9).trim())
  assert.ok(worktrees.some((p) => sameFolder(p, oldFolder)), worktrees.join("\n"))
  assert.ok(worktrees.some((p) => sameFolder(p, second.worktree)), worktrees.join("\n"))
  assert.equal(git(w.canonical, "rev-parse", "refs/heads/thread/a-aaaa"), oldTip)
})
