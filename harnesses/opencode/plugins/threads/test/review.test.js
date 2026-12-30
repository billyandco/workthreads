// Review findings. Frozen files are untouched; anything extra the fake needs is layered here.
import test from "node:test"
import assert from "node:assert/strict"
import { writeFileSync, existsSync, rmSync } from "node:fs"
import path from "node:path"
import { homedir } from "node:os"
import plugin from "../index.js"
import { world, send, turn, until, gone, sleep, git, commitFile, REPORT } from "./helpers.js"

// `live` holds the sessions this server is executing. As probed on 2.6.7, session.wait
// returns at once for any other session and blocks for a live one.
async function setup(opts = {}, { thread = true } = {}) {
  const w = world({ ...opts, options: { livenessMs: 20, ...opts.options } })
  w.live = new Set()
  w.instanceWithWait = async (over = (ctx) => ctx) => {
    const ctx = over(w.ctx())
    ctx.session.wait = async ({ sessionID }, request) => {
      while (w.live.has(sessionID)) {
        if (request?.signal?.aborted) throw new Error("aborted")
        await sleep(2)
      }
    }
    const tools = {}
    ctx.tool.transform = async (fn) => fn({ add: (t) => { tools[t.name] = t } })
    await plugin.setup(ctx)
    return async (name, input = {}, signal = new AbortController().signal) => (await tools[name].execute(input, { signal, sessionID: "ses_orch" })).content
  }
  const call = await w.instanceWithWait()
  if (thread) await call("thread_create", { key: "a", goal: "g" })
  return { w, call }
}
const direct = (w, s, text, reply = "reply") => {
  w.busy(s)
  w.msg(s, { type: "user", text })
  w.say(s, reply)
  w.idle(s)
}
// A turn whose report never reached the main chat (its wake failed), so the next
// thread_send or thread_status has to surface it.
const unreported = async () => {
  const t = await setup()
  t.w.synthetic = async () => { throw gone() }
  t.w.behavior = async (s) => { t.w.live.add(s.id) }
  assert.match(await send(t.call, "a"), /^Status: started/m)
  await until(() => t.w.session("a").time.busy)
  t.s = t.w.session("a")
  t.finish = (text, outcome) => { t.w.finish(t.s, text, outcome); t.w.live.delete(t.s.id) }
  return t
}

// 1
test("a failed turn stays failed after a later direct turn succeeds", async () => {
  const { w, call, s, finish } = await unreported()
  finish("halfway", "failed")
  direct(w, s, "thanks", "You're welcome")
  const out = await call("thread_status", { key: "a" })
  assert.match(out, /^Status: failed/m)
  assert.ok(out.includes("halfway") && !out.includes("You're welcome"))
  assert.equal(w.record("a").status, "failed")
})

test("a turn with no end of its own before direct input is not reported as done", async () => {
  const { w, call, s } = await unreported()
  w.say(s, "partial")
  direct(w, s, "thanks", "You're welcome")
  w.live.delete(s.id)
  const out = await call("thread_status", { key: "a" })
  assert.match(out, /^Status: unverified/m)
  assert.ok(!out.includes("You're welcome"))
})

test("thread_status never moves the seen marker backwards", async () => {
  const { w, call } = await setup()
  await turn(w, call, "a")
  direct(w, w.session("a"), "DIRECT")
  assert.match(await send(call, "a"), /DIRECT/)
  await call("thread_status", { key: "a" })
  await turn(w, call, "a", "revised")
  assert.equal(w.prompts.length, 2)
})

// 2
test("next send after an unreported turn concludes it instead of sending", async () => {
  const { w, call, finish } = await unreported()
  finish(REPORT)
  const out = await send(call, "a", "new work")
  assert.match(out, /^Previous report:.*not sent/im)
  assert.match(out, /^Status: done/m)
  assert.ok(out.includes("Result: ok"))
  assert.ok(!/direct user activity/i.test(out))
  assert.equal(w.prompts.length, 1)
  assert.equal(w.record("a").status, "done")
  assert.deepEqual(w.record("a").summary.decisions, ["chose A"])
  w.synthetic = undefined
  w.behavior = async (s) => w.finish(s, REPORT)
  await turn(w, call, "a", "new work")
  assert.equal(w.prompts.length, 2)
})

