import test from "node:test"
import assert from "node:assert/strict"
import { setup, send, turn, until, sleep, REPORT } from "./helpers.js"

async function withThread(opts, key = "a") {
  const s = await setup(opts)
  await s.call("thread_create", { key, goal: "g" })
  return s
}

test("send includes original and contract, returns report, updates record, reuses session", async () => {
  const { w, call } = await withThread()
  const out = await turn(w, call, "a", "implement it")
  const p = w.prompts[0].text
  for (const part of ["implement it", "the user's words", "Status:", "Open questions:", "implementer", "push", "merge", "thread/a"]) assert.ok(p.includes(part), part)
  const r = w.record("a")
  assert.ok(out.includes("Result: ok") && out.includes(r.sessionID) && out.includes(r.worktree) && out.includes("thread/a"))
  assert.equal(r.status, "done")
  assert.deepEqual(r.summary, { decisions: ["chose A"], filesChanged: ["a.txt"], openQuestions: [] })
  assert.equal(r.lastSeenMessageID, w.session("a").messages.at(-1).id)
  await turn(w, call, "a", "again")
  assert.equal(w.prompts[1].sessionID, w.prompts[0].sessionID)
  assert.equal(w.creates.length, 1)
})

test("invalid send input and unknown or closed key", async () => {
  const { w, call } = await withThread()
  assert.match(await call("thread_send", { key: "a", prompt: "", original: "o" }), /prompt/i)
  assert.match(await call("thread_send", { key: "a", prompt: "p" }), /original/i)
  assert.match(await send(call, "nope"), /thread_create/)
  await call("thread_close", { key: "a" })
  assert.match(await send(call, "a"), /closed/i)
  assert.equal(w.prompts.length, 0)
})

test("waits through a background child, including the wake gap", async () => {
  const { w, call } = await withThread()
  let finalAt
  w.behavior = async (root) => {
    const child = w.child(root)
    const second = w.child(root)
    w.finish(second, "quick")
    w.busy(child)
    w.finish(root, "launched")
    await sleep(40)
    const grand = w.child(child)
    w.busy(grand)
    w.finish(child, "waiting on grandchild")
    await sleep(40)
    w.wake(child); w.finish(grand); w.finish(child, "child done")
    // wake gap: everything idle, parent not yet woken
    await sleep(3)
    w.wake(root)
    await sleep(20)
    finalAt = Date.now()
    w.finish(root, "Status: done\nResult: FINAL")
  }
  const out = await turn(w, call, "a")
  assert.ok(finalAt, "woke before the parent finished")
  assert.match(out, /FINAL/)
  assert.equal(w.wakes.length, 1)
})

test("one idle observation is not enough", async () => {
  const { w, call } = await withThread({ options: { pollIntervalMs: 30 } })
  w.behavior = async (root) => {
    w.finish(root, "launched")
    // the second look must still see the parent woken
    await sleep(10)
    w.wake(root)
    await sleep(80)
    w.finish(root, "Status: done\nResult: FINAL")
  }
  assert.match(await turn(w, call, "a"), /FINAL/)
})

test("pending permission in a child returns waiting", async () => {
  const { w, call } = await withThread()
  let childID
  w.behavior = async (root) => {
    const child = w.child(root)
    childID = child.id
    w.busy(child)
    w.permissions.set(child.id, [{ id: "per_1", sessionID: child.id, action: "shell", resources: ["rm -rf build"] }])
    w.finish(root, "launched")
  }
  const out = await turn(w, call, "a")
  assert.match(out, /Status: waiting/)
  assert.ok(out.includes(childID) && out.includes("shell") && out.includes("rm -rf build"))
  assert.equal(w.record("a").status, "waiting")
})

test("pending form on the root returns waiting", async () => {
  const { w, call } = await withThread()
  w.behavior = async (root) => { w.forms.set(root.id, [{ id: "frm_1", sessionID: root.id, title: "Pick a region", fields: [{ key: "region" }] }]) }
  const out = await turn(w, call, "a")
  assert.match(out, /Status: waiting/)
  assert.ok(out.includes("Pick a region") && out.includes(w.record("a").sessionID))
})

test("a long turn: send returns, nothing is resent, the report arrives later", async () => {
  const { w, call } = await withThread()
  w.behavior = async () => {}
  const out = await send(call, "a")
  assert.match(out, /^Status: started/m)
  assert.match(out, /do not .*resend/i)
  assert.equal(w.record("a").status, "running")
  await until(() => w.session("a").time.busy)
  assert.match(await call("thread_status", { key: "a" }), /running/i)
  assert.match(await send(call, "a"), /busy/i)
  assert.equal(w.wakes.length, 0)
  w.finish(w.session("a"), REPORT)
  await until(() => w.record("a").concluded)
  assert.match(w.wakes[0].text, /Result: ok/)
  assert.equal(w.record("a").status, "done")
  assert.match(await (await w.instance()).call("thread_status", { key: "a" }), /Result: ok/)
  assert.equal(w.wakes.length, 1)
  assert.equal(w.prompts.length, 1)
})

test("aborting the caller's turn does not stop the thread or lose the report", async () => {
  const { w, call } = await withThread()
  w.behavior = async () => {}
  const ac = new AbortController()
  await send(call, "a", "p", ac.signal)
  ac.abort()
  await until(() => w.session("a").time.busy)
  await sleep(20)
  assert.equal(w.record("a").status, "running")
  assert.ok(!w.session("a").time.idle, "thread must not be interrupted")
  w.finish(w.session("a"), REPORT)
  await until(() => w.wakes.length)
  assert.match(w.wakes[0].text, /Result: ok/)
})

