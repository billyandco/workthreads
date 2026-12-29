// Fake plugin ctx modelled on behaviour probed against OpenCode 2.6.7; git is real.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import plugin from "../index.js"

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
export const tmp = () => realpathSync(mkdtempSync(path.join(tmpdir(), "threads-")))
export function repo({ commit = true } = {}) {
  const dir = tmp()
  git(dir, "init", "-q", "-b", "main")
  git(dir, "config", "user.email", "t@example.invalid")
  git(dir, "config", "user.name", "t")
  if (commit) commitFile(dir, "a.txt", "a")
  return dir
}
export function commitFile(dir, name, body) {
  writeFileSync(path.join(dir, name), body)
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", name)
}

let projects = 0
export const REPORT = "Status: done\nResult: ok\nEvidence: ran it\nBranch: thread/x\nDecisions:\n- chose A\nFiles changed:\n- a.txt\nOpen questions: none"

export function world({ canonical = repo(), agents = ["lead", "answerer"], options = {} } = {}) {
  let clock = 1000, seq = 0
  const now = () => ++clock
  const w = {
    canonical, projectID: `proj${++projects}-${process.pid}`, storage: new Map(), sessions: new Map(),
    prompts: [], creates: [], wtRoot: tmp(), permissions: new Map(), forms: new Map(), removedSessions: [], removedWorktrees: [], archived: [],
    agents, agentListCalls: 0, agentDelay: 0, fail: {},
    wakes: [], wakeAttempts: 0, synthetic: undefined, deliveryMs: 2,
    behavior: async (s) => w.finish(s, REPORT),
  }
  const msg = (s, m) => { const full = { id: `msg_${String(++seq).padStart(6, "0")}`, time: { created: now() }, ...m }; s.messages.push(full); return full }
  w.msg = msg
  w.say = (s, text) => msg(s, { type: "assistant", content: [{ type: "text", text }] })
  w.busy = (s) => { s.time.busy = now() }
  w.idle = (s, outcome = "succeeded") => { s.time.idle = now(); s.outcome = outcome; msg(s, { type: "idle", outcome }) }
  w.finish = (s, text, outcome) => { if (text) w.say(s, text); w.idle(s, outcome) }
  w.wake = (s) => { w.busy(s); msg(s, { type: "synthetic", text: "<background-result>done</background-result>" }) }
  w.newSession = (input) => {
    const s = { id: `ses_${projects}_${++seq}`, projectID: w.projectID, time: { created: now() }, messages: [], ...input }
    w.sessions.set(s.id, s)
    return s
  }
  w.child = (parent) => w.newSession({ parentID: parent.id, permissions: parent.permissions, location: parent.location })
  const need = (id) => { const s = w.sessions.get(id); if (!s) throw Object.assign(new Error(`Session not found: ${id}`), { _tag: "SessionNotFoundError" }); return s }
  const info = ({ messages, ...s }) => structuredClone(s)
  const boom = (name) => { if (w.fail[name]) throw new Error(w.fail[name]) }

  w.ctx = () => ({
    options: { pollIntervalMs: 5, retryMs: 2, agentWaitMs: 200, ...options, ...w.ctxOptions },
    location: { directory: w.canonical, project: { id: w.projectID, directory: w.canonical, canonical: w.canonical } },
    storage: {
      get: async (k) => structuredClone(w.storage.get(k)),
      set: async (k, v) => { boom("storageSet"); w.storage.set(k, structuredClone(v)) },
      remove: async (k) => { w.storage.delete(k) },
      // page size 1 so pagination is exercised
      scan: async ({ prefix, after }) => {
        const keys = [...w.storage.keys()].filter((k) => k.startsWith(prefix) && (!after || k > after)).sort()
        return { entries: keys.slice(0, 1).map((key) => ({ key, value: structuredClone(w.storage.get(key)) })), next: keys.length > 1 ? keys[0] : undefined }
      },
    },
    agent: { list: async (i) => ({ location: i?.location, data: (w.agentListCalls++ < w.agentDelay ? [] : w.agents).map((id) => ({ id })) }) },
    worktree: {
      create: async ({ projectID, name, branch }) => {
        boom("worktreeCreate")
        assert.equal(projectID, w.projectID)
        const directory = path.join(w.wtRoot, name)
        git(w.canonical, "worktree", "add", "-q", "--detach", directory, branch ?? "HEAD")
        return { directory }
      },
      remove: async ({ directory, force }) => {
        assert.equal(force, false, "worktree.remove must never force")
        boom("worktreeRemove")
        git(w.canonical, "worktree", "remove", directory)
        w.removedWorktrees.push(directory)
      },
    },
    session: {
      create: async (input) => { boom("sessionCreate"); w.creates.push(input); return info(w.newSession(input)) },
      get: async ({ sessionID }) => info(need(sessionID)),
      // page size 1 so pagination is exercised; the cursor remembers the filter
      list: async ({ parentID, cursor }) => {
        const [pid, at] = cursor ? [cursor.split(":")[0], Number(cursor.split(":")[1])] : [parentID, 0]
        const all = [...w.sessions.values()].filter((s) => s.parentID === pid)
        return { data: all.slice(at, at + 1).map(info), cursor: { previous: null, next: at + 1 < all.length ? `${pid}:${at + 1}` : null } }
      },
      // also notes what had already happened, so the order of a close can be checked
      // the real plugin API archives through update; it has no archive method
      update: async ({ sessionID, archived }) => {
        assert.equal(archived, true)
        boom("archive")
        need(sessionID)
        const record = [...w.storage.values()].find((r) => r.sessionID === sessionID)
        w.archived.push({ sessionID, status: record?.status, worktreeExisted: !!record?.worktree && existsSync(record.worktree) })
      },
      context: async ({ sessionID }) => structuredClone(need(sessionID).messages),
      remove: async ({ sessionID }) => { w.removedSessions.push(sessionID); w.sessions.delete(sessionID) },
      prompt: async ({ sessionID, text }) => {
        boom("prompt")
        const s = need(sessionID)
        const id = `msg_${String(++seq).padStart(6, "0")}`
        const created = now()
        w.prompts.push({ sessionID, text })
        // delivery is asynchronous, as in the real server
        setTimeout(async () => { w.busy(s); s.messages.push({ id, type: "user", text, time: { created: now() } }); await w.behavior(s, text) }, w.deliveryMs)
        return { id, sessionID, time: { created }, type: "user" }
      },
      // as the server does, sending the same ID again adds nothing
      synthetic: async (input) => {
        w.wakeAttempts++
        await w.synthetic?.(input)
        if (!w.wakes.some((x) => x.id === input.id)) w.wakes.push(structuredClone(input))
      },
      form: { list: async ({ sessionID }) => w.forms.get(sessionID) ?? [] },
    },
    permission: { list: async ({ sessionID }) => w.permissions.get(sessionID) ?? [] },
    tool: {},
  })

  w.instance = async () => {
    const tools = {}
    const ctx = w.ctx()
    ctx.tool.transform = async (fn) => { fn({ add: (t) => { tools[t.name] = t } }) }
    const dispose = await plugin.setup(ctx)
    const call = async (name, input = {}, signal = new AbortController().signal) => {
      assert.ok(tools[name], `tool ${name} is not registered`)
      return (await tools[name].execute(input, { signal, sessionID: "ses_orch", agent: "orchestrator" })).content
    }
    return { tools, call, dispose }
  }
  w.record = (key) => w.storage.get(`thread/${w.projectID}/${key}`)
  w.session = (key) => w.sessions.get(w.record(key).sessionID)
  return w
}
export async function setup(opts) {
  const w = world(opts)
  const t = await w.instance()
  return { w, ...t }
}
export const send = (call, key, prompt = "do it", signal) => call("thread_send", { key, prompt, original: "the user's words" }, signal)
export async function until(check, ms = 3000) {
  const end = Date.now() + ms
  for (;;) {
    const value = check()
    if (value) return value
    assert.ok(Date.now() < end, "timed out waiting")
    await sleep(2)
  }
}
export const gone = () => Object.assign(new Error("Session not found: ses_orch"), { _tag: "SessionNotFoundError" })
// Send, then return the text the main chat is woken with (or the immediate refusal).
export async function turn(w, call, key, prompt, signal) {
  const before = w.wakes.length
  const out = await send(call, key, prompt, signal)
  if (!/^Status: started/m.test(out)) return out
  const wake = await until(() => {
    const found = w.wakes.slice(before).find((x) => x.text.includes(`\nThread: ${key}\n`))
    if (found && (found.description.endsWith("waiting") || w.record(key).concluded)) return found
  })
  return wake.text
}
