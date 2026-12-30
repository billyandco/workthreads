// Ways a close could lose work that `git status` does not show, and delivery that must not stall.
import test from "node:test"
import assert from "node:assert/strict"
import { writeFileSync, existsSync, mkdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs"
import { execFileSync } from "node:child_process"
import path from "node:path"
import { setup, turn, until, sleep, git, commitFile, repo, send, tmp, REPORT } from "./helpers.js"

async function withThread(prepare, options) {
  const s = await setup({ options })
  prepare?.(s.w.canonical)
  await s.call("thread_create", { key: "a", goal: "g" })
  return { ...s, wt: s.w.record("a").worktree }
}
const put = (dir, file, body = "USER DATA") => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
  writeFileSync(path.join(dir, file), body)
}
const close = (call, extra) => call("thread_close", { key: "a", ...extra })
const refused = async (s, re, extra) => {
  const out = await close(s.call, extra)
  assert.match(out, re)
  assert.notEqual(s.w.record("a").status, "closed")
  assert.ok(existsSync(s.wt))
  assert.equal(s.w.removedWorktrees.length, 0)
  return out
}
const closes = async (s, extra) => {
  const out = await close(s.call, extra)
  assert.match(out, /Status: closed/)
  assert.ok(!existsSync(s.wt))
  return out
}

// 1: submodules
const submodule = (canonical) => {
  git(canonical, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo(), "sub mod")
  git(canonical, "commit", "-qm", "submodule")
}

for (const [name, fill] of [
  ["a user file", (wt) => put(wt, "sub mod/notes.txt")],
  ["a broken .git file", (wt) => put(wt, "sub mod/.git", "gitdir: /nowhere\n")],
]) {
  test(`an uninitialised submodule directory holding ${name} is refused`, async () => {
    const s = await withThread(submodule)
    fill(s.wt)
    const out = await refused(s, /Refused:.*submodule/is)
    assert.ok(out.includes("sub mod"))
    await refused(s, /Refused:.*submodule/is, { discardIgnored: true })
  })
}

test("an empty uninitialised submodule directory does not block", async () => {
  await closes(await withThread(submodule))
})

// 2: hidden tracked edits
// Windows filenames cannot contain quotes or newlines.
const ODD = process.platform === "win32" ? "-odd näme cfg.txt" : "-odd \"näme\"\ncfg.txt"
const tracked = (canonical) => {
  commitFile(canonical, "cfg.txt", "default\n")
  commitFile(canonical, ODD, "default\n")
  symlinkSync("cfg.txt", path.join(canonical, "link"))
  git(canonical, "add", "-A")
  git(canonical, "commit", "-qm", "link")
}
const hide = (wt, file, ...flags) => {
  for (const flag of flags) git(wt, "update-index", flag, "--", file)
}

for (const [name, file, flags, edit] of [
  ["skip-worktree", "cfg.txt", ["--skip-worktree"]],
  ["assume-unchanged", "cfg.txt", ["--assume-unchanged"]],
  ["both flags", "cfg.txt", ["--skip-worktree", "--assume-unchanged"]],
  ["an odd filename", ODD, ["--skip-worktree"]],
  ["a retargeted symlink", "link", ["--assume-unchanged"], (wt) => {
    unlinkSync(path.join(wt, "link"))
    symlinkSync("a.txt", path.join(wt, "link"))
  }],
]) {
  test(`a hidden edit is refused and named: ${name}`, async () => {
    const s = await withThread(tracked)
    hide(s.wt, file, ...flags)
    if (edit) edit(s.wt)
    else put(s.wt, file)
    assert.equal(git(s.wt, "status", "--porcelain"), "")
    const out = await refused(s, /Refused:.*hidden/is)
    assert.ok(out.includes(file.includes("\n") ? JSON.stringify(file) : file), out)
    await refused(s, /Refused:.*hidden/is, { discardIgnored: true })
  })
}

