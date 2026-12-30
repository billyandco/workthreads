import test from "node:test"
import assert from "node:assert/strict"
import { writeFileSync, existsSync } from "node:fs"
import path from "node:path"
import { setup, git, repo, tmp, commitFile, send, stubSuffix } from "./helpers.js"

const branchExists = (dir, b) => { try { git(dir, "show-ref", "--verify", "--quiet", `refs/heads/${b}`); return true } catch { return false } }

test("registers the direct tools with schemas", async () => {
  const { tools } = await setup()
  assert.deepEqual(Object.keys(tools).sort(), ["escalate", "pr_merge", "pr_publish", "pr_ready", "pr_sync", "thread_close", "thread_create", "thread_list", "thread_send", "thread_status"])
  for (const t of Object.values(tools)) {
    assert.equal(t.options.codemode, false)
    assert.equal(t.input.type, "object")
    assert.ok(t.description.length > 20)
  }
})

test("create makes worktree, branch, session, permissions and record", async () => {
  const { w, call } = await setup()
  const out = await call("thread_create", { key: "feat-a", goal: "add A" })
  const r = w.record("feat-a")
  assert.match(r.branch, /^thread\/feat-a-[a-z0-9]{4}$/)
  const suffix = r.branch.slice(-4)
  assert.equal(git(r.worktree, "branch", "--show-current"), r.branch)
  assert.equal(path.basename(r.worktree), `feat-a-${suffix}`)
  assert.equal(r.baseCommit, git(w.canonical, "rev-parse", "HEAD"))
  assert.equal(r.status, "idle")
  assert.ok(out.includes(r.sessionID) && out.includes(r.worktree) && out.includes(r.branch))
  const c = w.creates[0]
  assert.equal(c.agent, "lead")
  assert.equal(c.title, "thread: feat-a")
  assert.equal(c.location.directory, r.worktree)
  assert.ok(c.metadata)
  assert.ok(c.permissions.every((p) => p.effect === "deny"))
  assert.deepEqual(c.permissions.map((p) => `${p.action} ${p.resource}`).sort(), [
    `edit ${w.canonical}/*`, `external_directory ${path.dirname(r.worktree)}/*`, "question *", "shell git -C * merge *", "shell git -C * push *",
    "shell gh pr create *", "shell gh pr merge *", "shell gh pr ready *", "shell git merge *", "shell git push *", "thread_* *",
  ].sort())
  assert.ok(!/uncommitted/i.test(out))
})

test("create from baseRef", async () => {
  const canonical = repo()
  const base = git(canonical, "rev-parse", "HEAD")
  commitFile(canonical, "b.txt", "b")
  const { w, call } = await setup({ canonical })
  await call("thread_create", { key: "old", goal: "g", baseRef: base })
  assert.equal(git(w.record("old").worktree, "rev-parse", "HEAD"), base)
})

test("invalid input is refused without side effects", async () => {
  const { w, call } = await setup()
  for (const key of ["", "Bad", "-x", "a b", "a/b", "x".repeat(49), "main-readonly", undefined, 5]) {
    assert.match(await call("thread_create", { key, goal: "g" }), /refused|error/i, String(key))
  }
  assert.match(await call("thread_create", { key: "ok", goal: "" }), /goal/i)
  for (const baseRef of ["--upload-pack=x", "nope"]) {
    assert.match(await call("thread_create", { key: "ok", goal: "g", baseRef }), /baseRef/i)
  }
  assert.equal(w.creates.length, 0)
  assert.deepEqual([...w.storage.keys()].filter((k) => k.startsWith("thread/")), [])
  assert.match(await call("thread_create", { key: "x".repeat(48), goal: "g" }), /thread\/x{48}-[a-z0-9]{4}/)
})

test("duplicate key is refused and a legacy branch does not block reuse of the key", async () => {
  const { w, call } = await setup()
  await call("thread_create", { key: "dup", goal: "g" })
  assert.match(await call("thread_create", { key: "dup", goal: "g" }), /already/i)
  const head = git(w.canonical, "rev-parse", "HEAD")
  git(w.canonical, "branch", "thread/taken", head)
  const out = await call("thread_create", { key: "taken", goal: "g" })
  assert.doesNotMatch(out, /refused|error/i)
  const r = w.record("taken")
  assert.match(r.branch, /^thread\/taken-[a-z0-9]{4}$/)
  assert.notEqual(r.branch, "thread/taken")
  assert.equal(git(r.worktree, "branch", "--show-current"), r.branch)
  assert.equal(git(w.canonical, "rev-parse", "refs/heads/thread/taken"), head)
  assert.equal(w.creates.length, 2)
})