test("previous report and direct activity are labelled separately", async () => {
  const { w, call, s, finish } = await unreported()
  finish(REPORT)
  direct(w, s, "DIRECT question", "DIRECT answer")
  const out = await send(call, "a")
  const [report, activity] = out.split(/^Direct user activity.*$/im)
  assert.ok(report.includes("Result: ok") && !report.includes("DIRECT"))
  assert.ok(activity.includes("DIRECT question") && activity.includes("DIRECT answer"))
  w.synthetic = undefined
  w.behavior = async (x) => w.finish(x, REPORT)
  await turn(w, call, "a", "revised")
  assert.equal(w.prompts.length, 2)
})

test("a late background wake is not user activity", async () => {
  const { w, call } = await setup()
  await turn(w, call, "a")
  const s = w.session("a")
  w.wake(s)
  w.finish(s, "noted the late result")
  await turn(w, call, "a", "more")
  assert.equal(w.prompts.length, 2)
})

test("a reported waiting status does not block the answer", async () => {
  const { w, call } = await setup()
  w.behavior = async (s) => w.finish(s, "Status: waiting\nOpen questions: which?")
  await turn(w, call, "a")
  await turn(w, call, "a", "this one")
  assert.equal(w.prompts.length, 2)
})

// 3
test("removeWorktree refuses to delete ignored files", async () => {
  const { w, call } = await setup({}, { thread: false })
  commitFile(w.canonical, ".gitignore", "*.local\nbuild/\n")
  await call("thread_create", { key: "a", goal: "g" })
  const wt = w.record("a").worktree
  writeFileSync(path.join(wt, "secrets.local"), "s")
  const out = await call("thread_close", { key: "a", removeWorktree: true })
  assert.match(out, /refused.*ignored/is)
  assert.ok(out.includes("secrets.local"))
  assert.match(out, /by hand/i)
  assert.ok(existsSync(path.join(wt, "secrets.local")))
  assert.notEqual(w.record("a").status, "closed")
  for (let i = 0; i < 500; i++) writeFileSync(path.join(wt, `file-${i}.local`), "s")
  assert.ok((await call("thread_close", { key: "a", removeWorktree: true })).length < 3000)
  for (let i = 0; i < 500; i++) rmSync(path.join(wt, `file-${i}.local`))
  rmSync(path.join(wt, "secrets.local"))
  await call("thread_close", { key: "a", removeWorktree: true })
  assert.ok(!existsSync(wt))
})

// 4
test("main-readonly has exactly these rules", async () => {
  const { w, call } = await setup({}, { thread: false })
  await send(call, "main-readonly", "q")
  const root = process.env.XDG_DATA_HOME || path.join(homedir(), ".local/share")
  assert.deepEqual(w.creates[0].permissions.map((p) => `${p.effect} ${p.action} ${p.resource}`), [
    "deny * *",
    "allow read *",
    "allow grep *",
    "allow glob *",
    `allow external_directory ${path.join(root, "opencode/worktree")}/*`,
    "deny read *.env",
    "deny read *.env.*",
    "allow read *.env.example",
    "deny thread_* *",
    "deny question *",
    "deny shell *",
    "deny subagent *",
    `deny edit ${w.canonical}/*`,
    "deny edit *",
  ])
})

// 5
test("main-readonly is not reused from another location sharing the project ID", async () => {
  const { w, call } = await setup({}, { thread: false })
  await turn(w, call, "main-readonly", "q")
  const first = w.record("main-readonly").sessionID
  const clone = path.join(w.wtRoot, "clone")
  git(w.canonical, "clone", "-q", w.canonical, clone)
  const other = await w.instanceWithWait((ctx) => {
    ctx.location = { directory: clone, project: { id: w.projectID, directory: clone, canonical: clone } }
    return ctx
  })
  await turn(w, other, "main-readonly", "q")
  assert.notEqual(w.record("main-readonly").sessionID, first)
  assert.equal(w.creates[1].location.directory, clone)
  assert.equal(w.prompts[1].sessionID, w.record("main-readonly").sessionID)
})

