import test from "node:test"
import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import { setup, git } from "./helpers.js"

test("criterion 4: baseRef longer than 255 characters is refused without echoing the full input", async () => {
  const { w, call } = await setup()
  const worktrees = git(w.canonical, "worktree", "list", "--porcelain")
  const long = "x".repeat(300)

  const out = await call("thread_create", { key: "ok", goal: "g", baseRef: long })

  assert.match(out, /baseRef/i)
  assert.ok(!out.includes("x".repeat(100)), "output must not include the full long baseRef")
  assert.equal(w.record("ok"), undefined)
  assert.equal(w.creates.length, 0)
  assert.equal(w.sessions.size, 0)
  assert.deepEqual([...w.storage.keys()].filter((k) => k.startsWith("thread/")), [])
  assert.deepEqual(readdirSync(w.wtRoot), [])
  assert.equal(git(w.canonical, "branch", "--list", "thread/*"), "")
  assert.equal(git(w.canonical, "worktree", "list", "--porcelain"), worktrees)
})
