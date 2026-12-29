// OpenCode derives a project's ID from its remote, or from its first commit without one,
// so the ID changes when a project is put on GitHub.
import test from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { world, repo, git, commitFile, turn, tmp } from "./helpers.js"

const create = (i, key) => i.call("thread_create", { key, goal: "g" })

test("threads survive a project ID that changes while the server runs", async () => {
  const w = world()
  const before = await w.instance()
  await create(before, "a")
  const { sessionID } = w.record("a")
  const old = w.projectID
  w.projectID = "remote-id"
  const after = await w.instance()
  assert.match(await after.call("thread_list"), /^Thread: a$/m)
  await create(after, "b")
  assert.match(await before.call("thread_list"), /^Thread: b$/m)
  const out = await after.tools.escalate.execute({}, { signal: new AbortController().signal, sessionID })
  assert.doesNotMatch(out.content, /not a thread/)
  await after.call("thread_close", { key: "a" })
  await after.call("thread_close", { key: "b" })
  assert.deepEqual(w.removedFrom, [old, "remote-id"], "a worktree is removed from the project that made it")
})

test("a report still arrives when the ID changed between sending and restarting", async () => {
  const w = world()
  const before = await w.instance()
  await create(before, "a")
  w.projectID = "remote-id-2"
  const after = await w.instance()
  assert.match(await turn(w, after.call, "a"), /^Status: done/m)
})

test("threads stored under the first commit's ID are found once a remote exists", async () => {
  const canonical = repo()
  const w = world({ canonical })
  const remote = w.projectID
  w.projectID = git(canonical, "rev-list", "--max-parents=0", "HEAD")
  await create(await w.instance(), "a")
  // As left by a version that did not record which ID a checkout uses.
  for (const key of [...w.storage.keys()]) if (!key.startsWith("thread/")) w.storage.delete(key)
  w.projectID = remote
  commitFile(canonical, "b.txt", "b")
  assert.match(await (await w.instance()).call("thread_list"), /^Thread: a$/m)
})

test("a project that already has threads under its remote ID keeps them", async () => {
  const w = world()
  await create(await w.instance(), "a")
  for (const key of [...w.storage.keys()]) if (!key.startsWith("thread/")) w.storage.delete(key)
  const s = await w.instance()
  assert.match(await s.call("thread_list"), /^Thread: a$/m)
})

test("another project's threads are never shown", async () => {
  const w = world()
  await create(await w.instance(), "a")
  const other = world()
  other.storage = w.storage
  assert.equal(await (await other.instance()).call("thread_list"), "No threads in this project.")
})

test("a clone does not take over the threads of the project it was copied from", async () => {
  const canonical = repo()
  const w = world({ canonical })
  w.projectID = git(canonical, "rev-list", "--max-parents=0", "HEAD")
  await create(await w.instance(), "a")
  const copy = path.join(tmp(), "copy")
  git(canonical, "clone", "-q", canonical, copy)
  const clone = world({ canonical: copy })
  clone.storage = w.storage
  assert.equal(await (await clone.instance()).call("thread_list"), "No threads in this project.")
})

test("another project at the same path does not inherit threads", async () => {
  const w = world()
  await create(await w.instance(), "a")
  const next = world({ canonical: repo() })
  next.storage = w.storage
  w.storage.set(`home/${next.canonical}`, w.projectID)
  assert.equal(await (await next.instance()).call("thread_list"), "No threads in this project.")
})

test("an instance that loads before the first thread is saved uses the same ID", async () => {
  const w = world()
  const before = await w.instance()
  const old = w.projectID
  w.projectID = "remote-id-3"
  const after = await w.instance()
  w.projectID = old
  await create(before, "a")
  assert.match(await after.call("thread_list"), /^Thread: a$/m)
})

test("a storage failure while loading does not take the tools away", async () => {
  const w = world()
  const ctx = w.ctx
  let calls = 0
  w.ctx = () => { const c = ctx(); const { get } = c.storage; c.storage.get = async (k) => { if (!calls++) throw new Error("busy"); return get(k) }; return c }
  assert.match(await create(await w.instance(), "a"), /^Thread: a$/m)
})