test("a worktree thread whose session moved is not sent to", async () => {
  const { w, call } = await setup()
  w.session("a").location = { directory: "/somewhere/else" }
  assert.match(await send(call, "a"), /refused.*somewhere\/else/is)
  assert.equal(w.prompts.length, 0)
})

// 6
test("no Status line with a succeeded turn is unverified", async () => {
  const { w, call } = await setup()
  w.behavior = async (s) => w.finish(s, "just chatting")
  assert.match(await turn(w, call, "a"), /^Status: unverified/m)
  assert.equal(w.record("a").status, "unverified")
})

// 7
test("a direct shell command counts as activity", async () => {
  const { w, call } = await setup()
  await turn(w, call, "a")
  w.msg(w.session("a"), { type: "shell", command: "git reset --hard", status: "exited", output: { output: "HEAD is now at abc" } })
  const out = await send(call, "a")
  assert.match(out, /not sent/i)
  assert.ok(out.includes("git reset --hard") && out.includes("HEAD is now at abc"))
  await turn(w, call, "a", "revised")
  assert.equal(w.prompts.length, 2)
})

for (const typed of [true, false]) {
  test(`compaction of the seen marker is disclosed (${typed ? "with" : "without"} later activity)`, async () => {
    const { w, call } = await setup()
    await turn(w, call, "a")
    const s = w.session("a")
    s.messages.length = 0
    w.msg(s, { type: "compaction", status: "completed", summary: "..." })
    if (typed) direct(w, s, "DIRECT")
    const out = await send(call, "a")
    assert.match(out, /older direct activity may be missing/i)
    assert.equal(w.prompts.length, typed ? 1 : 2)
  })
}

// b: the server died mid-turn, leaving time.busy set with no later idle
const died = async () => {
  const t = await unreported()
  t.w.live.clear()
  return t
}

test("thread_status reports a dead turn as interrupted and the thread stays usable", async () => {
  const { w, call } = await died()
  const out = await call("thread_status", { key: "a" })
  assert.match(out, /^Status: failed/m)
  assert.match(out, /interrupted/i)
  assert.equal(w.record("a").status, "failed")
  w.synthetic = undefined
  w.behavior = async (s) => w.finish(s, REPORT)
  assert.match(await turn(w, call, "a", "retry"), /^Status: done/m)
})

test("a dead turn can be closed", async () => {
  const { w, call } = await died()
  assert.match(await call("thread_close", { key: "a" }), /Status: closed/)
})

test("send after a dead turn reports it first", async () => {
  const { w, call } = await died()
  assert.match(await send(call, "a"), /^Previous report:.*not sent/im)
  assert.equal(w.prompts.length, 1)
})

test("a dead child leaves its parent's turn interrupted", async () => {
  const { w, call, s, finish } = await unreported()
  w.busy(w.child(s))
  finish("launched")
  assert.match(await call("thread_status", { key: "a" }), /interrupted/i)
})

test("a prompt that never started before a restart is interrupted", async () => {
  const { w, call } = await setup()
  w.storage.set(`thread/${w.projectID}/a`, { ...w.record("a"), status: "running", promptID: "msg_lost", sentAt: 1 })
  assert.match(await call("thread_status", { key: "a" }), /interrupted/i)
})

test("a running session is not treated as dead", async () => {
  const { w, call } = await unreported()
  assert.match(await call("thread_status", { key: "a" }), /^Status: running/m)
  assert.match(await send(call, "a"), /busy/i)
  assert.match(await call("thread_close", { key: "a" }), /refused.*running/is)
})

test("a turn that began during this server's lifetime is never declared dead", async () => {
  const { w, call } = await setup()
  w.session("a").time.busy = Date.now()
  assert.match(await send(call, "a"), /busy/i)
})
