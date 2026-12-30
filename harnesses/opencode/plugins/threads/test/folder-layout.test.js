import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { setup, tmp, stubSuffix } from "./helpers.js"

test("criterion 2 extension: an existing folder under the project's nested worktree folder is skipped", async (t) => {
  const xdg = tmp()
  const beforeXdg = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = xdg
  t.after(() => { if (beforeXdg === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = beforeXdg })
  const takenFolder = path.join(xdg, "opencode", "worktree", "abcdef", "a-aaaa")
  mkdirSync(takenFolder, { recursive: true })
  writeFileSync(path.join(takenFolder, "marker"), "keep")

  const { w, call } = await setup({ projectID: "abcdef0123456789" })
  stubSuffix(t, ["aaaa", "bbbb"])
  const out = await call("thread_create", { key: "a", goal: "g" })
  assert.doesNotMatch(out, /refused|error/i)
  const r = w.record("a")
  assert.equal(r.branch, "thread/a-bbbb")
  assert.equal(path.basename(r.worktree), "a-bbbb")
  assert.ok(existsSync(takenFolder))
  assert.equal(existsSync(path.join(takenFolder, "marker")), true)
})
