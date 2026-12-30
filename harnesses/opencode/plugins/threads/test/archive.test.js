import test from "node:test"
import assert from "node:assert/strict"
import { writeFileSync, existsSync, mkdirSync } from "node:fs"
import path from "node:path"
import { homedir } from "node:os"
import { setup, send, turn, git, commitFile } from "./helpers.js"

// Windows filenames cannot contain double quotes.
const UNICODE = process.platform === "win32" ? " my sécret k.key" : ' my sécret "k".key'

async function withThread(ignore) {
  const s = await setup()
  if (ignore) commitFile(s.w.canonical, ".gitignore", ignore)
  await s.call("thread_create", { key: "a", goal: "g" })
  return { ...s, wt: s.w.record("a").worktree }
}
const put = (wt, file, body = "x") => {
  mkdirSync(path.dirname(path.join(wt, file)), { recursive: true })
  writeFileSync(path.join(wt, file), body)
}
const close = (call, extra) => call("thread_close", { key: "a", ...extra })
const open = (w, wt) => {
  assert.notEqual(w.record("a").status, "closed")
  assert.ok(existsSync(wt))
  assert.equal(w.archived.length, 0)
}

test("close removes the worktree, then archives, then marks closed; deletes nothing else", async () => {
  const { w, call, wt } = await withThread()
  const out = await close(call)
  assert.match(out, /Status: closed/)
  assert.match(out, /archived/i)
  assert.deepEqual(w.archived, [{ sessionID: w.record("a").sessionID, status: "idle", worktreeExisted: false }])
  assert.equal(w.removedSessions.length, 0)
  assert.ok(!existsSync(wt))
})

test("unmerged work is closed and reported as not merged; the branch keeps it", async () => {
  const { w, call, wt } = await withThread()
  commitFile(wt, "n.txt", "n")
  const tip = git(wt, "rev-parse", "HEAD")
  const out = await close(call)
  assert.ok(out.includes(`${w.record("a").branch} is not merged`), out)
  assert.match(out, /kept/i)
  assert.equal(git(w.canonical, "rev-parse", `refs/heads/${w.record("a").branch}`), tip)
  assert.ok(!existsSync(wt))
})

test("a detached HEAD reachable from the branch is closed", async () => {
  const { call, wt } = await withThread()
  commitFile(wt, "n.txt", "n")
  git(wt, "switch", "-q", "--detach", "main")
  assert.match(await close(call), /Status: closed/)
  assert.ok(!existsSync(wt))
})

test("a missing branch with an unmerged HEAD is refused", async () => {
  const { w, call, wt } = await withThread()
  commitFile(wt, "n.txt", "n")
  git(wt, "switch", "-q", "--detach")
  git(w.canonical, "branch", "-q", "-D", w.record("a").branch)
  assert.match(await close(call), /Refused:.*not reachable/is)
  open(w, wt)
})

const DIRS = ["build", ".dart_tool", "node_modules", "Pods", ".gradle", ".symlinks", "ephemeral", ".idea", "DerivedData", ".kotlin", ".cxx", "coverage", "dist", ".next", "target", "__pycache__", ".venv"]
const FILES = [".flutter-plugins", ".flutter-plugins-dependencies", ".DS_Store", "local.properties", "Generated.xcconfig", "flutter_export_environment.sh", "GeneratedPluginRegistrant.java", "GeneratedPluginRegistrant.swift", "app.iml", "mod.pyc"]

for (const [name, ignore, files] of [
  ["collapsed build directories", DIRS.map((d) => `${d}/\n`).join(""), DIRS.flatMap((d) => [`${d}/out`, `pkg/deep/${d}/out`])],
  ["files listed individually inside them", "*.o\n", DIRS.map((d) => `x/${d}/f.o`)],
  ["generated files", FILES.join("\n"), FILES.flatMap((f) => [f, `ios/Flutter/${f}`])],
  // git does not list what is inside a collapsed directory
  [".env inside a collapsed build/", "build/\n", ["build/.env"]],
  [".env inside a dependency cache", ".env*\n", ["node_modules/p/.env", ".dart_tool/.env.local"]],
  [".env.example in build output", ".env.example\n", ["build/.env.example"]],
]) {
  test(`ignored files deleted silently: ${name}`, async () => {
    const { w, call, wt } = await withThread(ignore)
    for (const f of files) put(wt, f)
    assert.match(await close(call), /Status: closed/)
    assert.ok(!existsSync(wt))
    assert.equal(w.record("a").status, "closed")
  })
}

for (const [name, ignore, file, listed = file] of [
  [".env", ".env\n", ".env"],
  [".env.production", ".env*\n", "app/.env.production"],
  [".env listed inside build/", ".env\n", "build/.env"],
  [".env.local listed inside dist/", "*.local\n", "dist/.env.local"],
  ["a file that only shares a directory name", "build\n", "build"],
  ["a segment that only contains a directory name", "*.bin\n", "mybuild/x.bin"],
  ["an unknown ignored directory", "data/\n", "data/db", "data/"],
  ["a directory that does not match itself", "*.sqlite\n", "data/a.sqlite"],
  ["a name with spaces and unicode", "*.key\n", UNICODE],
]) {
  test(`ignored files refused: ${name}`, async () => {
    const { w, call, wt } = await withThread(ignore)
    put(wt, file)
    const out = await close(call)
    assert.match(out, /Refused:.*ignored/is)
    assert.ok(out.split("\n").includes(listed), out)
    open(w, wt)
    assert.match(await close(call, { discardIgnored: "yes" }), /Refused/)
    assert.match(await close(call, { discardIgnored: true }), /Status: closed/)
    assert.ok(!existsSync(wt))
  })
}

