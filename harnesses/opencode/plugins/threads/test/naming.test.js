import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { setup, git, tmp, stubSuffix } from "./helpers.js"
import { sameFolder } from "../lib/git.js"

test("criterion 1: thread_create names branch and worktree with the same 4-char suffix", async () => {
  const { w, call } = await setup()
  const out = await call("thread_create", { key: "windows-support", goal: "g" })
  const r = w.record("windows-support")
  const m = /^thread\/windows-support-([a-z0-9]{4})$/.exec(r.branch)
  assert.ok(m, `unexpected branch ${r.branch}`)
  assert.equal(path.basename(r.worktree), `windows-support-${m[1]}`)
  assert.equal(git(r.worktree, "branch", "--show-current"), r.branch)
  assert.equal(w.creates.at(-1).title, "thread: windows-support")
  assert.ok(out.includes(r.branch) && out.includes(r.worktree))
})

test("criterion 2: taken candidates are skipped and 20 taken candidates are refused", async (t) => {
  const xdg = tmp()
  const beforeXdg = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = xdg
  t.after(() => { if (beforeXdg === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = beforeXdg })
  const root = path.join(xdg, "opencode", "worktree")
  mkdirSync(root, { recursive: true })

  // Local branch, origin remote-tracking branch and candidate folder are all taken.
  const { w, call } = await setup()
  const head = git(w.canonical, "rev-parse", "HEAD")
  git(w.canonical, "branch", "thread/a-aaaa", head)
  git(w.canonical, "update-ref", "refs/remotes/origin/thread/a-bbbb", head)
  const takenFolder = path.join(root, "a-cccc")
  mkdirSync(takenFolder)
  writeFileSync(path.join(takenFolder, "marker"), "keep")
  stubSuffix(t, ["aaaa", "bbbb", "cccc", "dddd"])
  const out = await call("thread_create", { key: "a", goal: "g" })
  assert.doesNotMatch(out, /refused|error/i)
  const r = w.record("a")
  assert.equal(r.branch, "thread/a-dddd")
  assert.equal(path.basename(r.worktree), "a-dddd")
  assert.equal(git(w.canonical, "rev-parse", "refs/heads/thread/a-aaaa"), head)
  assert.equal(git(w.canonical, "rev-parse", "refs/remotes/origin/thread/a-bbbb"), head)
  assert.ok(existsSync(takenFolder))
  assert.equal(readFileSync(path.join(takenFolder, "marker"), "utf8"), "keep")

  // A registered git worktree whose path basename is the candidate folder.
  const second = await setup()
  const registered = path.join(tmp(), "a-eeee")
  git(second.w.canonical, "worktree", "add", "-q", "--detach", registered, "HEAD")
  stubSuffix(t, ["eeee", "ffff"])
  await second.call("thread_create", { key: "a", goal: "g" })
  const r2 = second.w.record("a")
  assert.equal(r2.branch, "thread/a-ffff")
  assert.equal(path.basename(r2.worktree), "a-ffff")
  assert.ok(existsSync(registered))
  const worktrees = git(second.w.canonical, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9).trim())
  assert.ok(worktrees.some((p) => sameFolder(p, registered)), worktrees.join("\n"))

  // Twenty consecutive taken candidates refuse and leave nothing behind.
  const third = await setup()
  const suffixes = Array.from({ length: 20 }, (_, i) => String(i).padStart(4, "0"))
  const thirdHead = git(third.w.canonical, "rev-parse", "HEAD")
  for (const s of suffixes) git(third.w.canonical, "branch", `thread/a-${s}`, thirdHead)
  stubSuffix(t, suffixes)
  const refused = await third.call("thread_create", { key: "a", goal: "g" })
  assert.match(refused, /could not|after 20/i)
  assert.equal(third.w.creates.length, 0)
  assert.equal(third.w.sessions.size, 0)
  assert.equal(third.w.removedWorktrees.length, 0)
  assert.deepEqual([...third.w.storage.keys()].filter((k) => k.startsWith("thread/")), [])
  assert.deepEqual(readdirSync(third.w.wtRoot), [])
  assert.deepEqual(readdirSync(root), ["a-cccc"])
  const refs = git(third.w.canonical, "for-each-ref", "--format=%(refname:short)", "refs/heads/thread").trim().split("\n").filter(Boolean).sort()
  assert.deepEqual(refs, suffixes.map((s) => `thread/a-${s}`).sort())
  assert.equal(git(third.w.canonical, "rev-parse", "refs/heads/thread/a-0000"), thirdHead)
})

test("criterion 8: a 48-char key fits the length limits and a 49-char key is refused", async () => {
  const { w, call } = await setup()
  const key = "x".repeat(48)
  const out = await call("thread_create", { key, goal: "g" })
  assert.doesNotMatch(out, /refused|error/i)
  const r = w.record(key)
  assert.match(r.branch, /^thread\/x{48}-[a-z0-9]{4}$/)
  assert.equal(r.branch.length, 60)
  assert.equal(path.basename(r.worktree).length, 53)
  const m = /-([a-z0-9]{4})$/.exec(r.branch)
  assert.equal(path.basename(r.worktree), `${key}-${m[1]}`)
  const longer = `${key}x`
  assert.match(await call("thread_create", { key: longer, goal: "g" }), /refused/i)
  assert.equal(w.record(longer), undefined)
  assert.equal(w.creates.length, 1)
})
