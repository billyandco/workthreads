import { createHash, randomUUID } from "node:crypto"
import { existsSync, readdirSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { git, gitRaw, succeeds, resolveCommit, isAncestor, pathKey, samePath, sameFolder } from "./lib/git.js"
import { parseReport } from "./lib/report.js"
import { redactHook } from "./lib/redact.js"
import { regenerable, listing, printable, fingerprint } from "./lib/ignored.js"
import { inProgress, hiddenEdits, strayGitlinks, orphans } from "./lib/worktree.js"
import { pullRequests } from "./lib/pr.js"
import { isBusy, register, tree, look } from "./lib/sessions.js"
import { createHost, rest } from "./lib/watchers.js"
import { MAX_TRIES, randomSuffix, branchFor, folderFor } from "./lib/naming.js"

const MAIN = "main-readonly"
const KEY = /^[a-z0-9][a-z0-9-]{0,47}$/
const MAX_BASE_REF = 255
const LIMIT = 8000
const MARK = "[Thread report, not typed by the user]"
const ESCALATION = "[Thread escalation, not typed by the user]"
const PACKET = {
  goal: "What the user wants next.",
  original: "The user's exact words.",
  changed: "What was built and which files.",
  open: "What is unfinished.",
  test: "How to test it.",
}
// Errors that retrying a wake cannot fix.
const PERMANENT = new Set(["SessionNotFoundError", "InvalidRequestError", "ConflictError", "SchemaError"])

// Shared by all plugin instances in the server process.
const locks = (globalThis[Symbol.for("opencode-threads.locks")] ??= { claimed: new Set(), chains: new Map() })

const bound = (text, max = LIMIT) =>
  text.length <= max ? text : `${text.slice(0, max * 0.75)}\n...[truncated]...\n${text.slice(-max * 0.2)}`

const textOf = (m) => {
  if (m.type === "user") return m.text
  if (m.type === "shell") return `$ ${m.command}\n${m.output?.output ?? ""}`
  return m.type === "assistant" ? m.content.filter((c) => c.type === "text").map((c) => c.text).join("\n") : ""
}

// Typed by the user in the session, as opposed to our own prompt.
const isDirect = (record) => (m) => (m.type === "user" && m.id !== record.promptID) || m.type === "shell"

const transcript = (messages) =>
  bound(
    messages
      .filter((m) => textOf(m).trim())
      .map((m) => `[${m.type}] ${bound(textOf(m), 2000)}`)
      .join("\n\n"),
  )

const lost = (record, messages) => record.lastSeenMessageID && !messages.some((m) => m.id === record.lastSeenMessageID)
const LOST = "Note: the last seen message is gone from the context (compaction); older direct activity may be missing."

const seenAt = (message) => (message ? { lastSeenMessageID: message.id, lastSeenAt: message.time.created } : {})

function unseen(messages, record) {
  if (!record.lastSeenMessageID) return messages
  const at = messages.findIndex((m) => m.id === record.lastSeenMessageID)
  // Not found means compaction removed it.
  return at >= 0 ? messages.slice(at + 1) : messages.filter((m) => m.time.created > record.lastSeenAt)
}

const head = (record, ...lines) =>
  [
    `Thread: ${record.key}`,
    `Session: ${record.sessionID}`,
    `Worktree: ${record.worktree ?? "none (main checkout, read-only)"}`,
    `Branch: ${record.branch ?? "none"}`,
    ...(record.pr ? [`Pull request: ${record.pr.url} (${record.pr.state})`] : []),
    ...lines,
  ].join("\n")

// Where OpenCode puts worktrees.
const worktreeRoot = () => path.join(process.env.XDG_DATA_HOME || path.join(homedir(), ".local/share"), "opencode/worktree")

// OpenCode keeps worktrees one level down, under a per-project folder.
function folderTaken(folder) {
  const root = worktreeRoot()
  if (existsSync(path.join(root, folder))) return true
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return false
  }
  return entries.some((entry) => existsSync(path.join(root, entry.name, folder)))
}

function permissions(canonical, directory, readonly) {
  const deny = (action, resource = "*") => ({ action, resource, effect: "deny" })
  const allow = (action, resource = "*") => ({ action, resource, effect: "allow" })
  return [
    // Last match wins, and these apply after the agent's own rules.
    ...(readonly
      ? [
          deny("*"),
          allow("read"),
          allow("grep"),
          allow("glob"),
          // Read the threads' work; the .env denials below still win.
          allow("external_directory", `${worktreeRoot()}/*`),
          deny("read", "*.env"),
          deny("read", "*.env.*"),
          allow("read", "*.env.example"),
        ]
      : []),
    deny("thread_*"),
    deny("question"),
    ...(readonly
      ? [deny("shell"), deny("subagent")]
      : [
          "git push *", "git -C * push *", "git merge *", "git -C * merge *",
          "gh pr create *", "gh pr merge *", "gh pr ready *",
        ].map((r) => deny("shell", r))),
    deny("edit", `${canonical}/*`),
    // A thread's own worktree is not "external", so this only closes off its siblings.
    ...(readonly ? [deny("edit")] : [deny("external_directory", `${path.dirname(directory)}/*`)]),
  ]
}