test("already aborted signal sends nothing", async () => {
  const { w, call } = await withThread()
  assert.match(await send(call, "a", "p", AbortSignal.abort()), /abort/i)
  assert.equal(w.prompts.length, 0)
})

test("busy session or busy descendant is not sent to", async () => {
  const { w, call } = await withThread()
  w.busy(w.session("a"))
  assert.match(await send(call, "a"), /busy/i)
  w.idle(w.session("a"))
  w.busy(w.child(w.session("a")))
  assert.match(await send(call, "a"), /busy/i)
  assert.equal(w.prompts.length, 0)
})

test("concurrent sends to one key across plugin instances", async () => {
  const { w, call } = await withThread()
  const other = await w.instance()
  const out = await Promise.all([send(call, "a"), send(other.call, "a")])
  assert.equal(w.prompts.length, 1)
  assert.equal(out.filter((o) => /in flight/i.test(o)).length, 1)
  await until(() => w.record("a").concluded)
  await turn(w, call, "a")
  assert.equal(w.prompts.length, 2, "lock must be released")
})

test("parallel sends to different keys do not overwrite each other", async () => {
  const { w, call } = await withThread()
  await call("thread_create", { key: "b", goal: "g" })
  w.behavior = async (s) => { await sleep(10); w.finish(s, `Status: done\nResult: for ${s.title}\nDecisions: ${s.title}`) }
  const [a, b] = await Promise.all([turn(w, call, "a"), turn(w, call, "b")])
  assert.match(a, /for thread: a/)
  assert.match(b, /for thread: b/)
  assert.deepEqual(w.record("a").summary.decisions, ["thread: a"])
  assert.deepEqual(w.record("b").summary.decisions, ["thread: b"])
})

test("catch-up returns direct activity once, then sends", async () => {
  const { w, call } = await withThread()
  await turn(w, call, "a")
  const s = w.session("a")
  w.msg(s, { type: "user", text: "DIRECT question" })
  w.say(s, "DIRECT answer")
  w.idle(s)
  const out = await turn(w, call, "a", "next")
  assert.ok(out.includes("DIRECT question") && out.includes("DIRECT answer"))
  assert.match(out, /not sent/i)
  assert.equal(w.prompts.length, 1)
  await turn(w, call, "a", "next, revised")
  assert.equal(w.prompts.length, 2)
})

test("catch-up output is bounded", async () => {
  const { w, call } = await withThread()
  await turn(w, call, "a")
  const s = w.session("a")
  w.msg(s, { type: "user", text: "u".repeat(50000) })
  w.idle(s)
  assert.ok((await turn(w, call, "a")).length < 9000)
})

test("thread_status does not swallow direct activity", async () => {
  const { w, call } = await withThread()
  await turn(w, call, "a")
  const s = w.session("a")
  w.msg(s, { type: "user", text: "DIRECT question" })
  w.say(s, "DIRECT answer")
  w.idle(s)
  await call("thread_status", { key: "a" })
  assert.match(await turn(w, call, "a", "next"), /DIRECT question/)
})

test("missing report: unverified when succeeded, flagged", async () => {
  const { w, call } = await withThread()
  w.behavior = async (s) => w.finish(s, "just chatting")
  const out = await turn(w, call, "a")
  assert.match(out, /report.*missing/i)
  assert.ok(out.includes("just chatting"))
  assert.equal(w.record("a").status, "unverified")
})

for (const outcome of ["failed", "interrupted"]) {
  test(`${outcome} outcome is failed`, async () => {
    const { w, call } = await withThread()
    w.behavior = async (s) => w.finish(s, "Status: done\nResult: partial", outcome)
    assert.match(await turn(w, call, "a"), /Status: failed/)
    assert.equal(w.record("a").status, "failed")
  })
}

test("a previous report is never returned for a silent turn", async () => {
  const { w, call } = await withThread()
  await turn(w, call, "a")
  w.behavior = async (s) => w.idle(s, "failed")
  const out = await turn(w, call, "a")
  assert.ok(!out.includes("Result: ok"))
  assert.equal(w.record("a").status, "failed")
})

test("returned report is bounded to about 8k", async () => {
  const { w, call } = await withThread()
  w.behavior = async (s) => w.finish(s, `Status: done\nResult: ${"z".repeat(40000)}`)
  const out = await turn(w, call, "a")
  assert.ok(out.length < 9000 && out.length > 4000)
})

test("main-readonly is created on first use with answerer in canonical", async () => {
  const { w, call } = await setup()
  const out = await turn(w, call, "main-readonly", "what is this")
  const c = w.creates[0]
  assert.equal(c.agent, "answerer")
  assert.equal(c.location.directory, w.canonical)
  assert.ok(c.permissions.some((p) => p.action === "edit" && p.resource === "*" && p.effect === "deny"))
  for (const a of ["thread_*", "question", "shell"]) assert.ok(c.permissions.some((p) => p.action === a && p.effect === "deny"))
  assert.equal(w.record("main-readonly").worktree, null)
  assert.ok(out.includes(w.record("main-readonly").sessionID))
  assert.ok(!w.prompts[0].text.includes("implementer"))
  await turn(w, call, "main-readonly", "more")
  assert.equal(w.creates.length, 1)
})

test("status of unknown key and of a never-used thread", async () => {
  const { call } = await withThread()
  assert.match(await call("thread_status", { key: "nope" }), /no thread/i)
  assert.match(await call("thread_status", { key: "a" }), /idle/)
})

test("removed session is reported clearly", async () => {
  const { w, call } = await withThread()
  w.sessions.clear()
  assert.match(await send(call, "a"), /session.*not found/i)
  assert.match(await call("thread_close", { key: "a" }), /closed/i)
})