test("unmodified and absent flagged files do not block", async () => {
  const s = await withThread((c) => {
    commitFile(c, ".gitattributes", "*.crlf text eol=crlf\n")
    tracked(c)
    commitFile(c, "win.crlf", "one\ntwo\n")
  })
  rmSync(path.join(s.wt, "win.crlf"))
  git(s.wt, "checkout", "-q", "--", "win.crlf")
  hide(s.wt, "win.crlf", "--assume-unchanged")
  hide(s.wt, "link", "--skip-worktree")
  hide(s.wt, "cfg.txt", "--skip-worktree")
  hide(s.wt, ODD, "--skip-worktree")
  rmSync(path.join(s.wt, ODD))
  await closes(s)
})

// 3: the ignored list
const SECRETS = [".env", "srv/.env.local", "a.jks", "a.keystore", "a.p8", "a.p12", "a.pem", "a.key", "android/key.properties",
  "android/app/google-services.json", "ios/GoogleService-Info.plist"]
const ignoreAll = (canonical) => commitFile(canonical, ".gitignore", "*.log\n*.env*\n.env*\n*.jks\n*.keystore\n*.p8\n*.p12\n*.pem\n*.key\nkey.properties\ngoogle-services.json\nGoogleService-Info.plist\n")
const listed = (out) => out.split("\n").filter((line) => /\.log$|env|\.jks|\.keystore|\.p8|\.p12|\.pem|\.key|key\.properties|google|Google/.test(line) && !/^(Refused|Move)/.test(line))

test("secret-looking files come first and are never cut", async () => {
  const s = await withThread(ignoreAll)
  for (let i = 0; i < 25; i++) put(s.wt, `0${String(i).padStart(2, "0")}.log`)
  const many = Array.from({ length: 15 }, (_, i) => `z/${"k".repeat(120)}${i}.pem`)
  for (const f of [...SECRETS, ...many]) put(s.wt, f)
  const out = await refused(s, /Refused:.*ignored/is)
  const names = listed(out)
  assert.deepEqual(names.slice(0, 26).sort(), [...SECRETS, ...many].sort())
  assert.equal(names.length, 26, "no room left for the rest")
  assert.match(out, /\b25 more/)
})

test("long names are dropped whole and counted", async () => {
  const s = await withThread(ignoreAll)
  const all = Array.from({ length: 12 }, (_, i) => `${"n".repeat(200)}${String(i).padStart(2, "0")}.log`)
  for (const f of all) put(s.wt, f)
  const out = await refused(s, /Refused:.*ignored/is)
  const shown = out.split("\n").filter((line) => line.startsWith("nnn"))
  assert.ok(shown.length > 0 && shown.length < 12)
  assert.ok(shown.every((line) => all.includes(line)))
  assert.ok(shown.join("\n").length <= 1500)
  assert.match(out, new RegExp(`\\b${12 - shown.length} more`))
  assert.ok(!out.includes("truncated"))
})

test("discardIgnored is honoured only for the list that was refused", async () => {
  const s = await withThread(ignoreAll)
  put(s.wt, "a.log")
  // never shown
  await refused(s, /Refused:.*ignored/is, { discardIgnored: true })
  put(s.wt, ".env")
  const out = await refused(s, /Refused:.*ignored/is, { discardIgnored: true })
  assert.ok(out.includes(".env"))
  await closes(s, { discardIgnored: true })
})

test("a change outside the displayed part of the list is noticed", async () => {
  const s = await withThread(ignoreAll)
  for (let i = 0; i < 25; i++) put(s.wt, `f${String(i).padStart(2, "0")}.log`)
  const first = await refused(s, /Refused:.*ignored/is)
  put(s.wt, "zzz.log")
  const second = await refused(s, /Refused:.*ignored/is, { discardIgnored: true })
  assert.deepEqual(listed(first), listed(second))
  await closes(s, { discardIgnored: true })
})

// 4: escalation delivery
const PACKET = { goal: "g", original: "o", changed: "c", open: "o", test: "t" }
async function queued(options) {
  const s = await withThread(undefined, options)
  await turn(s.w, s.call, "a")
  s.w.behavior = async () => {}
  s.thread = s.w.session("a")
  s.attempts = s.w.wakeAttempts
  s.down = true
  s.w.synthetic = async () => { if (s.down) throw new Error("db locked") }
  s.w.busy(s.thread)
  const out = await s.tools.escalate.execute(PACKET, { signal: new AbortController().signal, sessionID: s.thread.id })
  assert.match(out.content, /Status: queued/)
  return s
}
const delivered = (s) => until(() => s.w.record("a").escalation.delivered, 1000)

