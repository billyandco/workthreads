import test from "node:test"
import assert from "node:assert/strict"
import { setup, send, turn, until, gone, sleep, REPORT } from "./helpers.js"

const MARK = "[Thread report, not typed by the user]"
async function withThread(opts, key = "a") {
  const s = await setup(opts)
  await s.call("thread_create", { key, goal: "g" })
  s.w.behavior = async () => {}
  return s
}
const started = async (s, key = "a") => {
  const out = await send(s.call, key)
  assert.match(out, /^Status: started/m)
  await until(() => s.w.session(key).time.busy)
  return out
}
const finish = (w, key = "a", text = REPORT) => w.finish(w.session(key), text)
const ask = (id, what = "echo hi") => ({ id, action: "shell", resources: [what] })

test("send returns at once and the main chat is woken exactly once", async () => {
  const s = await withThread()
  const { w } = s
  const out = await started(s)
  const r = w.record("a")
  assert.ok(out.includes(r.sessionID) && out.includes("thread/a"))
  assert.match(out, /do not (poll|.*resend)/i)
  assert.equal(r.caller, "ses_orch")
  await sleep(30)
  assert.equal(w.wakes.length, 0)
  finish(w)
  await until(() => w.record("a").concluded)
  await sleep(30)
  assert.equal(w.wakes.length, 1)
  assert.equal(w.wakeAttempts, 1)
  const [wake] = w.wakes
  assert.equal(wake.sessionID, "ses_orch")
  assert.equal(wake.delivery, "queue")
  assert.match(wake.id, /^msg_/)
  assert.ok(wake.id.includes(r.promptID.slice(4)), "ID is derived from the prompt")
  assert.equal(wake.description, "Thread a: done")
  assert.ok(wake.text.startsWith(MARK) && wake.text.includes("Result: ok"))
  assert.equal(w.record("a").status, "done")
  assert.deepEqual(w.record("a").summary.decisions, ["chose A"])
})

test("threads finishing together are each reported", async () => {
  const s = await withThread()
  await s.call("thread_create", { key: "b", goal: "g" })
  await started(s, "a")
  await started(s, "b")
  finish(s.w, "a")
  finish(s.w, "b")
  await until(() => s.w.wakes.length === 2)
  assert.deepEqual(s.w.wakes.map((x) => x.description).sort(), ["Thread a: done", "Thread b: done"])
})

test("no second prompt between delivery and the session turning busy", async () => {
  const s = await withThread()
  s.w.deliveryMs = 60
  await send(s.call, "a")
  assert.match(await send(s.call, "a"), /not sent/i)
  assert.match(await s.call("thread_close", { key: "a" }), /refused/i)
  assert.equal(s.w.prompts.length, 1)
})

test("each distinct set of requests wakes once and the final report follows", async () => {
  const s = await withThread()
  const { w } = s
  await started(s)
  const root = w.session("a")
  w.permissions.set(root.id, [ask("per_1")])
  await until(() => w.wakes.length === 1)
  await sleep(40)
  assert.equal(w.wakes.length, 1)
  assert.equal(w.wakes[0].description, "Thread a: waiting")
  assert.ok(w.wakes[0].text.startsWith(MARK) && w.wakes[0].text.includes(root.id) && w.wakes[0].text.includes("echo hi"))
  assert.equal(w.record("a").status, "waiting")
  w.permissions.set(root.id, [ask("per_2", "echo two")])
  await until(() => w.wakes.length === 2)
  assert.notEqual(w.wakes[0].id, w.wakes[1].id)
  w.permissions.clear()
  await until(() => w.record("a").status === "running")
  finish(w)
  await until(() => w.wakes.length === 3)
  assert.equal(w.wakes[2].description, "Thread a: done")
})

test("a deleted caller is not retried and the report stays readable", async (t) => {
  t.mock.method(console, "error", () => {})
  const s = await withThread()
  s.w.synthetic = async () => { throw gone() }
  await started(s)
  finish(s.w)
  await until(() => s.w.wakeAttempts === 1)
  await sleep(40)
  const other = await s.w.instance()
  await sleep(40)
  assert.equal(s.w.wakeAttempts, 1)
  assert.ok(console.error.mock.callCount() >= 1)
  assert.match(await other.call("thread_status", { key: "a" }), /Result: ok/)
})

test("a transient failure is retried with a bound", async (t) => {
  t.mock.method(console, "error", () => {})
  const s = await withThread()
  let failures = 2
  s.w.synthetic = async () => { if (failures-- > 0) throw new Error("db locked") }
  await started(s)
  finish(s.w)
  await until(() => s.w.wakes.length === 1)
  assert.equal(s.w.wakeAttempts, 3)

  const n = await withThread({ options: { wakeRetries: 3 } })
  n.w.synthetic = async () => { throw new Error("db locked") }
  await started(n)
  finish(n.w)
  await until(() => n.w.wakeAttempts >= 4, 3000)
  await sleep(50)
  assert.equal(n.w.wakeAttempts, 4)
  assert.match(await send(n.call, "a"), /^Previous report:/m)
})

test("a crash between the wake and the marker does not duplicate the report", async () => {
  const s = await withThread()
  await started(s)
  finish(s.w)
  await until(() => s.w.record("a").concluded)
  s.dispose()
  s.w.storage.set(`thread/${s.w.projectID}/a`, { ...s.w.record("a"), concluded: false })
  await s.w.instance()
  await until(() => s.w.record("a").concluded)
  assert.equal(s.w.wakeAttempts, 2)
  assert.equal(s.w.wakes.length, 1)
})

