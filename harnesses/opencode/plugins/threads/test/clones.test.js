import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, renameSync, rmSync, symlinkSync } from "node:fs"
import path from "node:path"
import { setup, world, git, repo, tmp, commitFile } from "./helpers.js"

const hasBranch = (dir, b) => {
  try {
    git(dir, "show-ref", "--verify", "--quiet", `refs/heads/${b}`)
    return true
  } catch {
    return false
  }
}

// Two clones of one project: A is the remembered folder, B is the current clone.
function clonePair() {
  const A = repo()
  const parent = tmp()
  const B = path.join(parent, "B")
  git(parent, "clone", "-q", A, B)
  git(B, "config", "user.email", "t@example.invalid")
  git(B, "config", "user.name", "t")
  git(B, "config", "threads.pullRequest", "off")
  git(B, "config", "core.autocrlf", "false")
  git(B, "config", "core.symlinks", "true")
  const projectID = git(A, "rev-parse", "HEAD")
  const w = world({ canonical: B, projectID })
  w.patchProject({ canonical: A })
  return { A, B, w, projectID }
}

const switchCommand = (w, canonical) =>
  `opencode api project.update --param projectID=${w.projectID} --data '${JSON.stringify({ canonical })}'`

function assertRefused(w, out, { remembered, current, missing = false }) {
  assert.ok(out.startsWith("Refused:"), out)
  assert.ok(out.includes(remembered), `names remembered folder: ${out}`)
  assert.ok(out.includes(current), `names current folder: ${out}`)
  assert.ok(out.includes(switchCommand(w, current)), `gives the exact switch command: ${out}`)
  assert.match(out, /threads opened in the other clone may be affected/i)
  if (missing) assert.match(out, /missing/i)
  assert.equal(w.creates.length, 0, "no session created")
  assert.equal(w.sessions.size, 0, "no session stored")
  assert.deepEqual([...w.storage.keys()].filter((k) => k.startsWith("thread/")), [], "no thread record")
  assert.equal(w.projectRow().worktree, remembered, "remembered folder unchanged")
}

function assertNoCloneSideEffects(A, B, beforeA, beforeB) {
  if (A && existsSync(A)) {
    assert.equal(git(A, "branch", "--list", "thread/*"), "", "no thread branches in A")
    assert.equal(git(A, "worktree", "list", "--porcelain"), beforeA, "worktrees unchanged in A")
  }
  assert.equal(git(B, "branch", "--list", "thread/*"), "", "no thread branches in B")
  assert.equal(git(B, "worktree", "list", "--porcelain"), beforeB, "worktrees unchanged in B")
}

test("refuses when the remembered clone lacks the base commit (criterion 1a)", async () => {
  const { A, B, w } = clonePair()
  commitFile(B, "b.txt", "b")
  const beforeA = git(A, "worktree", "list", "--porcelain")
  const beforeB = git(B, "worktree", "list", "--porcelain")
  const { call } = await w.instance()
  const out = await call("thread_create", { key: "x", goal: "g" })
  assertRefused(w, out, { remembered: A, current: B })
  assertNoCloneSideEffects(A, B, beforeA, beforeB)
})

test("refuses when the remembered folder is missing (criterion 1b)", async () => {
  for (const remove of ["rename", "delete"]) {
    const { A, B, w } = clonePair()
    if (remove === "rename") renameSync(A, `${A}-moved`)
    else rmSync(A, { recursive: true, force: true })
    const beforeB = git(B, "worktree", "list", "--porcelain")
    const { call } = await w.instance()
    const out = await call("thread_create", { key: "x", goal: "g" })
    assertRefused(w, out, { remembered: A, current: B, missing: true })
    assertNoCloneSideEffects(undefined, B, undefined, beforeB)
  }
})

test("refuses when the remembered clone has the commit (criterion 1c)", async () => {
  const { A, B, w } = clonePair()
  const beforeA = git(A, "worktree", "list", "--porcelain")
  const beforeB = git(B, "worktree", "list", "--porcelain")
  const { call } = await w.instance()
  const out = await call("thread_create", { key: "x", goal: "g" })
  assertRefused(w, out, { remembered: A, current: B })
  assertNoCloneSideEffects(A, B, beforeA, beforeB)
})

test("creates normally when the remembered folder is the current clone (criterion 2)", async () => {
  const canonical = repo()
  const { w, call } = await setup({ canonical })
  const out = await call("thread_create", { key: "x", goal: "g" })
  assert.match(out, /^Created from /m)
  const record = w.record("x")
  assert.match(record.branch, /^thread\/x-[a-z0-9]{4}$/)
  assert.equal(hasBranch(canonical, record.branch), true)
  assert.ok(record && existsSync(record.worktree))
  assert.equal(w.sessions.size, 1)
  assert.equal(w.projectRow().worktree, canonical)
})

test("creates when the remembered folder is a symlink to the current clone (criterion 2)", async () => {
  const B = repo()
  const linkParent = tmp()
  const link = path.join(linkParent, "B-link")
  symlinkSync(B, link, process.platform === "win32" ? "junction" : "dir")
  const w = world({ canonical: B })
  w.patchProject({ canonical: link })
  const { call } = await w.instance()
  const out = await call("thread_create", { key: "x", goal: "g" })
  assert.match(out, /^Created from /m)
  assert.equal(hasBranch(B, w.record("x").branch), true)
  assert.ok(w.record("x"))
  assert.equal(w.projectRow().worktree, link)
})

test("creates from a linked worktree of the same clone (criterion 3)", async () => {
  const B = repo()
  const W = path.join(tmp(), "W")
  git(B, "worktree", "add", "-q", "-b", "side", W)
  const w = world({ canonical: B })
  w.patchProject({ canonical: B })
  w.location = { directory: W, project: { id: w.projectID, directory: W, canonical: B } }
  const { call } = await w.instance()
  const out = await call("thread_create", { key: "x", goal: "g" })
  assert.match(out, /^Created from /m)
  assert.equal(hasBranch(B, w.record("x").branch), true)
  assert.ok(existsSync(w.record("x").worktree))
  assert.equal(w.projectRow().worktree, B)
})