const duration = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`
}

// Servers share storage. A turn another live server is running is not ours to watch:
// from here it would look dead.
function elsewhere(record) {
  if (!record.server || record.server === process.pid) return false
  try {
    process.kill(record.server, 0)
    return true
  } catch (error) {
    return error.code === "EPERM"
  }
}

// A record whose turn the main chat has not been told about yet.
const unreported = (r) =>
  r.concluded === false || (r.concluded === undefined && !!r.promptID && (r.status === "running" || r.status === "waiting"))

// An escalation the main chat has not received and still can.
const escalating = (r) => !!r.escalation && !r.escalation.delivered && !r.escalation.error

const escalationLines = ({ escalation: e }) => {
  if (!e || e.delivered) return []
  return [e.error ? `Escalation: failed to deliver: ${e.error}` : "Escalation: pending delivery to the main chat"]
}

function compose(record, prompt, original, mode) {
  const publish =
    mode === "off"
      ? "Do not open a pull request unless the user asks."
      : "If this turn committed finished, verified work, call `pr_publish` before reporting done. If it says no pull request is possible, report done anyway and say so."
  const rules = record.worktree
    ? `Commit finished work to branch ${record.branch} through the \`implementer\` subagent. Never push or merge with git; use the pr_ tools. ${publish} Call \`pr_ready\` or \`pr_merge\` only when the user asks for exactly that. `
    : ""
  return `${prompt}

## The user's original message
${original}

## Report contract
${rules}If a decision is needed from the user, stop and report Status: waiting.
End your final reply with exactly these fields:
Status: done | waiting | failed
Result:
Evidence:
Branch:
${record.worktree ? "Pull request:\n" : ""}Decisions:
Files changed:
Open questions:`
}

async function homeID(storage, projectID, canonical) {
  const id = `home/${canonical}`
  const real = (directory) => {
    try {
      return process.platform === "win32" ? realpathSync.native(directory) : realpathSync(directory)
    } catch {
      return directory
    }
  }
  const listed = (await git(canonical, "worktree", "list", "--porcelain", "-z").catch(() => "")).split("\0")
  const worktrees = new Set(listed.filter((l) => l.startsWith("worktree ")).map((l) => pathKey(real(l.slice(9)))))
  // Whether open threads under an ID live in this checkout; undefined when there are none.
  // The same ID can also belong to a clone, or to a project that used to be at this path.
  const ours = async (candidate) => {
    let found
    let after
    do {
      const page = await storage.scan({ prefix: `thread/${candidate}/`, after, limit: 100 })
      for (const { value } of page.entries) {
        if (!value.worktree || value.status === "closed") continue
        if (worktrees.has(pathKey(real(value.worktree)))) return true
        found = false
      }
      after = page.next
    } while (after)
    return found
  }
  try {
    const known = await storage.get(id)
    if (known === projectID || (known && (await ours(known)) !== false)) return known
    let home = projectID
    if (!(await ours(projectID))) {
      // Threads made before this was recorded, when the project had no remote yet.
      const roots = (await git(canonical, "rev-list", "--max-parents=0", "HEAD").catch(() => "")).split("\n").filter(Boolean)
      for (const root of roots) if (await ours(root)) home = root
    }
    await storage.set(id, home)
    return home
  } catch (error) {
    console.error(`[threads] could not look up this project's threads: ${error.message || error._tag}`)
    return projectID
  }
}

// The folder OpenCode remembers for a project, read without changing it.
async function rememberedFolder(ctx, projectID) {
  const file =
    ctx.options?.dbPath ||
    (process.env.OPENCODE_DB && process.env.OPENCODE_DB !== ":memory:"
      ? process.env.OPENCODE_DB
      : path.join(process.env.XDG_DATA_HOME || path.join(homedir(), ".local/share"), "opencode", "opencode.db"))
  if (!existsSync(file)) return undefined
  let db
  try {
    const { DatabaseSync } = await import("node:sqlite")
    db = new DatabaseSync(file, { readOnly: true, timeout: 2000 })
    const row = db.prepare("select worktree from project where id = ?").get(projectID)
    return typeof row?.worktree === "string" ? row.worktree : undefined
  } catch (error) {
    console.error(`[threads] could not read the remembered project folder: ${error.message || error._tag}`)
    return undefined
  } finally {
    try {
      db?.close()
    } catch (error) {
      console.error(`[threads] could not close the OpenCode database: ${error.message || error._tag}`)
    }
  }
}

// A linked worktree shares its main clone's common git directory.
async function sameClone(remembered, canonical) {
  if (!existsSync(remembered)) return false
  if (sameFolder(remembered, canonical)) return true
  try {
    const [a, b] = await Promise.all([
      git(remembered, "rev-parse", "--path-format=absolute", "--git-common-dir"),
      git(canonical, "rev-parse", "--path-format=absolute", "--git-common-dir"),
    ])
    return sameFolder(a, b)
  } catch {
    return false
  }
}

function cloneRefusal({ canonical, remembered, missing, projectID }) {
  return [
    "Refused: OpenCode has remembered a different folder for this project, so it would create the thread's worktree there, not in the folder you are in.",
    `Current folder: ${canonical}`,
    `Remembered folder: ${remembered}${missing ? " (missing)" : ""}`,
    "To switch OpenCode to the current folder, run:",
    `  opencode api project.update --param projectID=${projectID} --data '${JSON.stringify({ canonical })}'`,
    "If OpenCode is running as a standalone server (opencode serve), add --server <url> and set OPENCODE_PASSWORD to its password.",
    "Then call thread_create again.",
    "This plugin did not change the remembered folder.",
    "Threads opened in the other clone may be affected: both clones share one project ID, so switching where OpenCode runs worktrees can affect threads started in the other clone.",
  ].join("\n")
}