test("escalation delivery keeps retrying after the retry budget", async (t) => {
  t.mock.method(console, "error", () => {})
  const s = await queued({ retryMs: 1, wakeRetries: 2, escalationRetryMs: 10 })
  s.w.finish(s.thread, "bye")
  await until(() => s.w.wakeAttempts >= s.attempts + 6, 1000)
  s.down = false
  await delivered(s)
  assert.equal(s.w.wakes.filter((x) => x.description === "Thread a: escalation").length, 1)
})

test("the retry interval is capped", async (t) => {
  t.mock.method(console, "error", () => {})
  const s = await queued({ retryMs: 1, wakeRetries: 1, escalationRetryMs: 50 })
  s.w.finish(s.thread, "bye")
  await until(() => s.w.wakeAttempts >= s.attempts + 2, 1000)
  const before = s.w.wakeAttempts
  await sleep(180)
  const more = s.w.wakeAttempts - before
  assert.ok(more >= 1 && more <= 5, String(more))
})

for (const tool of ["thread_status", "thread_close"]) {
  test(`${tool} restarts the watcher of a pending escalation whose server PID was reused`, async () => {
    const s = await queued()
    s.down = false
    s.dispose()
    s.w.finish(s.thread, "bye")
    const record = s.w.record("a")
    s.w.storage.set(`thread/${s.w.projectID}/a`, { ...record, escalation: { ...record.escalation, server: process.ppid } })
    const other = await s.w.instance()
    await sleep(40)
    assert.ok(!s.w.record("a").escalation.delivered)
    await other.call(tool, { key: "a" })
    await delivered(s)
    assert.equal(s.w.record("a").escalation.server, process.pid)
    assert.equal(s.w.wakeAttempts, s.attempts + 1)
  })
}

// 5: the worktree reflog
const orphan = (wt, name) => {
  const branch = git(wt, "branch", "--show-current")
  git(wt, "switch", "-q", "--detach")
  commitFile(wt, name, name)
  const hash = git(wt, "rev-parse", "--short", "HEAD")
  git(wt, "switch", "-q", branch)
  return hash
}

test("commits only the reflog reaches are listed, and do not block", async () => {
  const s = await withThread()
  const hash = orphan(s.wt, "lost-work.txt")
  commitFile(s.wt, "kept.txt", "k")
  const kept = git(s.wt, "rev-parse", "--short", "HEAD")
  const out = await closes(s)
  assert.ok(out.includes(`${hash} lost-work.txt`), out)
  assert.match(out, /git branch <name> <hash>/)
  assert.ok(!out.includes(kept))
  assert.equal(git(s.w.canonical, "log", "-1", "--format=%s", hash), "lost-work.txt")
})

test("at most five are listed, with a count of the rest", async () => {
  const s = await withThread()
  for (let i = 0; i < 8; i++) orphan(s.wt, `n${i}`)
  const out = await closes(s)
  assert.equal(out.split("\n").filter((line) => /^[0-9a-f]{7,} n\d$/.test(line)).length, 5)
  assert.match(out, /\b3 more/)
})

test("no note when every commit has a ref", async () => {
  const s = await withThread()
  commitFile(s.wt, "n.txt", "n")
  assert.doesNotMatch(await closes(s), /git branch|reflog/)
})

test("a failure to read the reflog does not block closing", async () => {
  const s = await withThread()
  orphan(s.wt, "x")
  writeFileSync(path.join(s.w.canonical, ".git/refs/heads/broken"), `${"de".repeat(20)}\n`)
  assert.match(await closes(s), /could not check the reflog/i)
})

// 6: main-readonly sessions made before the worktree rule
async function oldMain() {
  const s = await setup()
  await turn(s.w, s.call, "main-readonly", "q")
  const session = s.w.session("main-readonly")
  session.permissions = session.permissions.filter((p) => p.action !== "external_directory")
  return { ...s, session }
}
const current = (s) => s.w.record("main-readonly").sessionID