test("concurrent creates of one key make one thread", async () => {
  const { w, call } = await setup()
  const out = await Promise.all([1, 2].map(() => call("thread_create", { key: "race", goal: "g" })))
  assert.equal(w.creates.length, 1)
  assert.equal(out.filter((o) => /refused/i.test(o)).length, 1)
})

test("not a git repo, and repo with no commits", async () => {
  for (const [canonical, re] of [[tmp(), /not a git repository/i], [repo({ commit: false }), /no commits/i]]) {
    const { w, call } = await setup({ canonical })
    assert.match(await call("thread_create", { key: "a", goal: "g" }), re)
    assert.equal(w.creates.length, 0)
  }
})

test("dirty canonical warns", async () => {
  const { w, call } = await setup()
  writeFileSync(path.join(w.canonical, "dirty.txt"), "x")
  assert.match(await call("thread_create", { key: "a", goal: "g" }), /uncommitted changes.*not see/is)
})

test("waits for project agents to load in the new location", async () => {
  const { w, call } = await setup()
  w.agentDelay = 3
  await call("thread_create", { key: "a", goal: "g" })
  assert.ok(w.agentListCalls > 3)
  assert.equal(w.creates.length, 1)
})

for (const [name, breakIt, re] of [
  ["session.create fails", (w) => { w.fail.sessionCreate = "boom-create" }, /boom-create/],
  ["storage fails", (w) => { w.fail.storageSet = "boom-store" }, /boom-store/],
  ["agent is missing", (w) => { w.agents = [] }, /agent.*lead/i],
]) {
  test(`criterion 7: partial failure cleans up: ${name}`, async (t) => {
    const { w, call } = await setup()
    stubSuffix(t, ["aaaa"])
    const folder = path.join(w.wtRoot, "a-aaaa")
    const branch = "thread/a-aaaa"
    git(w.canonical, "branch", "keep-me")
    breakIt(w)
    assert.match(await call("thread_create", { key: "a", goal: "g" }), re)
    assert.ok(!existsSync(folder))
    assert.deepEqual(w.removedWorktrees, [folder])
    assert.ok(!branchExists(w.canonical, branch))
    assert.ok(branchExists(w.canonical, "keep-me"))
    assert.equal(w.sessions.size, 0)
    assert.deepEqual([...w.storage.keys()].filter((k) => k.startsWith("thread/")), [])
    w.fail = {}; w.agents = ["lead"]
    assert.doesNotMatch(await call("thread_create", { key: "a", goal: "g" }), /refused|error/i)
    assert.equal(w.record("a").branch, branch)
  })
}

test("worktree.create failure touches nothing else", async () => {
  const { w, call } = await setup()
  w.fail.worktreeCreate = "boom-wt"
  assert.match(await call("thread_create", { key: "a", goal: "g" }), /boom-wt/)
  assert.equal(w.removedWorktrees.length, 0)
  assert.equal(git(w.canonical, "for-each-ref", "--format=%(refname:short)", "refs/heads/thread"), "")
})

test("list shows only this project's threads, across pages", async () => {
  const { w, call } = await setup()
  assert.match(await call("thread_list"), /no threads/i)
  await call("thread_create", { key: "a", goal: "goal-a" })
  await call("thread_create", { key: "b", goal: "goal-b" })
  w.storage.set("thread/other/z", { key: "z", goal: "foreign", status: "idle" })
  const out = await call("thread_list")
  for (const k of ["a", "b"]) assert.ok(out.includes(`goal-${k}`) && out.includes(w.record(k).sessionID) && out.includes(w.record(k).branch))
  assert.match(out, /idle/)
  assert.ok(!out.includes("foreign"))
})

test("record survives a new plugin instance", async () => {
  const { w, call } = await setup()
  await call("thread_create", { key: "a", goal: "g" })
  const other = await w.instance()
  assert.ok((await other.call("thread_list")).includes(w.record("a").sessionID))
  await send(other.call, "a")
  assert.equal(w.prompts[0].sessionID, w.record("a").sessionID)
  assert.equal(w.creates.length, 1)
})
