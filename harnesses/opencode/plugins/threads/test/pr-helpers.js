// Shared by the pull request tests: a thread whose origin is a bare repository behind a fake gh.
import assert from "node:assert/strict"
import path from "node:path"
import { setup, github, git, commitFile, tmp } from "./helpers.js"

export const TOOLS = ["pr_publish", "pr_sync", "pr_ready", "pr_merge"]
export const PR = { title: "T", body: "B" }
export const URL1 = "https://github.com/o/r/pull/1"

// A thread with a GitHub origin; `run` calls a tool as the thread's lead, `say` is the user typing there.
// `said: false` for tests that use thread_send, which first reports unseen direct activity.
export async function thread({ work = true, said = true } = {}) {
  const s = await setup()
  const gh = github(s.w)
  await s.call("thread_create", { key: "a", goal: "g" })
  const lead = s.w.session("a")
  const wt = s.w.record("a").worktree
  const branch = s.w.record("a").branch
  const run = async (name, input = {}, sessionID = lead.id) => {
    assert.ok(s.tools[name], `tool ${name} is not registered`)
    return (await s.tools[name].execute(input, { signal: new AbortController().signal, sessionID, agent: "lead" })).content
  }
  const type = (text) => s.w.msg(lead, { type: "user", text })
  // Typed once the lead's previous turn has ended.
  const say = (text) => (s.w.msg(lead, { type: "idle", outcome: "succeeded" }), type(text))
  if (said) say("do the work")
  if (work) commitFile(wt, "n.txt", "n")
  return { ...s, gh, lead, wt, branch, run, say, type, publish: (input = PR) => run("pr_publish", input), ready: () => (say("mark it ready"), run("pr_ready", { userWords: "ready" })), pr: () => s.w.record("a").pr }
}
// Published, and the user has since asked to merge.
export async function asked(words = "please merge it") {
  const s = await thread()
  await s.publish()
  await s.ready()
  s.say(words)
  s.merge = (userWords = words) => s.run("pr_merge", { userWords })
  return s
}
export const tip = (dir) => git(dir, "rev-parse", "HEAD")
// A commit on a branch of the bare origin that no local repository has.
export function remoteCommit(gh, branch, name, body = name, from = branch) {
  const clone = path.join(tmp(), "clone")
  git(tmp(), "clone", "-q", gh.bare, clone)
  git(clone, "config", "user.email", "o@example.invalid")
  git(clone, "config", "user.name", "o")
  git(clone, "switch", "-q", from)
  commitFile(clone, name, body)
  git(clone, "push", "-q", "origin", `HEAD:refs/heads/${branch}`)
}
export const unmerged = (s, out, pattern) => {
  assert.match(out, pattern)
  assert.match(out, /^Refused:/m)
  assert.equal(s.gh.ran("merge").length, 0, out)
}