test("an outdated main-readonly session is replaced on next use, once", async () => {
  const s = await oldMain()
  await turn(s.w, s.call, "main-readonly", "q")
  assert.notEqual(current(s), s.session.id)
  assert.equal(s.w.prompts[1].sessionID, current(s))
  await turn(s.w, s.call, "main-readonly", "q")
  assert.equal(s.w.creates.length, 2)
})

test("an outdated main-readonly session is kept while busy", async () => {
  const s = await oldMain()
  s.w.busy(s.w.child(s.session))
  assert.match(await send(s.call, "main-readonly", "q"), /busy/i)
  assert.equal(current(s), s.session.id)
  assert.equal(s.w.creates.length, 1)
})

test("an outdated main-readonly session is kept until its last turn is reported", async () => {
  const s = await oldMain()
  s.w.storage.set(`thread/${s.w.projectID}/main-readonly`, { ...s.w.record("main-readonly"), concluded: false })
  assert.match(await send(s.call, "main-readonly", "q"), /^Previous report:/m)
  assert.equal(current(s), s.session.id)
  await turn(s.w, s.call, "main-readonly", "q")
  assert.notEqual(current(s), s.session.id)
})

// 7: secrets in any case, and unfinished git operations
test("the secret match ignores case", async () => {
  const s = await withThread((c) => commitFile(c, ".gitignore", ".ENV\n.Env.Local\n"))
  put(s.wt, "dist/.ENV")
  put(s.wt, "build.x/dist/.Env.Local")
  const out = await refused(s, /Refused:.*ignored/is)
  assert.ok(out.includes("dist/.ENV") && out.includes(".Env.Local"))
})

const attempt = (wt, ...args) => assert.throws(() => git(wt, ...args))
// A conflicted pick or revert resolved back to HEAD leaves a clean tree mid-operation.
const conflicted = (command) => (wt) => {
  const branch = git(wt, "branch", "--show-current")
  commitFile(wt, "c.txt", "one")
  const first = git(wt, "rev-parse", "HEAD")
  commitFile(wt, "c.txt", "two")
  if (command === "cherry-pick") {
    git(wt, "switch", "-qc", "side", "main")
    commitFile(wt, "c.txt", "other")
    git(wt, "switch", "-q", branch)
    attempt(wt, "cherry-pick", "side")
  } else attempt(wt, "revert", "--no-edit", first)
  git(wt, "checkout", "-q", "HEAD", "--", "c.txt")
}

for (const [name, start] of [
  ["merge", (wt, canonical) => {
    commitFile(canonical, "z.txt", "z")
    commitFile(wt, "n.txt", "n")
    git(wt, "merge", "-q", "--no-commit", "-s", "ours", "main")
  }],
  ["rebase", (wt) => {
    commitFile(wt, "n.txt", "n")
    const editor = path.join(tmp(), "sequence-editor.cjs")
    writeFileSync(editor, 'const fs = require("node:fs")\nconst file = process.argv[2]\nfs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^pick /m, "edit "))\n')
    const command = `"${process.execPath.replaceAll("\\", "/")}" "${editor.replaceAll("\\", "/")}"`
    execFileSync("git", ["rebase", "-q", "-i", "main"], { cwd: wt, env: { ...process.env, GIT_SEQUENCE_EDITOR: command }, stdio: "ignore" })
  }],
  ["cherry-pick", conflicted("cherry-pick")],
  ["revert", conflicted("revert")],
  ["bisect", (wt) => git(wt, "bisect", "start")],
]) {
  test(`an unfinished ${name} is refused`, async () => {
    const s = await withThread()
    start(s.wt, s.w.canonical)
    assert.equal(git(s.wt, "status", "--porcelain"), "")
    await refused(s, new RegExp(`Refused:.*${name}.*in progress`, "is"))
    await refused(s, new RegExp(`Refused:.*${name}`, "is"), { discardIgnored: true })
    assert.match(await close(s.call, { keepWorktree: true }), /Status: closed/)
  })
}
