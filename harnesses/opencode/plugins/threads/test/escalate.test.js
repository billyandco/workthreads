import test from "node:test"
import assert from "node:assert/strict"
import { writeFileSync, rmSync } from "node:fs"
import path from "node:path"
import plugin from "../index.js"
import { setup, send, turn, until, gone, sleep, git, commitFile, REPORT } from "./helpers.js"

const MARK = "[Thread escalation, not typed by the user]"
const PACKET = { goal: "GOAL next", original: "ORIGINAL words", changed: "CHANGED a.txt", open: "OPEN item", test: "TEST with node" }
const FIELDS = Object.keys(PACKET)

// A thread the main chat has already sent one (reported) turn to.
async function withThread(opts) {
  const s = await setup(opts)
  await s.call("thread_create", { key: "a", goal: "g" })
  await turn(s.w, s.call, "a")
  s.w.behavior = async () => {}
  s.thread = s.w.session("a")
  s.before = s.w.wakes.length
  s.attempts = s.w.wakeAttempts
  return s
}
async function escalate(tools, sessionID, input = PACKET) {
  assert.ok(tools.escalate, "tool escalate is not registered")
  return (await tools.escalate.execute(input, { signal: new AbortController().signal, sessionID, agent: "lead" })).content
}
// The user talks in the thread and its lead escalates; the turn is still running.
async function queued(s, input) {
  s.w.busy(s.thread)
  s.w.msg(s.thread, { type: "user", text: "hand this back" })
  const out = await escalate(s.tools, s.thread.id, input)
  assert.match(out, /^Status: queued/m)
  return out
}
const end = (s) => s.w.finish(s.thread, "handing back")
const escalations = (w) => w.wakes.filter((x) => x.text.startsWith(MARK))
const delivered = (w) => until(() => w.record("a").escalation?.delivered)

test("escalate queues, then wakes the main chat exactly once after the turn ends", async () => {
  const s = await withThread()
  const { w } = s
  const out = await queued(s, { ...PACKET, suggestion: "SUGGEST new thread" })
  assert.match(out, /end your turn/i)
  await sleep(40)
  assert.equal(escalations(w).length, 0)
  end(s)
  await delivered(w)
  await sleep(30)
  assert.equal(escalations(w).length, 1)
  assert.equal(w.wakeAttempts, s.attempts + 1)
  const [wake] = escalations(w)
  assert.equal(wake.sessionID, "ses_orch")
  assert.equal(wake.delivery, "queue")
  assert.match(wake.id, /^msg_/)
  assert.equal(wake.description, "Thread a: escalation")
  const head = git(w.record("a").worktree, "rev-parse", "HEAD")
  for (const part of ["Thread: a", `Session: ${s.thread.id}`, `Branch: ${w.record("a").branch}`, head, "SUGGEST new thread", ...Object.values(PACKET)]) {
    assert.ok(wake.text.includes(part), part)
  }
})

test("missing, blank or non-string fields are refused without a pending escalation", async () => {
  const s = await withThread()
  s.w.busy(s.thread)
  for (const field of FIELDS) {
    for (const value of [undefined, "", "  \n", 5, null]) {
      const out = await escalate(s.tools, s.thread.id, { ...PACKET, [field]: value })
      assert.match(out, new RegExp(`^Refused:.*${field}`, "i"), `${field}=${value}`)
    }
  }
  assert.match(await escalate(s.tools, s.thread.id, { ...PACKET, suggestion: 5 }), /^Refused:/)
  assert.ok(!s.w.record("a").escalation)
})

test("only a thread's own session can escalate, not its subagents or the main chat", async () => {
  const s = await withThread()
  const child = s.w.child(s.thread)
  child.metadata = s.thread.metadata
  for (const id of [child.id, "ses_orch", undefined]) assert.match(await escalate(s.tools, id), /^Refused:/)
  assert.ok(!s.w.record("a").escalation)
})

test("main-readonly and a closed thread are refused", async () => {
  const s = await withThread()
  s.w.behavior = async (x) => s.w.finish(x, REPORT)
  await turn(s.w, s.call, "main-readonly", "q")
  assert.match(await escalate(s.tools, s.w.session("main-readonly").id), /^Refused:.*read-only/i)
  await s.call("thread_close", { key: "a" })
  assert.match(await escalate(s.tools, s.thread.id), /Refused:.*closed/i)
})

test("a thread no main chat has sent to is refused", async () => {
  const s = await setup()
  await s.call("thread_create", { key: "a", goal: "g" })
  assert.match(await escalate(s.tools, s.w.session("a").id), /Refused:.*no main chat is linked.*yet/is)
})

