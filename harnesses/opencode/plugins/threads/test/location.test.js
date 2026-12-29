// Real 2.6.7 behaviour the shared fake gets wrong: ctx.permission.list and ctx.session.form.list
// only see requests raised in the plugin instance's own location.
import test from "node:test"
import assert from "node:assert/strict"
import plugin from "../index.js"
import { world, turn } from "./helpers.js"

function scoped(w, directory) {
  const ctx = w.ctx()
  ctx.location = { ...ctx.location, directory }
  const mine = (map, sessionID) => (w.sessions.get(sessionID).location.directory === directory ? (map.get(sessionID) ?? []) : [])
  ctx.permission.list = async ({ sessionID }) => mine(w.permissions, sessionID)
  ctx.session.form.list = async ({ sessionID }) => mine(w.forms, sessionID)
  return ctx
}
async function load(ctx) {
  const tools = {}
  ctx.tool.transform = async (fn) => fn({ add: (t) => { tools[t.name] = t } })
  const dispose = await plugin.setup(ctx)
  const call = async (name, input) => (await tools[name].execute(input, { signal: new AbortController().signal, sessionID: "ses_orch" })).content
  return { call, dispose }
}

for (const [kind, raise, text] of [
  ["permission", (w, id) => w.permissions.set(id, [{ id: "per_1", sessionID: id, action: "shell", resources: ["echo hi"] }]), "echo hi"],
  ["form", (w, id) => w.forms.set(id, [{ id: "frm_1", sessionID: id, title: "Pick one", fields: [] }]), "Pick one"],
]) {
  test(`pending ${kind} in a worktree location is seen through that location's plugin instance`, async () => {
    const w = world()
    const main = await load(scoped(w, w.canonical))
    await main.call("thread_create", { key: "a", goal: "g" })
    const there = await load(scoped(w, w.record("a").worktree))
    let childID
    w.behavior = async (root) => {
      const child = w.child(root)
      childID = child.id
      w.busy(child)
      raise(w, child.id)
      w.finish(root, "launched")
    }
    const out = await turn(w, main.call, "a")
    assert.match(out, /Status: waiting/)
    assert.ok(out.includes(childID) && out.includes(text))
    assert.equal(out.split(text).length, 2, "listed once")
    assert.equal(typeof there.dispose, "function", "instance must unregister on unload")
    there.dispose()
    main.dispose()
  })
}