test("only the files that would be lost are listed, at most 20", async () => {
  const { w, call, wt } = await withThread("*.local\nbuild/\n")
  put(wt, "build/out")
  for (let i = 0; i < 25; i++) put(wt, `f${String(i).padStart(2, "0")}.local`)
  const out = await close(call)
  assert.equal(out.split("\n").filter((l) => l.endsWith(".local")).length, 20)
  assert.match(out, /5 more/)
  assert.ok(!out.includes("build/"))
  assert.match(out, /discardIgnored/)
  open(w, wt)
})

test("discardIgnored does not discard uncommitted work", async () => {
  const { w, call, wt } = await withThread()
  put(wt, "u.txt")
  assert.match(await close(call, { discardIgnored: true }), /Refused:.*uncommitted/is)
  open(w, wt)
})

test("keepWorktree skips the checks, still archives and closes", async () => {
  const { w, call, wt } = await withThread(".env\n")
  put(wt, ".env")
  put(wt, "u.txt")
  const out = await close(call, { keepWorktree: true })
  assert.match(out, /Status: closed/)
  assert.ok(existsSync(wt))
  assert.equal(w.removedWorktrees.length, 0)
  assert.equal(w.archived.length, 1)
})

for (const [name, breakIt, re] of [
  ["the method is missing", (w) => { const ctx = w.ctx; w.ctx = () => { const c = ctx(); delete c.session.update; return c } }, /not archived/i],
  ["it throws", (w) => { w.fail.archive = "boom-archive" }, /not archived.*boom-archive/i],
  ["the session is not found", (w) => { w.sessions.clear() }, /not archived.*not found/i],
]) {
  test(`the thread still closes when archive fails: ${name}`, async () => {
    const { w, call } = await withThread()
    breakIt(w)
    const out = await (await w.instance()).call("thread_close", { key: "a" })
    assert.match(out, re)
    assert.match(out, /Status: closed/)
    assert.equal(w.record("a").status, "closed")
  })
}

test("a failed worktree removal leaves the thread open and unarchived", async () => {
  const { w, call, wt } = await withThread()
  w.fail.worktreeRemove = "boom-remove"
  assert.match(await close(call), /boom-remove/)
  open(w, wt)
})

test("concurrent closes remove once", async () => {
  const { w, call } = await withThread()
  const out = await Promise.all([close(call), close(call)])
  assert.equal(w.removedWorktrees.length, 1)
  assert.equal(out.filter((o) => /in flight/i.test(o)).length, 1)
})

test("closing main-readonly archives it; the next use gets a fresh session", async () => {
  const { w, call } = await setup()
  await turn(w, call, "main-readonly", "q")
  const first = w.record("main-readonly").sessionID
  assert.match(await call("thread_close", { key: "main-readonly" }), /Status: closed/)
  assert.equal(w.archived[0].sessionID, first)
  await turn(w, call, "main-readonly", "q")
  assert.notEqual(w.record("main-readonly").sessionID, first)
})

test("a thread closed by the old version has its worktree removed under the same checks", async () => {
  const { w, call, wt } = await withThread()
  w.storage.set(`thread/${w.projectID}/a`, { ...w.record("a"), status: "closed" })
  put(wt, "u.txt")
  assert.match(await close(call), /Refused:.*uncommitted/is)
  assert.ok(existsSync(wt))
  git(wt, "clean", "-qfd")
  assert.match(await close(call), /Status: closed/)
  assert.ok(!existsSync(wt))
  assert.match(await close(call), /Status: closed/)
})

const rules = (session) => session.permissions.filter((p) => p.action === "external_directory")

test("a lead thread is denied its sibling worktrees only", async () => {
  const { w, wt } = await withThread()
  assert.deepEqual(rules(w.creates[0]), [{ action: "external_directory", resource: `${path.dirname(wt)}/*`, effect: "deny" }])
})

for (const xdg of ["/custom/data", "", undefined]) {
  test(`main-readonly may read the worktree root (XDG_DATA_HOME=${JSON.stringify(xdg)})`, async (t) => {
    const before = process.env.XDG_DATA_HOME
    t.after(() => (before === undefined ? delete process.env.XDG_DATA_HOME : (process.env.XDG_DATA_HOME = before)))
    if (xdg === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = xdg
    const { w, call } = await setup()
    await send(call, "main-readonly", "q")
    const root = xdg || path.join(homedir(), ".local/share")
    assert.deepEqual(rules(w.creates[0]), [{ action: "external_directory", resource: `${path.join(root, "opencode/worktree")}/*`, effect: "allow" }])
    const all = w.creates[0].permissions.map((p) => `${p.effect} ${p.action} ${p.resource}`)
    assert.ok(all.indexOf("deny * *") < all.findIndex((p) => p.startsWith("allow external_directory")))
    assert.ok(all.includes("deny read *.env") && all.includes("deny read *.env.*"))
  })
}

test("tool descriptions state when to close, discard and build on a thread", async () => {
  const { tools } = await setup()
  const { thread_close: c, thread_create: n } = tools
  assert.match(c.description, /only when the user explicitly asks/i)
  assert.match(c.description, /discardIgnored.*(seen|saw).*agreed/is)
  assert.deepEqual(Object.keys(c.input.properties).sort(), ["discardIgnored", "keepWorktree", "key"])
  const baseRef = n.input.properties.baseRef.description
  assert.match(baseRef.replaceAll("thread/<key>", ""), /\bkey\b/i)
  assert.match(baseRef, /\bbranch\b/i)
  assert.match(baseRef, /\bcommit\b/i)
  assert.match(baseRef, /thread\/<key>/)
})