export default {
  id: "threads",
  async setup(ctx) {
    const { id: projectID, canonical } = ctx.location.project
    // Threads stay under the first ID a checkout had: OpenCode changes a project's ID when a
    // remote is added, and instances loaded before and after that run side by side.
    const home = await homeID(ctx.storage, projectID, canonical)
    const prefix = `thread/${home}/`
    const load = (key) => ctx.storage.get(prefix + key)
    const host = createHost({
      projectID: home,
      run: (key, token, signal, kind) => (kind ? runEscalation : run)(key, token, signal),
      resume: () => resume(),
    })

    // Serialised read-modify-write of one thread record.
    function update(key, change) {
      const id = prefix + key
      const next = (locks.chains.get(id) ?? Promise.resolve()).then(async () => {
        const current = await ctx.storage.get(id)
        const patch = change(current)
        if (!patch) return current
        const record = { ...current, ...patch, updatedAt: Date.now() }
        await ctx.storage.set(id, record)
        return record
      })
      locks.chains.set(id, next.catch(() => {}))
      return next
    }

    // Exclusive operation on one key; returns undefined when already taken.
    async function claim(key, fn) {
      const id = prefix + key
      if (locks.claimed.has(id)) return
      locks.claimed.add(id)
      try {
        return await fn()
      } finally {
        locks.claimed.delete(id)
      }
    }

    // Project agents in a new location load asynchronously; prompting early fails.
    async function requireAgent(agent, directory) {
      const deadline = Date.now() + (ctx.options?.agentWaitMs ?? 15_000)
      for (;;) {
        const { data } = await ctx.agent.list({ location: { directory } })
        if (data.some((a) => a.id === agent)) return
        if (Date.now() >= deadline) {
          throw new Error(`agent "${agent}" is not available in ${directory}; define it globally or commit it to the repository`)
        }
        await new Promise((r) => setTimeout(r, Math.min(ctx.options?.pollIntervalMs ?? 200, 200)))
      }
    }

    async function openSession(key, agent, directory, readonly) {
      await requireAgent(agent, directory)
      return ctx.session.create({
        agent,
        title: `thread: ${key}`,
        location: { directory },
        metadata: { threadKey: key, projectID },
        permissions: permissions(canonical, directory, readonly),
      })
    }

    const fresh = (key, goal, session, extra) => ({
      key,
      goal,
      sessionID: session.id,
      worktree: null,
      branch: null,
      baseCommit: null,
      status: "idle",
      summary: { decisions: [], filesChanged: [], openQuestions: [] },
      lastSeenMessageID: null,
      updatedAt: Date.now(),
      ...extra,
    })

    const pr = pullRequests({ ctx, canonical, records, load, update, claim, head })

    async function create({ key, goal, baseRef }) {
      if (typeof key !== "string" || !KEY.test(key) || key === MAIN) {
        return `Refused: key must match ${KEY.source} and must not be "${MAIN}".`
      }
      if (typeof goal !== "string" || !goal.trim()) return "Refused: goal is required."
      const result = await claim(key, async () => {
        const existing = await load(key)
        if (existing && existing.status !== "closed") {
          return head(existing, `Refused: thread "${key}" already exists. Use thread_send.`)
        }
        const remembered = await rememberedFolder(ctx, projectID)
        if (remembered !== undefined) {
          const missing = !existsSync(remembered)
          if (missing || !(await sameClone(remembered, canonical))) {
            return cloneRefusal({ canonical, remembered, missing, projectID })
          }
        }
        if (!(await succeeds(canonical, "rev-parse", "--git-dir"))) return `Error: ${canonical} is not a git repository.`
        if (!(await resolveCommit(canonical, "HEAD"))) return `Error: ${canonical} has no commits yet; commit something first.`
        const worktrees = async () =>
          (await git(canonical, "worktree", "list", "--porcelain", "-z").catch(() => ""))
            .split("\0")
            .filter((l) => l.startsWith("worktree "))
            .map((l) => path.basename(l.slice(9)))
        let picked
        for (let i = 0; i < MAX_TRIES && !picked; i++) {
          const suffix = randomSuffix()
          const candidate = branchFor(key, suffix)
          const folder = folderFor(key, suffix)
          const taken =
            (await succeeds(canonical, "show-ref", "--verify", "--quiet", `refs/heads/${candidate}`)) ||
            (await succeeds(canonical, "show-ref", "--verify", "--quiet", `refs/remotes/origin/${candidate}`)) ||
            folderTaken(folder) ||
            (await worktrees()).includes(folder)
          if (!taken) picked = { branch: candidate, name: folder }
        }
        if (!picked) return `Refused: could not find a free branch and worktree name for "${key}" after ${MAX_TRIES} tries.`
        const { branch, name } = picked
        const ref = `refs/heads/${branch}`
        const base = await resolveBase(baseRef)
        if (!base) return `Refused: baseRef "${bound(String(baseRef), 120)}" is not a thread, branch or commit.`
        const setup = await pr.setup()
        if (setup.refused) return setup.refused.join("\n")
        const dirty = await git(canonical, "status", "--porcelain")

        const { directory } = await ctx.worktree.create({ projectID, name, branch: base })
        let switched = false
        let session
        try {
          await git(directory, "switch", "-c", branch)
          switched = true
          session = await openSession(key, "lead", directory, false)
          const record = fresh(key, goal, session, { worktree: directory, branch, baseCommit: base, projectID })
          await ctx.storage.set(prefix + key, record)
          return head(
            record,
            `Created from ${base}.`,
            ...(dirty ? [`Warning: ${canonical} has uncommitted changes; this thread will not see them.`] : []),
            ...(setup.warning ? [setup.warning] : []),
            ...(await pr.unpushed(setup.base, base)),
          )
        } catch (error) {
          const left = []
          const undo = (what, fn) => fn().catch((e) => left.push(`could not remove ${what}: ${e.message || e._tag}`))
          if (session) await undo(`session ${session.id}`, () => ctx.session.remove({ sessionID: session.id }))
          await undo(`worktree ${directory}`, () => ctx.worktree.remove({ projectID, directory, force: false }))
          // Deletes the branch only if it still points where this call put it.
          if (switched) await undo(`branch ${branch}`, () => git(canonical, "update-ref", "-d", ref, base))
          throw new Error([error.message, ...left].join("; "))
        }
      })
      return result ?? `Refused: another operation is in flight for "${key}".`
    }

    async function resolveBase(baseRef) {
      if (baseRef === undefined) return resolveCommit(canonical, "HEAD")
      if (typeof baseRef !== "string" || !baseRef || baseRef.length > MAX_BASE_REF) return undefined
      const all = await records()
      const byKey = all.find((r) => r.key === baseRef && r.branch)
      if (byKey) return resolveCommit(canonical, `refs/heads/${byKey.branch}`)
      const direct = await resolveCommit(canonical, baseRef)
      if (direct) return direct
      if (baseRef.startsWith("thread/")) {
        const key = baseRef.slice("thread/".length)
        const record = all.find((r) => r.key === key && r.branch)
        if (record) return resolveCommit(canonical, `refs/heads/${record.branch}`)
      }
      return undefined
    }

    // Made before main-readonly could read the worktrees, and safe to leave behind now.
    async function outdated(record, session) {
      const resource = `${worktreeRoot()}/*`
      const current = (p) => p.action === "external_directory" && p.effect === "allow" && p.resource === resource
      // Without the stored rules there is nothing to judge by.
      if (!Array.isArray(session.permissions) || session.permissions.some(current)) return false
      return !unreported(record) && !(await tree(ctx, session.id)).some(isBusy)
    }

    async function mainThread() {
      const existing = await load(MAIN)
      if (existing && existing.status !== "closed") {
        // Another clone may share the project ID; never reuse its session.
        const session = await ctx.session.get({ sessionID: existing.sessionID }).catch((error) => {
          if (error._tag !== "SessionNotFoundError") throw error
        })
        if (!session || (samePath(session.location.directory, canonical) && !(await outdated(existing, session)))) return existing
      }
      const session = await openSession(MAIN, "answerer", canonical, true)
      const record = fresh(MAIN, "Read-only questions about the main checkout", session)
      await ctx.storage.set(prefix + MAIN, record)
      return record
    }

    // Records the outcome of a settled turn. With catchUp, direct user activity is
    // returned and marked seen; otherwise it is left for the next thread_send.
    async function collect(record, seen, { catchUp = false } = {}) {
      const { key, promptID, sentAt } = record
      const messages = await ctx.session.context({ sessionID: record.sessionID })
      const at = messages.findIndex((m) => m.id === promptID)
      const since = at >= 0 ? messages.slice(at + 1) : messages.filter((m) => m.time.created >= sentAt)
      const cut = since.findIndex(isDirect(record))
      const after = cut < 0 ? since : since.slice(0, cut)
      const direct = cut < 0 ? [] : since.slice(cut)
      const ended = after.findLast((m) => m.type === "idle")
      // The session's latest outcome may belong to a later, direct turn.
      const outcome = cut < 0 ? (seen.interrupted ? "interrupted" : (ended?.outcome ?? seen.outcome)) : ended?.outcome
      const text = after.filter((m) => m.type === "assistant").map(textOf).findLast((t) => t.trim()) ?? ""
      const report = parseReport(text)
      let status = "unverified"
      if (outcome === "failed" || outcome === "interrupted") status = "failed"
      else if (outcome === "succeeded") status = report.status ?? "unverified"

      let last = messages.at(-1)
      if (direct.length && !catchUp) last = messages[messages.indexOf(direct[0]) - 1]
      await update(key, (c) => {
        if (c?.promptID !== promptID || c.status === "closed") return
        const { decisions, filesChanged, openQuestions } = report
        const forward = messages.indexOf(last) >= messages.findIndex((m) => m.id === c.lastSeenMessageID)
        return {
          status,
          ...(forward && seenAt(last)),
          ...(report.status && { summary: { decisions, filesChanged, openQuestions } }),
        }
      })
      const lines = [
        `Status: ${status}`,
        ...(outcome === "interrupted" ? ["The turn was interrupted before it finished."] : []),
        ...(ended?.error?.message ? [`Error: ${ended.error.message}`] : []),
        ...(report.status ? [] : ["Note: report missing (no parseable Status line)."]),
        ...(status === "done" && (await pr.pending(record)) ? ["Note: the work is not in a pull request yet."] : []),
        "",
        bound(text || "(no reply text)"),
      ]
      return { lines, direct, status }
    }

    // Reporting a turn (wake, thread_status or thread_send) is serialised per thread,
    // so it happens once.
    function delivering(key, fn) {
      const id = `deliver:${prefix}${key}`
      const next = (locks.chains.get(id) ?? Promise.resolve()).then(async () => fn(await load(key)))
      locks.chains.set(id, next.catch(() => {}))
      return next
    }

    const mark = (key, promptID, patch) => update(key, (c) => c?.promptID === promptID && patch)

    // Returns false when the wake can never succeed; throws when it is worth retrying.
    async function wake(record, id, state, mark, lines, failed) {
      try {
        await ctx.session.synthetic({
          sessionID: record.caller,
          id,
          text: [mark, head(record, ...lines)].join("\n"),
          description: `Thread ${record.key}: ${state}`,
          delivery: "queue",
        })
        return true
      } catch (error) {
        if (!PERMANENT.has(error._tag)) throw error
        console.error(`[threads] cannot wake ${record.caller} for ${record.key}: ${error.message || error._tag}`)
        await failed(error.message || error._tag)
        return false
      }
    }

    const wakeReport = (record, id, state, lines) =>
      wake(record, id, state, MARK, lines, (wakeError) => mark(record.key, record.promptID, { wakeError }))

    const report = (key, promptID, seen) =>
      delivering(key, async (record) => {
        if (record?.promptID !== promptID || record.status === "closed" || !unreported(record) || record.wakeError) return
        const { lines, direct, status } = await collect(record, seen)
        const note = direct.length ? ["Note: the session also has direct user activity; the next thread_send will show it."] : []
        // The ID is derived from the prompt, so repeating this after a crash adds nothing.
        if (await wakeReport(record, `${promptID}_report`, status, [...note, ...lines])) {
          await mark(key, promptID, { concluded: true })
        }
      })

    async function reportAsks(record, seen) {
      const set = createHash("sha256").update(seen.ids.join(",")).digest("hex").slice(0, 12)
      await delivering(record.key, async (current) => {
        if (current?.promptID !== record.promptID || current.status === "closed" || current.wakeError) return
        const woken = current.asked ?? []
        if (!woken.includes(set)) {
          const lines = ["Status: waiting", ...seen.asks, "The thread continues once this is answered; its report will follow."]
          if (!(await wakeReport(current, `${record.promptID}_ask_${set}`, "waiting", lines))) return
        }
        await mark(record.key, record.promptID, { status: "waiting", asked: [...new Set([...woken, set])].slice(-50) })
      })
    }

    // Polls until `step` returns false. `gone` handles a thread session that no longer exists.
    // Gives up after the retry budget, unless `cap` keeps it retrying at that interval.
    async function watch(key, signal, step, gone, cap) {
      const interval = ctx.options?.pollIntervalMs ?? 1500
      const budget = ctx.options?.wakeRetries ?? 5
      let failures = 0
      while (!signal.aborted) {
        let record
        try {
          record = await load(key)
          if (!record || !(await step(record))) return
          failures = 0
        } catch (error) {
          if (record && error._tag === "SessionNotFoundError") return gone(record)
          if (++failures === budget + 1) {
            const next = cap ? "still retrying" : "giving up"
            console.error(`[threads] ${next} on ${key}: ${error.message || error._tag}. Use thread_status.`)
            if (!cap) return
          }
        }
        const backoff = (ctx.options?.retryMs ?? 1000) * 2 ** (failures - 1)
        await rest(!failures ? interval : failures > budget ? cap : Math.min(backoff, cap ?? Infinity), signal)
      }
    }

    // Background watcher for one turn; ends once the turn is reported or cannot be.
    const run = (key, promptID, signal) =>
      watch(
        key,
        signal,
        async (record) => {
          if (record.promptID !== promptID || record.status === "closed" || !unreported(record) || record.wakeError) return false
          const seen = await look(ctx, record.sessionID, record.sentAt)
          if (signal.aborted) return false
          if (seen.kind === "waiting") await reportAsks(record, seen)
          else if (seen.kind === "settled") await report(key, promptID, seen)
          else if (record.status === "waiting") await mark(key, promptID, { status: "running" })
          return true
        },
        async (record) => {
          await mark(key, promptID, { status: "failed" })
          const lines = ["Status: failed", "The thread's session no longer exists."]
          if (await wakeReport(record, `${promptID}_report`, "failed", lines)) await mark(key, promptID, { concluded: true })
        },
      )

    const current = (record, id) => record?.escalation?.id === id && escalating(record) && record.status !== "closed"
    const markEscalation = (key, id, patch) =>
      update(key, (c) => c?.escalation?.id === id && { escalation: { ...c.escalation, ...patch } })

    const deliver = (key, id) =>
      delivering(key, async (record) => {
        // The main chat could not route this while a turn's report is still outstanding.
        if (!current(record, id) || (unreported(record) && !record.wakeError)) return
        const { packet, commit } = record.escalation
        const lines = [
          `HEAD: ${commit}`,
          "",
          ...Object.entries(packet).map(([name, value]) => `${name}: ${bound(value, 1200)}`),
        ]
        // The ID is stored with the request, so repeating this after a crash adds nothing.
        const sent = await wake(record, `msg_${id}`, "escalation", ESCALATION, lines, (error) =>
          markEscalation(key, id, { error }),
        )
        if (sent) await markEscalation(key, id, { delivered: true })
      })

    const runEscalation = (key, id, signal) =>
      watch(
        key,
        signal,
        async (record) => {
          if (!current(record, id)) return false
          const seen = await look(ctx, record.sessionID, record.escalation.at)
          if (signal.aborted) return false
          if (seen.kind === "settled") await deliver(key, id)
          return true
        },
        () => markEscalation(key, id, { error: "the thread's session no longer exists" }),
        ctx.options?.escalationRetryMs ?? 60_000,
      )

    const watchEscalation = ({ key, caller, escalation }) =>
      host.start({ key, promptID: escalation.id, caller, kind: "escalation" })

    // An explicit call about a thread also restarts a stalled delivery. The recorded server
    // may be a reused PID; watching twice is harmless, as the wake ID is the same.
    async function revive(record) {
      if (!escalating(record) || record.status === "closed") return
      if (elsewhere(record.escalation)) await markEscalation(record.key, record.escalation.id, { server: process.pid })
      watchEscalation(record)
    }

    async function resume() {
      for (const record of await records()) {
        if (record.status === "closed") continue
        if (unreported(record) && !record.wakeError && !elsewhere(record)) host.start(record)
        if (escalating(record) && !elsewhere(record.escalation)) watchEscalation(record)
      }
    }

    async function escalate(args, signal, sessionID) {
      // By session ID only: subagent sessions inherit the thread's metadata.
      const record = (await records()).find((r) => r.sessionID === sessionID)
      if (!record) return "Refused: this session is not a thread; only a thread's own lead can escalate."
      if (record.key === MAIN) return "Refused: the read-only main session cannot escalate."
      if (record.status === "closed") return head(record, "Refused: this thread is closed.")
      if (!record.caller) return head(record, "Refused: no main chat is linked to this thread yet.")
      const packet = {}
      for (const name of Object.keys(PACKET)) {
        if (typeof args[name] !== "string" || !args[name].trim()) return `Refused: ${name} is required.`
        packet[name] = args[name]
      }
      if (args.suggestion !== undefined) {
        if (typeof args.suggestion !== "string") return "Refused: suggestion must be a string."
        if (args.suggestion.trim()) packet.suggestion = args.suggestion
      }
      if (missingWorktree(record)) return head(record, "Refused: the worktree directory is missing.")
      if (await git(record.worktree, "status", "--porcelain", "--untracked-files=all")) {
        return head(record, "Refused: the worktree has uncommitted or untracked files. Commit through `implementer` first.")
      }
      const commit = await git(record.worktree, "rev-parse", "HEAD")
      // The server's own start time of this turn, to compare with the session's idle time.
      const at = (await ctx.session.get({ sessionID })).time.busy ?? Date.now()
      const escalation = { id: `esc_${randomUUID().replaceAll("-", "")}`, at, commit, packet, server: process.pid }
      const saved = await update(record.key, (c) => c.status !== "closed" && { escalation })
      if (saved.escalation?.id !== escalation.id) return head(saved, "Refused: this thread is closed.")
      watchEscalation(saved)
      return head(saved, "Status: queued", "End your turn now; the main chat receives this when the turn ends.")
    }

    // What the thread and its helpers are doing. Never includes tool inputs or outputs.
    async function progress(record, nodes) {
      const [root, ...descendants] = nodes
      const thisTurn = descendants.filter((s) => isBusy(s) || s.time.created >= record.sentAt || s.time.busy >= record.sentAt)
      const lines = [`Elapsed: ${duration(Date.now() - record.sentAt)}`]
      for (const s of [root, ...thisTurn.slice(0, 20)]) {
        const running = isBusy(s) || (s.time.busy == null && s.time.idle == null)
        const failed = s.dead || s.outcome === "failed" || s.outcome === "interrupted"
        let line = `- ${s.agent} "${String(s.title ?? "").slice(0, 80)}": ${running ? "running" : failed ? "failed" : "finished"}`
        if (s.time.busy != null) line += ` ${duration((running ? Date.now() : (s.time.idle ?? s.time.busy)) - s.time.busy)}`
        if (running) {
          const messages = await ctx.session.context({ sessionID: s.id })
          const latest = messages.flatMap((m) => (m.type === "assistant" ? m.content : [])).findLast((c) => c.type === "tool")
          if (latest) line += `, latest tool: ${latest.name}`
        }
        lines.push(line)
      }
      if (thisTurn.length > 20) lines.push(`...and ${thisTurn.length - 20} more`)
      return lines
    }

    const missingWorktree = (record) => record.worktree && !existsSync(record.worktree)

    async function send({ key, prompt, original }, signal, caller) {
      if (typeof key !== "string" || !KEY.test(key)) return "Refused: invalid key."
      if (typeof prompt !== "string" || !prompt.trim()) return "Refused: prompt is required."
      if (typeof original !== "string" || !original.trim()) return "Refused: original (the user's exact words) is required."
      if (signal?.aborted) return "Aborted; nothing was sent."
      const result = await claim(key, async () => {
        let record = key === MAIN ? await mainThread() : await load(key)
        if (!record) return `Refused: no thread "${key}". Use thread_create first.`
        if (record.status === "closed") return head(record, "Refused: this thread is closed.")
        if (missingWorktree(record)) return head(record, "Refused: the worktree directory is missing. Close this thread.")
        const nodes = await tree(ctx, record.sessionID)
        const { directory } = nodes[0].location
        if (record.worktree && !samePath(directory, record.worktree)) {
          return head(record, `Refused: the session is now located in ${directory}, not in the thread's worktree.`)
        }
        if (nodes.some(isBusy)) return head(record, "Not sent: the thread is busy. thread_status shows its progress.")

        // An earlier turn whose report never reached the main chat comes first.
        if (unreported(record)) {
          const seen = await look(ctx, record.sessionID, record.sentAt)
          if (seen.kind === "waiting") return head(record, "Not sent: the thread needs an answer first.", ...seen.asks)
          if (seen.kind !== "settled") {
            return head(record, "Not sent: the earlier prompt has not finished. Its report will arrive by itself.")
          }
          const earlier = await delivering(key, async (current) => {
            if (!unreported(current)) return
            const messages = await ctx.session.context({ sessionID: current.sessionID })
            const { lines, direct } = await collect(current, seen, { catchUp: true })
            await mark(key, current.promptID, { concluded: true })
            return head(
              current,
              "Previous report: the earlier turn has finished; your new prompt was not sent. Review it, then call thread_send again.",
              ...(lost(current, messages) ? [LOST] : []),
              ...lines,
              ...(direct.length ? ["", "Direct user activity since then:", transcript(direct)] : []),
            )
          })
          if (earlier) return earlier
          // It was delivered while we looked; carry on with the fresh record.
          record = await load(key)
        }

        const messages = await ctx.session.context({ sessionID: record.sessionID })
        const notes = lost(record, messages) ? [LOST] : []
        const fresh = unseen(messages, record)
        const first = fresh.findIndex(isDirect(record))
        if (first >= 0) {
          await update(key, () => seenAt(messages.at(-1)))
          return head(
            record,
            "Not sent: the session has activity you have not seen. Revise the prompt in light of it and call thread_send again.",
            ...notes,
            "",
            transcript(fresh.slice(first)),
          )
        }
        if (signal?.aborted) return head(record, "Aborted; nothing was sent.")

        const text = compose(record, prompt, original, (await pr.mode()).mode)
        const sent = await ctx.session.prompt({ sessionID: record.sessionID, text })
        const turn = {
          status: "running",
          concluded: false,
          promptID: sent.id,
          sentAt: sent.time.created,
          caller: caller ?? null,
          asked: [],
          server: process.pid,
          wakeError: null,
        }
        const running = await update(key, () => turn)
        host.start(running)
        return head(
          running,
          ...notes,
          "Status: started",
          "A report will arrive in this chat by itself. Do not poll thread_status and do not resend the prompt.",
        )
      })
      return result ?? `Not sent: another send is in flight for "${key}".`
    }

    async function status({ key }) {
      const record = await load(key)
      if (!record) return `Error: no thread "${key}".`
      await revive(record)
      if (!record.promptID) return head(record, `Status: ${record.status}`, "Nothing has been sent yet.")
      const seen = await look(ctx, record.sessionID, record.sentAt)
      if (seen.kind !== "settled") {
        const nodes = await tree(ctx, record.sessionID)
        return head(
          record,
          `Status: ${seen.kind}`,
          ...(seen.asks ?? []),
          ...(await progress(record, nodes)),
          ...escalationLines(record),
          record.caller && unreported(record) && !record.wakeError
            ? "The report arrives by itself; do not poll or resend."
            : "No report will be sent for this; call thread_status again when you need it.",
        )
      }
      // Reading the report here counts as delivering it, so it is not also sent as a wake.
      return delivering(key, async (current) => {
        const { lines, direct } = await collect(current, seen)
        if (current.status !== "closed") await mark(key, current.promptID, { concluded: true })
        const note = direct.length ? ["Note: the session also has direct user activity; the next thread_send will show it."] : []
        return head(current, ...escalationLines(current), ...note, ...lines)
      })
    }

    // Removes the worktree if nothing in it would be lost. git deletes ignored files
    // without force, so these checks are their only protection.
    async function removeWorktree(record, discardIgnored) {
      const { worktree, branch } = record
      const refuse = (...lines) => ({ refused: lines })
      const operation = await inProgress(worktree)
      if (operation) return refuse(`Refused: a ${operation} is in progress in the worktree. Finish or abort it first.`)
      // Before status, which fails outright on a broken .git file in one of these.
      const stray = await strayGitlinks(worktree)
      if (stray.length) {
        return refuse(
          "Refused: these uninitialised submodule directories are not empty, and removal would delete the contents:",
          ...stray.map(printable),
        )
      }
      const entries = (
        await gitRaw(worktree, "status", "--porcelain", "-z", "--ignored=matching", "--untracked-files=all")
      )
        .split("\0")
        .filter(Boolean)
      if (entries.some((e) => !e.startsWith("!! "))) {
        return refuse("Refused: the worktree has uncommitted or untracked files.")
      }
      const hidden = await hiddenEdits(worktree)
      if (hidden.length) {
        return refuse(
          "Refused: edits hidden from git status (skip-worktree or assume-unchanged) would be lost:",
          ...hidden.map(printable),
        )
      }
      const lose = entries.map((e) => e.slice(3)).filter((p) => !regenerable(p))
      // Discarding counts only for the very list an earlier refusal showed.
      const seen = fingerprint(lose)
      if (lose.length && !(discardIgnored && record.refusedIgnored === seen)) {
        await update(record.key, () => ({ refusedIgnored: seen }))
        return refuse(
          "Refused: the worktree has ignored files that removal would delete:",
          ...listing(lose),
          ...(discardIgnored ? ["discardIgnored was not applied: this exact list had not been shown before. Show it to the user and ask again."] : []),
          "Move them or delete them by hand, or, once the user has seen this list and agreed, pass discardIgnored: true.",
        )
      }
      // The branch is kept, so a commit is only lost if nothing but this worktree reaches it.
      const tip = await git(worktree, "rev-parse", "HEAD")
      const kept = await resolveCommit(canonical, `refs/heads/${branch}`)
      const main = await git(canonical, "rev-parse", "HEAD")
      if (!(kept && (await isAncestor(canonical, tip, kept))) && !(await isAncestor(canonical, tip, main))) {
        return refuse(`Refused: commit ${tip} is not reachable from ${branch} or the main checkout's HEAD.`)
      }
      // Read while the reflog still exists; only informative, so never a reason to stay open.
      const lost = await orphans(canonical, worktree).catch(() => ["Note: could not check the reflog for unreferenced commits."])
      await ctx.worktree.remove({ projectID: record.projectID ?? home, directory: worktree, force: false })
      if (!kept) return { notes: [`Worktree removed. Branch ${branch} no longer exists.`, ...lost] }
      if (record.pr) return { notes: [`Worktree removed. Branch ${branch} is kept.`, ...(await pr.fate(record, kept)), ...lost] }
      const merged = (await isAncestor(canonical, kept, main)) ? "merged" : "not merged"
      return { notes: [`Worktree removed. Branch ${branch} is ${merged} into the main checkout's HEAD; it is kept.`, ...lost] }
    }

    // Best effort: an unarchived session is no reason to keep a thread open.
    async function archive(sessionID) {
      if (!ctx.session.update) return "The session was not archived: this OpenCode cannot archive."
      try {
        await ctx.session.update({ sessionID, archived: true })
        return "Session archived."
      } catch (error) {
        const why = error._tag === "SessionNotFoundError" ? "session not found" : error.message || error._tag
        return `The session was not archived: ${why}.`
      }
    }

    async function close({ key, keepWorktree, discardIgnored }) {
      const result = await claim(key, async () => {
        const record = await load(key)
        if (!record) return `Error: no thread "${key}".`
        await revive(record)
        const nodes = await tree(ctx, record.sessionID).catch((error) => {
          if (error._tag === "SessionNotFoundError") return []
          throw error
        })
        // Just after a send the session is not busy yet, but the turn is still to come.
        const pending = nodes.length && unreported(record) && (await look(ctx, record.sessionID, record.sentAt)).kind !== "settled"
        if (nodes.some(isBusy) || pending) return head(record, "Refused: the thread is still running.")
        if (record.status !== "closed" && escalating(record)) {
          return head(record, "Refused: an escalation from this thread has not reached the main chat yet.")
        }
        const notes = []
        if (keepWorktree !== true && record.worktree) {
          if (missingWorktree(record)) {
            notes.push("The worktree directory was already missing; nothing to remove.")
          } else {
            const removed = await removeWorktree(record, discardIgnored === true)
            if (removed.refused) return head(record, ...removed.refused)
            notes.push(...removed.notes)
          }
        }
        notes.push(await archive(record.sessionID))
        host.stop(key)
        await update(key, () => ({ status: "closed" }))
        return head(record, "Status: closed", ...notes)
      })
      return result ?? `Refused: another operation is in flight for "${key}".`
    }

    async function records() {
      const found = []
      let after
      do {
        const page = await ctx.storage.scan({ prefix, after, limit: 100 })
        found.push(...page.entries.map((e) => e.value))
        after = page.next
      } while (after)
      return found
    }

    async function list() {
      const all = await records()
      if (!all.length) return "No threads in this project."
      return all
        .map((r) => {
          const s = r.summary
          return head(
            r,
            `Goal: ${r.goal}`,
            `Status: ${r.status}`,
            ...escalationLines(r),
            `Decisions: ${s.decisions.join("; ") || "none"}`,
            `Files changed: ${s.filesChanged.join(", ") || "none"}`,
            `Open questions: ${s.openQuestions.join("; ") || "none"}`,
          )
        })
        .join("\n\n")
    }

    const key = { type: "string", description: "Thread key: lowercase letters, digits and hyphens, max 48." }
    const schema = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false })
    const tool = (name, description, input, run) => ({
      name,
      description,
      input,
      options: { codemode: false },
      execute: async (args, context) => {
        try {
          return { content: await run(args ?? {}, context.signal, context.sessionID) }
        } catch (error) {
          return { content: `Error: ${error.message || error._tag}` }
        }
      },
    })

    await ctx.tool.transform((editor) => {
      editor.add(tool("thread_list", "List this project's threads with goal, status, summary and session ID.", schema({}), list))
      editor.add(
        tool(
          "thread_create",
          "Create a persistent thread: a git worktree on branch thread/<key>-<4 random lowercase letters or digits> in folder <key>-<4> with its own `lead` session. Does not send work.",
          schema(
            {
              key,
              goal: { type: "string", description: "What this thread is for." },
              baseRef: {
                type: "string",
                maxLength: MAX_BASE_REF,
                description:
                  "Thread key, branch or commit to start from. Default: the main checkout's HEAD. A thread key wins over a git branch of the same name. thread/<key> uses the exact branch if it exists, else the thread's stored branch, to build on another thread's unmerged work.",
              },
            },
            ["key", "goal"],
          ),
          create,
        ),
      )
      editor.add(
        tool(
          "thread_send",
          `Send work to a thread. Returns once delivered; the report arrives in this chat by itself, so do not poll or resend. Key "${MAIN}" asks a read-only session on the main checkout.`,
          schema(
            {
              key,
              prompt: { type: "string", description: "Your instructions to the thread." },
              original: { type: "string", description: "The user's exact words." },
            },
            ["key", "prompt", "original"],
          ),
          send,
        ),
      )
      editor.add(
        tool(
          "thread_status",
          "Live progress of a running thread, or its latest report. Never blocks and never resends.",
          schema({ key }, ["key"]),
          status,
        ),
      )
      editor.add(
        tool(
          "thread_close",
          "Archive a thread: remove its worktree, archive its session and mark it closed. Never deletes a session or a branch. Call only when the user explicitly asks. Pass discardIgnored only after the user has seen the listed files and agreed. keepWorktree leaves the worktree in place.",
          schema({ key, keepWorktree: { type: "boolean" }, discardIgnored: { type: "boolean" } }, ["key"]),
          close,
        ),
      )
      editor.add(
        tool(
          "escalate",
          "For a thread's lead: when the user, talking directly in this thread, wants the work handed back to the main chat. Commit first, then end your turn after calling.",
          schema(
            {
              ...Object.fromEntries(Object.entries(PACKET).map(([name, description]) => [name, { type: "string", description }])),
              suggestion: { type: "string", description: "Same thread, a new thread, or which thread." },
            },
            Object.keys(PACKET),
          ),
          escalate,
        ),
      )
      editor.add(
        tool(
          "pr_publish",
          "For a thread's lead: push the thread's branch and open a GitHub pull request, or push new commits to the open one. Commit first.",
          schema({
            title: { type: "string", description: "Required when opening; otherwise replaces the title." },
            body: { type: "string", description: "Required when opening; otherwise replaces the description." },
            reopen: { type: "boolean", description: "Only after the user agreed to replace a closed pull request." },
            userWords: { type: "string", description: "Only when pull requests are turned off: the user's exact words asking for one, from their latest message." },
          }),
          pr.publish,
        ),
      )
      editor.add(
        tool(
          "pr_sync",
          "For a thread's lead: merge the latest default branch from GitHub into the thread's branch.",
          schema({}),
          pr.sync,
        ),
      )
      editor.add(
        tool(
          "pr_ready",
          "For a thread's lead, only when the user asks: mark the open pull request ready for review, or with undo back to draft.",
          schema({
            userWords: {
              type: "string",
              description: "Required unless undo: the user's exact words asking to mark it ready. A request to merge is not one.",
            },
            undo: { type: "boolean" },
          }),
          pr.ready,
        ),
      )
      editor.add(
        tool(
          "pr_merge",
          "For a thread's lead, only when the user asks to merge: merge the pull request. Refused for a version pushed after the user's latest message.",
          schema(
            {
              userWords: { type: "string", description: "The user's exact words asking to merge, from their latest message." },
              ready: {
                type: "boolean",
                description: "Also mark a draft ready. Only after you asked the user about the draft and they agreed.",
              },
            },
            ["userWords"],
          ),
          pr.merge,
        ),
      )
    })
    await ctx.tool.hook?.("execute.after", redactHook)
    const unregister = register(ctx)
    // Not awaited: session calls made during setup may wait for plugin activation.
    setTimeout(() => resume().catch((error) => console.error(`[threads] could not resume watching: ${error.message}`)), 0)
    return () => {
      unregister()
      host.dispose()
    }
  },
}
