import test from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import path from "node:path"
import { setup, github, git, commitFile, stubSuffix, turn } from "./helpers.js"
import { URL1, remoteCommit } from "./pr-helpers.js"

async function legacy({ withGithub = false } = {}) {
  const s = await setup()
  const { w } = s
  const gh = withGithub ? github(w) : undefined
  const wt = path.join(w.wtRoot, "old")
  git(w.canonical, "worktree", "add", "-q", "-b", "thread/old", wt, "HEAD")
  const lead = w.newSession({
    agent: "lead",
    title: "thread: old",
    location: { directory: wt },
    metadata: { threadKey: "old", projectID: w.projectID },
    permissions: [],
  })
  const baseCommit = git(w.canonical, "rev-parse", "HEAD")
  w.storage.set(`thread/${w.projectID}/old`, {
    key: "old",
    goal: "legacy",
    sessionID: lead.id,
    worktree: wt,
    branch: "thread/old",
    baseCommit,
    status: "idle",
    summary: { decisions: [], filesChanged: [], openQuestions: [] },
    lastSeenMessageID: null,
    updatedAt: Date.now(),
    projectID: w.projectID,
  })
  const run = async (name, input = {}) => {
    assert.ok(s.tools[name], `tool ${name} is not registered`)
    return (await s.tools[name].execute(input, { signal: new AbortController().signal, sessionID: lead.id, agent: "lead" })).content
  }
  const say = (text) => {
    w.msg(lead, { type: "idle", outcome: "succeeded" })
    w.msg(lead, { type: "user", text })
  }
  return { ...s, gh, wt, lead, run, say }
}

const HEAD = (dir) => git(dir, "rev-parse", "HEAD")

test("criterion 6: status and send work for a pre-change thread and the prompt names its branch", async () => {
  const s = await legacy()
  const status = await s.call("thread_status", { key: "old" })
  assert.ok(status.includes("Branch: thread/old"), status)
  assert.ok(status.includes(`Worktree: ${s.wt}`), status)

  const wake = await turn(s.w, s.call, "old", "do it")
  assert.ok(wake.includes("Branch: thread/old"), wake)
  assert.ok(wake.includes(`Worktree: ${s.wt}`), wake)
  const prompt = s.w.prompts.at(-1).text
  assert.ok(prompt.includes("branch thread/old"), prompt)
})

test("criterion 6: pull request tools and close use the legacy branch and folder", async () => {
  const s = await legacy({ withGithub: true })
  commitFile(s.wt, "n.txt", "n")

  const published = await s.run("pr_publish", { title: "T", body: "B" })
  assert.ok(published.includes(`Pull request: ${URL1}`), published)
  assert.equal(s.gh.head("thread/old"), HEAD(s.wt))

  remoteCommit(s.gh, "main", "r.txt")
  const synced = await s.run("pr_sync")
  assert.match(synced, /Merged origin\/main into thread\/old/)
  assert.ok(existsSync(path.join(s.wt, "r.txt")))

  const republished = await s.run("pr_publish", {})
  assert.ok(republished.includes(`Pull request: ${URL1}`), republished)
  assert.equal(s.gh.head("thread/old"), HEAD(s.wt))

  s.say("mark it ready")
  assert.match(await s.run("pr_ready", { userWords: "mark it ready" }), /ready for review/)
  assert.equal(s.gh.read().prs[0].isDraft, false)

  s.say("please merge it")
  assert.match(await s.run("pr_merge", { userWords: "please merge it" }), /Status: merged/)
  assert.equal(s.gh.read().prs[0].state, "MERGED")

  const mergedTip = HEAD(s.wt)
  const closed = await s.call("thread_close", { key: "old" })
  assert.match(closed, /Status: closed/)
  assert.ok(closed.includes(`merged through ${URL1}`), closed)
  assert.ok(!existsSync(s.wt))
  assert.equal(git(s.w.canonical, "rev-parse", "refs/heads/thread/old"), mergedTip)
})

test("criterion 6: a legacy closed key can be reused without touching its old branch", async (t) => {
  const { w, call } = await setup()
  const old = path.join(w.wtRoot, "old")
  git(w.canonical, "worktree", "add", "-q", "-b", "thread/old", old, "HEAD")
  commitFile(old, "legacy.txt", "legacy")
  const legacyTip = HEAD(old)
  const lead = w.newSession({
    agent: "lead",
    title: "thread: old",
    location: { directory: old },
    metadata: { threadKey: "old", projectID: w.projectID },
    permissions: [],
  })
  w.storage.set(`thread/${w.projectID}/old`, {
    key: "old",
    goal: "legacy",
    sessionID: lead.id,
    worktree: old,
    branch: "thread/old",
    baseCommit: legacyTip,
    status: "closed",
    summary: { decisions: [], filesChanged: [], openQuestions: [] },
    lastSeenMessageID: null,
    updatedAt: Date.now(),
    projectID: w.projectID,
  })
  stubSuffix(t, ["aaaa"])

  const out = await call("thread_create", { key: "old", goal: "again" })
  assert.doesNotMatch(out, /^Refused|^Error/m)
  const record = w.record("old")
  assert.equal(record.branch, "thread/old-aaaa")
  assert.equal(path.basename(record.worktree), "old-aaaa")
  assert.equal(git(record.worktree, "branch", "--show-current"), "thread/old-aaaa")
  assert.equal(git(w.canonical, "rev-parse", "refs/heads/thread/old"), legacyTip)
  assert.ok(existsSync(old))
  assert.equal(git(old, "branch", "--show-current"), "thread/old")
})