for (const [name, dirty, re] of [
  ["untracked file", (wt) => writeFileSync(path.join(wt, "u.txt"), "u"), /Refused:.*implementer/is],
  ["modified file", (wt) => writeFileSync(path.join(wt, "a.txt"), "changed"), /Refused:.*implementer/is],
  ["missing worktree", (wt) => rmSync(wt, { recursive: true, force: true }), /Refused:.*worktree.*missing/is],
]) {
  test(`escalate refuses: ${name}`, async () => {
    const s = await withThread()
    dirty(s.w.record("a").worktree)
    assert.match(await escalate(s.tools, s.thread.id), re)
    assert.ok(!s.w.record("a").escalation)
  })
}

test("waits for a busy descendant and an open permission request", async () => {
  const s = await withThread()
  const { w } = s
  await queued(s)
  const child = w.child(s.thread)
  w.busy(child)
  end(s)
  await sleep(40)
  assert.equal(escalations(w).length, 0)
  w.permissions.set(s.thread.id, [{ id: "per_1", action: "shell", resources: ["x"] }])
  w.finish(child)
  await sleep(40)
  assert.equal(escalations(w).length, 0)
  w.permissions.clear()
  await delivered(w)
  assert.equal(escalations(w).length, 1)
})

// The lead escalates during a turn the main chat sent.
async function duringTurn(s) {
  await send(s.call, "a")
  await until(() => s.w.session("a").time.busy > s.w.session("a").time.idle)
  assert.match(await escalate(s.tools, s.thread.id), /^Status: queued/m)
}

test("the report of an orchestrated turn is delivered before the escalation", async () => {
  const s = await withThread()
  const { w } = s
  let failures = 3
  w.synthetic = async (input) => {
    if (input.id.endsWith("_report") && failures-- > 0) throw new Error("db locked")
  }
  await duringTurn(s)
  w.finish(s.thread, REPORT)
  await delivered(w)
  await sleep(20)
  assert.deepEqual(w.wakes.slice(s.before).map((x) => x.description), ["Thread a: done", "Thread a: escalation"])
})

test("a report that can never be delivered does not hold the escalation back", async (t) => {
  t.mock.method(console, "error", () => {})
  const s = await withThread()
  s.w.synthetic = async (input) => {
    if (input.id.endsWith("_report")) throw gone()
  }
  await duringTurn(s)
  s.w.finish(s.thread, REPORT)
  await delivered(s.w)
  assert.equal(escalations(s.w).length, 1)
})

test("a second escalate replaces the pending one", async () => {
  const s = await withThread()
  await queued(s, { ...PACKET, goal: "FIRST" })
  assert.match(await escalate(s.tools, s.thread.id, { ...PACKET, goal: "SECOND" }), /^Status: queued/m)
  end(s)
  await delivered(s.w)
  await sleep(30)
  assert.equal(escalations(s.w).length, 1)
  assert.ok(escalations(s.w)[0].text.includes("SECOND") && !escalations(s.w)[0].text.includes("FIRST"))
})

test("a later escalate after delivery is delivered too", async () => {
  const s = await withThread()
  await queued(s)
  end(s)
  await delivered(s.w)
  await queued(s)
  end(s)
  await until(() => escalations(s.w).length === 2)
  assert.notEqual(escalations(s.w)[0].id, escalations(s.w)[1].id)
})

test("several plugin instances deliver once", async () => {
  const s = await withThread()
  await s.w.instance()
  await queued(s)
  await s.w.instance()
  end(s)
  await delivered(s.w)
  await sleep(40)
  assert.equal(s.w.wakeAttempts, s.attempts + 1)
})

test("the instance loaded for the worktree location can escalate", async () => {
  const s = await withThread()
  const ctx = s.w.ctx()
  const directory = s.w.record("a").worktree
  ctx.location = { ...ctx.location, directory }
  const tools = {}
  ctx.tool.transform = async (fn) => fn({ add: (t) => { tools[t.name] = t } })
  await plugin.setup(ctx)
  s.tools = tools
  await queued(s)
  end(s)
  await delivered(s.w)
  assert.equal(escalations(s.w).length, 1)
})

for (const order of ["new setup before old cleanup", "old cleanup before new setup"]) {
  test(`reload hands a pending escalation over: ${order}`, async () => {
    const s = await withThread()
    await queued(s)
    if (order.startsWith("new")) {
      await s.w.instance()
      s.dispose()
    } else {
      s.dispose()
      await s.w.instance()
    }
    end(s)
    await delivered(s.w)
    await sleep(30)
    assert.equal(s.w.wakeAttempts, s.attempts + 1)
  })
}

