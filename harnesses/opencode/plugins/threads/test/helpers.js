// Fake plugin ctx modelled on behaviour probed against OpenCode 2.6.7; git is real.
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { execFileSync } from "node:child_process"
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import plugin from "../index.js"

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
export const tmp = () => realpathSync(mkdtempSync(path.join(tmpdir(), "threads-")))
const SUFFIX_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789"
// Stubs crypto.randomInt(36) so each candidate suffix comes from the list, cycling.
export function stubSuffix(t, suffixes) {
  assert.ok(suffixes.length > 0, "need at least one suffix")
  for (const suffix of suffixes) assert.match(suffix, /^[a-z0-9]{4}$/)
  let calls = 0
  t.mock.method(crypto, "randomInt", (max) => {
    assert.equal(max, 36)
    const suffix = suffixes[Math.floor(calls / 4) % suffixes.length]
    const char = suffix[calls % 4]
    calls++
    return SUFFIX_ALPHABET.indexOf(char)
  })
}
export function repo({ commit = true } = {}) {
  const dir = tmp()
  git(dir, "init", "-q", "-b", "main")
  git(dir, "config", "user.email", "t@example.invalid")
  git(dir, "config", "user.name", "t")
  // Threads need a GitHub origin unless this is off; github() turns it back on.
  git(dir, "config", "threads.pullRequest", "off")
  git(dir, "config", "core.autocrlf", "false")
  git(dir, "config", "core.symlinks", "true")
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

export function world({ canonical = repo(), agents = ["lead", "answerer"], options = {}, projectID } = {}) {
  let clock = 1000, seq = 0
  const now = () => ++clock
  const id = projectID ?? `proj${++projects}-${process.pid}`
  const dbPath = path.join(tmp(), "opencode.db")
  const db = new DatabaseSync(dbPath)
  db.exec(`CREATE TABLE \`project\` (
    \`id\` text PRIMARY KEY,
    \`worktree\` text NOT NULL,
    \`vcs\` text,
    \`name\` text,
    \`icon_url\` text,
    \`icon_url_override\` text,
    \`icon_color\` text,
    \`time_created\` integer NOT NULL,
    \`time_updated\` integer NOT NULL,
    \`time_initialized\` integer,
    \`sandboxes\` text NOT NULL,
    \`commands\` text,
    \`time_active\` integer DEFAULT 0 NOT NULL,
    \`time_archived\` integer
  )`)
  db.prepare("insert into project (id, worktree, time_created, time_updated, sandboxes) values (?, ?, ?, ?, ?)").run(id, canonical, Date.now(), Date.now(), "[]")
  db.close()
  const w = {
    canonical, projectID: id, dbPath, location: undefined, storage: new Map(), sessions: new Map(),
    prompts: [], creates: [], wtRoot: tmp(), permissions: new Map(), forms: new Map(), removedSessions: [], removedWorktrees: [], removedFrom: [], archived: [],
    agents, agentListCalls: 0, agentDelay: 0, fail: {},
    wakes: [], wakeAttempts: 0, synthetic: undefined, deliveryMs: 2,
    behavior: async (s) => w.finish(s, REPORT),
  }
  w.projectRow = () => {
    const conn = new DatabaseSync(w.dbPath)
    try {
      const row = conn.prepare("select id, worktree from project where id = ?").get(w.projectID)
      return row ? { id: row.id, worktree: row.worktree } : undefined
    } finally {
      conn.close()
    }
  }
  w.patchProject = ({ canonical: target }) => {
    assert.ok(typeof target === "string" && path.isAbsolute(target), "PATCH canonical must be an absolute path")
    const conn = new DatabaseSync(w.dbPath)
    try {
      const { changes } = conn.prepare("update project set worktree = ?, time_updated = ? where id = ?").run(target, Date.now(), w.projectID)
      assert.equal(Number(changes), 1, `no project row for ${w.projectID}`)
    } finally {
      conn.close()
    }
    return w.projectRow()
  }
  const rememberedFolder = (pid) => {
    const conn = new DatabaseSync(w.dbPath)
    try {
      const row = conn.prepare("select worktree from project where id = ?").get(pid)
      // A project the server has not seen before starts in the current folder.
      return row?.worktree ?? w.canonical
    } finally {
      conn.close()
    }
  }
  const existingRemembered = (pid) => {
    const dir = rememberedFolder(pid)
    let isDir = false
    try { isDir = statSync(dir).isDirectory() } catch { isDir = false }
    if (!isDir) {
      const error = new Error(`Worktree.DirectoryUnavailableError: ${dir} is not available`)
      error.name = "Worktree.DirectoryUnavailableError"
      error._tag = "Worktree.DirectoryUnavailableError"
      throw error
    }
    return dir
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
    options: { pollIntervalMs: 5, retryMs: 2, agentWaitMs: 200, ...options, dbPath: w.dbPath, ...w.ctxOptions },
    location: w.location ?? { directory: w.canonical, project: { id: w.projectID, directory: w.canonical, canonical: w.canonical } },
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
        git(existingRemembered(projectID), "worktree", "add", "-q", "--detach", directory, branch ?? "HEAD")
        return { directory }
      },
      remove: async ({ projectID, directory, force }) => {
        assert.equal(force, false, "worktree.remove must never force")
        boom("worktreeRemove")
        git(existingRemembered(projectID), "worktree", "remove", directory)
        w.removedWorktrees.push(directory)
        w.removedFrom.push(projectID)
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
  w.record = (key) => w.storage.get(`thread/${w.storage.get(`home/${w.canonical}`) ?? w.projectID}/${key}`)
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

// Stands in for gh 2.108: JSON state on disk, real shapes and exit codes, head shas read from the bare origin.
function fakeGh(argv = process.argv.slice(2)) {
  const fs = require("node:fs")
  const { execFileSync } = require("node:child_process")
  const file = process.env.FAKE_GH
  const state = JSON.parse(fs.readFileSync(file, "utf8"))
  const flags = {}, words = []
  const boolean = new Set(["draft", "undo", "merge", "squash", "rebase", "admin", "auto", "delete-branch"])
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "-R") flags.repo = argv[++i]
    else if (a.startsWith("--")) {
      const eq = a.indexOf("=")
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1)
      else flags[a.slice(2)] = boolean.has(a.slice(2)) ? true : argv[++i]
    } else words.push(a)
  }
  const stdin = flags["body-file"] === "-" ? fs.readFileSync(0, "utf8") : undefined
  fs.appendFileSync(`${file}.log`, `${JSON.stringify({ argv, stdin, env: [process.env.GH_PROMPT_DISABLED, process.env.GIT_TERMINAL_PROMPT] })}\n`)
  const save = () => fs.writeFileSync(file, JSON.stringify(state))
  const fail = (message, code = 1) => { fs.writeSync(2, `${message}\n`); process.exit(code) }
  const out = (value) => { fs.writeSync(1, typeof value === "string" ? `${value}\n` : JSON.stringify(value)) }
  const only = (object) => {
    const fields = flags.json.split(",")
    for (const f of fields) if (!(f in object)) fail(`Unknown JSON field: "${f}"`)
    return Object.fromEntries(fields.map((f) => [f, object[f]]))
  }
  const sha = (branch) => {
    try {
      return execFileSync("git", ["--git-dir", state.bare, "rev-parse", "--verify", `refs/heads/${branch}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
    } catch {
      return "0".repeat(40) // a pull request set up before anything was pushed
    }
  }
  const view = (pr) => ({ mergeStateStatus: "CLEAN", statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }], reviewDecision: "", ...pr, headRefOid: pr.headRefOid ?? sha(pr.headRefName) })
  const [area, command, target] = words
  if (state.error) fail(state.error.message, state.error.code)
  if (area === "repo" && command === "view") {
    const other = state.others?.[target]
    if (target !== state.bare && target !== "https://github.com/o/r" && !other) fail(`GraphQL: Could not resolve to a Repository with the name '${target}'. (repository)`)
    return out(only({ nameWithOwner: "o/r", url: "https://github.com/o/r", defaultBranchRef: { name: "main" }, mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, ...state.repo, ...other }))
  }
  if (flags.repo !== "o/r") fail("expected -R o/r")
  if (state.fail?.[command]) fail(state.fail[command])
  if (area !== "pr") fail(`unknown command ${area}`)
  if (command === "list") {
    return out(state.prs.filter((p) => p.headRefName === flags.head && (flags.state === "all" || p.state === "OPEN")).map((p) => only(view(p))))
  }
  if (command === "create") {
    if (state.prs.some((p) => p.headRefName === flags.head && p.state === "OPEN" && !p.isCrossRepository)) fail("a pull request for this branch already exists")
    const number = state.prs.length + 1
    const url = `https://github.com/o/r/pull/${number}`
    state.prs.push({ number, url, state: "OPEN", isDraft: !!flags.draft, headRefName: flags.head, baseRefName: flags.base, title: flags.title, body: stdin, isCrossRepository: false })
    save()
    return out(url)
  }
  const pr = state.prs.find((p) => p.number === Number(target))
  if (!pr) fail("GraphQL: Could not resolve to a PullRequest")
  if (command === "view") {
    const shown = view(pr)
    // Successive answers, the last one sticking.
    if (state.statuses?.length) {
      shown.mergeStateStatus = state.statuses.length > 1 ? state.statuses.shift() : state.statuses[0]
      save()
    }
    return out(only(shown))
  }
  if (command === "edit") {
    if (flags.title !== undefined) pr.title = flags.title
    if (stdin !== undefined) pr.body = stdin
  } else if (command === "ready") {
    pr.isDraft = !!flags.undo
  } else if (command === "merge") {
    if (flags["match-head-commit"] !== view(pr).headRefOid) fail("GraphQL: Head branch was modified")
    if (state.merge === "email" && flags["author-email"]) fail("GraphQL: Invalid email address (mergePullRequest)")
    if (state.merge === "fail") fail("GraphQL: Pull Request is not mergeable")
    if (state.merge !== "queue") Object.assign(pr, { headRefOid: view(pr).headRefOid, state: "MERGED" })
    save()
    if (state.merge === "lost") fail("Post \"https://api.github.com/graphql\": read: connection reset by peer")
    return
  } else fail(`unknown command pr ${command}`)
  save()
}

// Gives the world a bare origin and puts the fake gh first on PATH.
const PATH = process.env.PATH
// Only SSH is needed from Git for Windows; locate its usr/bin or the system OpenSSH.
function gitSshDir() {
  if (process.platform !== "win32") return undefined
  try {
    const execPath = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim()
    const candidates = [
      path.resolve(execPath, "../../../usr/bin"),
      path.resolve(execPath, "../../usr/bin"),
      path.join(process.env.ProgramFiles ?? "C:/Program Files", "Git/usr/bin"),
      "C:/Windows/System32/OpenSSH",
    ]
    return candidates.find((c) => existsSync(path.join(c, "ssh.exe")))
  } catch {
    return undefined
  }
}
// Written once: macOS scans every new executable on its first run, which is slow.
let bin, extraPath
const install = () => {
  bin = tmp()
  if (process.platform === "win32") {
    const preload = path.join(bin, "fake-gh.cjs")
    writeFileSync(preload, `const path = require("node:path")\n;(${fakeGh})([path.basename(process.argv[1] ?? ""), ...process.argv.slice(2)])\nprocess.exit(0)\n`)
    const exe = path.join(bin, "gh.exe")
    try {
      linkSync(process.execPath, exe)
    } catch {
      copyFileSync(process.execPath, exe)
    }
    const requirePath = preload.replaceAll("\\", "/")
    const flag = `--require=${requirePath.includes(" ") ? `"${requirePath}"` : requirePath}`
    process.env.NODE_OPTIONS = process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ${flag}` : flag
    extraPath = gitSshDir()
    return bin
  }
  writeFileSync(path.join(bin, "gh"), `#!${process.execPath}\n;(${fakeGh})()\n`)
  chmodSync(path.join(bin, "gh"), 0o755)
  // Only answers `ssh -G <host>`; github-work is an alias, as in ~/.ssh/config.
  writeFileSync(path.join(bin, "ssh"), '#!/bin/sh\nfor h; do :; done\n[ "$h" = github-work ] && h=github.com\necho "hostname $h"\n')
  chmodSync(path.join(bin, "ssh"), 0o755)
  return bin
}
// A PATH holding git and nothing else, so gh is reported as not installed.
export function pathWithOnlyGit() {
  const binDir = tmp()
  let found
  if (process.platform === "win32") found = execFileSync("where", ["git"], { encoding: "utf8" }).split(/\r?\n/)[0].trim()
  else found = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim()
  if (process.platform === "win32") {
    const dir = path.dirname(found)
    const bin = path.resolve(dir, "../mingw64/bin")
    return existsSync(bin) ? dir + path.delimiter + bin : dir
  }
  symlinkSync(found, path.join(binDir, "git"))
  return binDir
}
export function github(w) {
  const dir = tmp()
  const bare = path.join(dir, "origin.git")
  const file = path.join(dir, "gh.json")
  const gitconfig = path.join(dir, "gitconfig")
  writeFileSync(gitconfig, "")
  git(dir, "init", "-q", "--bare", "-b", "main", bare)
  git(w.canonical, "remote", "add", "origin", bare)
  git(w.canonical, "push", "-q", "origin", "main")
  git(w.canonical, "config", "--unset", "threads.pullRequest")
  writeFileSync(file, JSON.stringify({ bare, prs: [] }))
  const prefix = [bin ?? install(), extraPath].filter(Boolean).join(path.delimiter)
  const env = { PATH: `${prefix}${path.delimiter}${PATH}`, FAKE_GH: file, GIT_CONFIG_GLOBAL: gitconfig }
  if (process.platform === "win32") {
    const sshHome = path.join(dir, "home")
    mkdirSync(path.join(sshHome, ".ssh"), { recursive: true })
    writeFileSync(path.join(sshHome, ".ssh", "config"), "Host github-work\n  HostName github.com\n")
    Object.assign(env, { HOME: sshHome, USERPROFILE: sshHome })
  }
  Object.assign(process.env, env)
  const read = () => JSON.parse(readFileSync(file, "utf8"))
  const calls = () => (existsSync(`${file}.log`) ? readFileSync(`${file}.log`, "utf8").trim().split("\n").map(JSON.parse) : [])
  return {
    dir, bare, read, calls,
    set: (patch) => writeFileSync(file, JSON.stringify({ ...read(), ...patch })),
    pr: (number, patch) => { const s = read(); Object.assign(s.prs[number - 1], patch); writeFileSync(file, JSON.stringify(s)) },
    ran: (command) => calls().filter((c) => c.argv[0] === "pr" && c.argv[1] === command),
    head: (branch) => { try { return git(bare, "rev-parse", "--verify", `refs/heads/${branch}`) } catch { return undefined } },
  }
}
