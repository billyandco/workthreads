import test from "node:test"
import assert from "node:assert/strict"
import { writeFileSync, existsSync, rmSync } from "node:fs"
import path from "node:path"
import { setup, send, git, commitFile } from "./helpers.js"

async function withThread() {
  const s = await setup()
  await s.call("thread_create", { key: "a", goal: "g" })
  return { ...s, wt: s.w.record("a").worktree }
}
const branch = (w) => git(w.canonical, "rev-parse", `refs/heads/${w.record("a").branch}`)

test("default close removes the worktree, keeps the branch; closing again is harmless", async () => {
  const { w, call, wt } = await withThread()
  const out = await call("thread_close", { key: "a" })
  assert.equal(w.record("a").status, "closed")
  assert.ok(!existsSync(wt) && branch(w))
  assert.ok(out.includes(w.record("a").sessionID) && out.includes(wt))
  assert.match(await call("thread_close", { key: "a" }), /closed/i)
  assert.match(await call("thread_close", { key: "nope" }), /no thread/i)
})

test("a merged branch is reported as merged and kept", async () => {
  const { w, call, wt } = await withThread()
  commitFile(wt, "n.txt", "n")
  git(w.canonical, "merge", "-q", "--ff-only", w.record("a").branch)
  const out = await call("thread_close", { key: "a" })
  assert.ok(out.includes(`${w.record("a").branch} is merged`), out)
  assert.match(out, /kept/i)
  assert.ok(!existsSync(wt))
  assert.ok(branch(w))
  assert.equal(w.record("a").status, "closed")
})

test("refuses while running", async () => {
  const { w, call, wt } = await withThread()
  w.busy(w.session("a"))
  assert.match(await call("thread_close", { key: "a", removeWorktree: true }), /refused.*running/i)
  w.idle(w.session("a"))
  w.busy(w.child(w.session("a")))
  assert.match(await call("thread_close", { key: "a" }), /refused.*running/i)
  assert.notEqual(w.record("a").status, "closed")
  assert.ok(existsSync(wt))
})

test("refuses while a send is in flight", async () => {
  const { w, call } = await withThread()
  const sending = send(call, "a")
  assert.match(await call("thread_close", { key: "a" }), /refused/i)
  await sending
})

for (const [name, dirty, re] of [
  ["untracked file", (w, wt) => writeFileSync(path.join(wt, "u.txt"), "u"), /dirty|uncommitted/i],
  ["modified file", (w, wt) => writeFileSync(path.join(wt, "a.txt"), "changed"), /dirty|uncommitted/i],
  ["unmerged detached HEAD", (w, wt) => { git(wt, "switch", "-q", "--detach"); commitFile(wt, "n.txt", "n") }, /not reachable/i],
]) {
  test(`close refuses: ${name}`, async () => {
    const { w, call, wt } = await withThread()
    dirty(w, wt)
    const out = await call("thread_close", { key: "a" })
    assert.match(out, /refused/i)
    assert.match(out, re)
    assert.ok(existsSync(wt))
    assert.equal(w.removedWorktrees.length, 0)
    assert.notEqual(w.record("a").status, "closed")
  })
}

test("missing worktree directory is reported and the thread closes", async () => {
  const { w, call, wt } = await withThread()
  rmSync(wt, { recursive: true, force: true })
  assert.match(await send(call, "a"), /worktree.*missing/i)
  assert.match(await call("thread_close", { key: "a", removeWorktree: true }), /missing/i)
  assert.equal(w.record("a").status, "closed")
  assert.ok(branch(w))
})