for (const finished of [true, false]) {
  test(`a restart reports once a thread that ${finished ? "finished unreported" : "is still running"}`, async () => {
    const s = await withThread()
    await started(s)
    s.dispose()
    if (finished) finish(s.w)
    await sleep(20)
    assert.equal(s.w.wakes.length, 0, "a disposed instance must not watch")
    await s.w.instance()
    if (!finished) finish(s.w)
    await until(() => s.w.record("a").concluded)
    await sleep(20)
    assert.equal(s.w.wakeAttempts, 1)
  })
}

for (const order of ["new setup before old cleanup", "old cleanup before new setup"]) {
  test(`reload leaves one watcher: ${order}`, async () => {
    const s = await withThread()
    await started(s)
    if (order.startsWith("new")) {
      await s.w.instance()
      s.dispose()
    } else {
      s.dispose()
      await s.w.instance()
    }
    await s.w.instance()
    finish(s.w)
    await until(() => s.w.wakes.length === 1)
    await sleep(30)
    assert.equal(s.w.wakeAttempts, 1)
  })
}

test("thread_status shows live progress without tool inputs or outputs", async () => {
  const s = await withThread()
  const { w, tools, call } = s
  assert.equal(tools.thread_status.input.properties.wait, undefined)
  await started(s)
  const root = w.session("a")
  const child = Object.assign(w.child(root), { agent: "implementer", title: "build it" })
  const bad = Object.assign(w.child(root), { agent: "checker", title: "verify it" })
  w.busy(child)
  w.busy(bad)
  w.idle(bad, "failed")
  const tool = (name) => ({ type: "tool", name, state: { status: "running", input: { command: "SECRET-IN" }, content: "SECRET-OUT" } })
  w.msg(child, { type: "assistant", content: [tool("read")] })
  w.msg(child, { type: "assistant", content: [{ type: "text", text: "SECRET-TEXT" }, tool("shell")] })
  const at = Date.now()
  const out = await call("thread_status", { key: "a" })
  assert.ok(Date.now() - at < 500)
  assert.match(out, /^Status: running/m)
  assert.match(out, /^Elapsed: /m)
  assert.match(out, /implementer "build it": running .*latest tool: shell/)
  assert.match(out, /checker "verify it": failed/)
  assert.ok(!out.includes("SECRET"))
  for (let i = 0; i < 300; i++) w.busy(Object.assign(w.child(root), { agent: "x", title: "t".repeat(500) }))
  assert.ok((await call("thread_status", { key: "a" })).length < 9000)
})

test("a report read through thread_status is not also sent as a wake", async () => {
  const s = await withThread({ options: { pollIntervalMs: 200 } })
  await started(s)
  await sleep(20)
  finish(s.w)
  s.w.ctxOptions = { pollIntervalMs: 2 }
  const reader = await s.w.instance()
  assert.match(await reader.call("thread_status", { key: "a" }), /Result: ok/)
  await sleep(500)
  assert.equal(s.w.wakes.length, 0)
})

test("direct turns in the thread after its report do not wake", async () => {
  const s = await setup()
  await s.call("thread_create", { key: "a", goal: "g" })
  await turn(s.w, s.call, "a")
  const thread = s.w.session("a")
  s.w.busy(thread)
  s.w.msg(thread, { type: "user", text: "direct" })
  s.w.finish(thread, REPORT)
  await s.w.instance()
  await sleep(40)
  assert.equal(s.w.wakes.length, 1)
})

test("thread_close ends the watcher", async () => {
  // Long enough that the watcher is still asleep when close finishes, however slow git is.
  const s = await withThread({ options: { pollIntervalMs: 60_000 } })
  await started(s)
  await sleep(20)
  finish(s.w)
  s.w.ctxOptions = { pollIntervalMs: 2 }
  const closer = await s.w.instance()
  const watched = () => [...globalThis[Symbol.for("opencode-threads.watchers")].keys()].some((id) => id.startsWith(`${s.w.projectID}/`))
  assert.ok(watched())
  assert.match(await closer.call("thread_close", { key: "a" }), /Status: closed/)
  assert.ok(!watched())
  await sleep(50)
  assert.equal(s.w.wakes.length, 0)
})

test("thread_status promises a report only when one is coming", async () => {
  const s = await setup()
  await s.call("thread_create", { key: "a", goal: "g" })
  await turn(s.w, s.call, "a")
  s.w.busy(s.w.session("a"))
  const out = await s.call("thread_status", { key: "a" })
  assert.match(out, /no report will be sent/i)
  assert.doesNotMatch(out, /arrives by itself/i)
})

for (const [name, pid, watched] of [["another live server", process.ppid, false], ["a server that has exited", 2 ** 22 + 12345, true]]) {
  test(`a turn sent from ${name} is ${watched ? "" : "not "}picked up`, async () => {
    const s = await withThread()
    await started(s)
    assert.equal(s.w.record("a").server, process.pid)
    s.dispose()
    s.w.storage.set(`thread/${s.w.projectID}/a`, { ...s.w.record("a"), server: pid })
    finish(s.w)
    await s.w.instance()
    if (watched) await until(() => s.w.wakes.length)
    else await sleep(60)
    assert.equal(s.w.wakes.length, watched ? 1 : 0)
  })
}