test("a restart delivers a pending escalation once", async () => {
  const s = await withThread()
  await queued(s)
  s.dispose()
  end(s)
  await sleep(30)
  assert.equal(escalations(s.w).length, 0, "a disposed instance must not deliver")
  await s.w.instance()
  await delivered(s.w)
  await sleep(20)
  assert.equal(s.w.wakeAttempts, s.attempts + 1)
})

for (const [name, pid, watched] of [["another live server", process.ppid, false], ["a server that has exited", 2 ** 22 + 12345, true]]) {
  test(`an escalation queued on ${name} is ${watched ? "" : "not "}picked up`, async () => {
    const s = await withThread()
    await queued(s)
    assert.equal(s.w.record("a").escalation.server, process.pid)
    s.dispose()
    const record = s.w.record("a")
    s.w.storage.set(`thread/${s.w.projectID}/a`, { ...record, escalation: { ...record.escalation, server: pid } })
    end(s)
    await s.w.instance()
    await sleep(60)
    assert.equal(escalations(s.w).length, watched ? 1 : 0)
  })
}

test("a crash between the wake and the marker does not duplicate the escalation", async () => {
  const s = await withThread()
  await queued(s)
  end(s)
  await delivered(s.w)
  s.dispose()
  const record = s.w.record("a")
  s.w.storage.set(`thread/${s.w.projectID}/a`, { ...record, escalation: { ...record.escalation, delivered: false } })
  await s.w.instance()
  await delivered(s.w)
  assert.equal(s.w.wakeAttempts, s.attempts + 2)
  assert.equal(escalations(s.w).length, 1)
})

test("a transient wake failure is retried", async () => {
  const s = await withThread()
  let failures = 2
  s.w.synthetic = async () => { if (failures-- > 0) throw new Error("db locked") }
  await queued(s)
  end(s)
  await delivered(s.w)
  assert.equal(s.w.wakeAttempts, s.attempts + 3)
})

test("pending, then permanently failed: shown, not retried, and no longer blocks close", async (t) => {
  t.mock.method(console, "error", () => {})
  const s = await withThread()
  const { w, call } = s
  s.w.synthetic = async () => { throw gone() }
  await queued(s)
  assert.match(await call("thread_list"), /Escalation: pending/i)
  assert.match(await call("thread_status", { key: "a" }), /Escalation: pending/i)
  end(s)
  await until(() => w.record("a").escalation.error)
  await s.w.instance()
  await sleep(40)
  assert.equal(w.wakeAttempts, s.attempts + 1)
  assert.match(await call("thread_list"), /Escalation: failed to deliver.*not found/i)
  assert.match(await call("thread_status", { key: "a" }), /Escalation: failed to deliver/i)
  assert.match(await call("thread_close", { key: "a" }), /Status: closed/)
})

test("thread_close refuses while an escalation is undelivered", async () => {
  const s = await withThread()
  await queued(s)
  s.dispose()
  end(s)
  const record = s.w.record("a")
  s.w.storage.set(`thread/${s.w.projectID}/a`, { ...record, escalation: { ...record.escalation, server: process.ppid } })
  const other = await s.w.instance()
  assert.match(await other.call("thread_close", { key: "a" }), /Refused:.*escalation/is)
  assert.notEqual(s.w.record("a").status, "closed")
  assert.equal(s.w.removedWorktrees.length, 0)
  assert.equal(s.w.archived.length, 0)
})

test("a removed thread session records the failure instead of looping", async () => {
  const s = await withThread()
  await queued(s)
  s.w.sessions.delete(s.thread.id)
  await until(() => s.w.record("a").escalation.error)
  assert.equal(escalations(s.w).length, 0)
})

test("the escalation text is bounded", async () => {
  const s = await withThread()
  await queued(s, Object.fromEntries([...FIELDS, "suggestion"].map((f) => [f, `${f}-${"z".repeat(40000)}`])))
  end(s)
  await delivered(s.w)
  const [wake] = escalations(s.w)
  assert.ok(wake.text.length < 9000)
  for (const f of FIELDS) assert.ok(wake.text.includes(`${f}-z`), f)
})

test("the HEAD commit of committed work is reported", async () => {
  const s = await withThread()
  commitFile(s.w.record("a").worktree, "n.txt", "n")
  await queued(s)
  end(s)
  await delivered(s.w)
  assert.ok(escalations(s.w)[0].text.includes(git(s.w.record("a").worktree, "rev-parse", "HEAD")))
})
