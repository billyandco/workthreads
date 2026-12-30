import test from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { mkdirSync } from "node:fs"
import { parseReport } from "../lib/report.js"
import { setup, world, repo, github, turn, git, commitFile, tmp, pathWithOnlyGit, REPORT } from "./helpers.js"
import { URL1, thread, asked, remoteCommit } from "./pr-helpers.js"

test("a finished turn with work outside a pull request says so", async () => {
  const note = /not in a pull request/
  const s = await thread({ work: false, said: false })
  let n = 0
  const work = (publish, report = REPORT) => {
    s.w.behavior = async (x) => {
      commitFile(s.wt, `w${++n}.txt`, "w")
      if (publish) await s.publish()
      s.w.finish(x, report)
    }
    return turn(s.w, s.call, "a")
  }
  s.w.behavior = async (x) => s.w.finish(x, REPORT)
  assert.doesNotMatch(await turn(s.w, s.call, "a"), note, "no commits")
  assert.match(await work(false), note)
  assert.doesNotMatch(await work(true), note, "covered")
  assert.match(await work(false), note, "newer than the pull request")
  assert.doesNotMatch(await work(false, REPORT.replace("done", "waiting")), note)
  git(s.w.canonical, "config", "threads.pullRequest", "off")
  assert.doesNotMatch(await work(false), note)
  git(s.w.canonical, "config", "--unset", "threads.pullRequest")
  git(s.w.canonical, "remote", "remove", "origin")
  assert.doesNotMatch(await work(false), note)
  assert.equal(s.gh.ran("create").length, 1)
})

test("the prompt sent to a thread carries the pull request rules for its mode", async () => {
  const s = await thread({ said: false })
  await turn(s.w, s.call, "a")
  let { text } = s.w.prompts.at(-1)
  assert.match(text, /Never push or merge with git; use the pr_ tools/)
  assert.match(text, /call `pr_publish` before reporting done.*report done anyway/s)
  assert.match(text, /Call `pr_ready` or `pr_merge` only when the user asks/)
  assert.match(text, /\nBranch:\nPull request:\n/)
  git(s.w.canonical, "config", "threads.pullRequest", "off")
  await turn(s.w, s.call, "a")
  text = s.w.prompts.at(-1).text
  assert.match(text, /Do not open a pull request unless the user asks/)
  assert.doesNotMatch(text, /before reporting done/)
  assert.match(text, /Call `pr_ready` or `pr_merge` only/)
  await turn(s.w, s.call, "main-readonly", "q")
  assert.doesNotMatch(s.w.prompts.at(-1).text, /pr_|Pull request/)
  assert.deepEqual(parseReport("Status: done\nDecisions:\n- a\nPull request: none").decisions, ["a"])
})

test("closing after a squash merge reports it merged through the pull request", async () => {
  const s = await asked()
  git(s.w.canonical, "config", "threads.mergeMethod", "squash")
  await s.merge()
  const out = await s.call("thread_close", { key: "a" })
  assert.ok(out.includes(`merged through ${URL1}`), out)
  assert.doesNotMatch(out, /not merged/)
})

test("closing with an open pull request says it stays open", async () => {
  const s = await thread()
  await s.publish()
  const out = await s.call("thread_close", { key: "a" })
  assert.ok(out.includes(`${URL1} stays open`), out)
  assert.match(out, /not merged/)
})

// Set up for pull requests before the first thread starts.
async function fresh(prepare, canonical = repo()) {
  const w = world({ canonical })
  const gh = github(w)
  await prepare?.(w, gh)
  const t = await w.instance()
  return { w, gh, ...t, create: () => t.call("thread_create", { key: "a", goal: "g" }) }
}
const nothingLeft = (s) => {
  assert.equal(s.w.record("a"), undefined)
  assert.equal(s.w.creates.length, 0)
  assert.equal(git(s.w.canonical, "worktree", "list").split("\n").length, 1)
  assert.equal(git(s.w.canonical, "branch", "--list", "thread/*"), "")
}

test("thread_create refuses a project that cannot take pull requests, leaving nothing behind", async () => {
  const PATH = process.env.PATH
  for (const [prepare, patterns] of [
    [(w) => git(w.canonical, "remote", "remove", "origin"), [/no `origin` remote/, /gh repo create \S+ --private --source \. --push/, /git remote add origin <url>/, /git push -u origin HEAD/]],
    [(w) => git(w.canonical, "remote", "set-url", "origin", "https://user:s3cret@example.com/o/r.git"), [/https:\/\/example\.com\/o\/r\.git/]],
    [(w, gh) => gh.set({ error: { code: 4, message: "please run:  gh auth login" } }), [/not logged in/, /gh auth login/]],
    [(w, gh) => gh.set({ repo: { defaultBranchRef: { name: "" } } }), [/no default branch/, /git push -u origin HEAD/]],
    [() => { process.env.PATH = pathWithOnlyGit() }, [/gh is not installed/, /https:\/\/cli\.github\.com/, /gh auth login/]],
  ]) {
    const s = await fresh(prepare)
    const out = await s.create()
    process.env.PATH = PATH
    assert.match(out, /^Refused:/)
    for (const p of [...patterns, /git config threads\.pullRequest off/, /user (must|has to) choose/i]) assert.match(out, p)
    assert.doesNotMatch(out, /s3cret|user:/)
    nothingLeft(s)
  }
})

test("the folder name in the suggested command is shell-quoted", async () => {
  const dir = path.join(tmp(), "my proj's")
  mkdirSync(dir)
  git(dir, "init", "-q", "-b", "main")
  git(dir, "config", "user.email", "t@example.invalid")
  git(dir, "config", "user.name", "t")
  commitFile(dir, "a.txt", "a")
  const w = world({ canonical: dir })
  const t = await w.instance()
  assert.ok((await t.call("thread_create", { key: "a", goal: "g" })).includes(`gh repo create 'my proj'\\''s' --private`))
})

test("being offline does not stop a thread from being created", async () => {
  for (const message of ["error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com", "Post \"https://api.github.com/graphql\": dial tcp: lookup api.github.com: no such host"]) {
    const s = await fresh((w, gh) => gh.set({ error: { code: 1, message } }))
    const out = await s.create()
    assert.match(out, /^Warning:.*pull request/m)
    assert.ok(s.w.record("a").worktree)
  }
})

test("with pull requests off, creating never calls gh", async () => {
  const s = await fresh((w) => git(w.canonical, "config", "threads.pullRequest", "off"))
  await s.create()
  assert.ok(s.w.record("a"))
  assert.equal(s.gh.calls().length, 0)
})

test("the setup check blocks neither main-readonly nor existing threads", async () => {
  const s = await fresh()
  await s.create()
  git(s.w.canonical, "remote", "remove", "origin")
  assert.match(await turn(s.w, s.call, "a"), /Status: done/)
  assert.match(await turn(s.w, s.call, "main-readonly", "q"), /Status: done/)
})

test("a thread's shell cannot go around the pull request tools", async () => {
  const s = await thread()
  const denied = s.w.creates.at(-1).permissions.filter((p) => p.action === "shell" && p.effect === "deny").map((p) => p.resource)
  for (const rule of ["gh pr create *", "gh pr merge *", "gh pr ready *"]) assert.ok(denied.includes(rule), rule)
})

test("creating a thread warns about local commits its pull request would publish", async () => {
  const s = await setup()
  github(s.w)
  assert.doesNotMatch(await s.call("thread_create", { key: "a", goal: "g" }), /not on GitHub/)
  commitFile(s.w.canonical, "local.txt", "x")
  assert.match(await s.call("thread_create", { key: "b", goal: "g" }), /^Warning: 1 commit .*not on GitHub.*pull request/m)
})

test("closing tells what happened on GitHub, not what the thread last saw", async () => {
  const cases = [
    [{ state: "MERGED" }, /was merged through/, /not merged|stays open/],
    [{ state: "CLOSED" }, /closed without merging/, /stays open/],
  ]
  for (const [patch, yes, no] of cases) {
    const s = await thread()
    await s.publish()
    s.gh.pr(1, { ...patch, headRefOid: git(s.wt, "rev-parse", "HEAD") })
    const out = await s.call("thread_close", { key: "a" })
    assert.match(out, yes)
    assert.doesNotMatch(out, no)
  }
  const later = await thread()
  await later.publish()
  later.gh.pr(1, { state: "MERGED", headRefOid: git(later.wt, "rev-parse", "HEAD") })
  commitFile(later.wt, "m.txt", "m")
  assert.match(await later.call("thread_close", { key: "a" }), /1 commit .*not in/)
  const offline = await thread()
  await offline.publish()
  offline.gh.set({ error: { message: "error connecting to api.github.com", code: 1 } })
  const out = await offline.call("thread_close", { key: "a" })
  assert.match(out, /Status: closed/)
  assert.match(out, /could not check/i)
})

test("an SSH host alias in the origin URL is resolved", async () => {
  for (const url of ["git@github-work:o/r.git", "github-work:o/r", "ssh://git@github-work/o/r.git"]) {
    const { create } = await fresh((w) => git(w.canonical, "remote", "set-url", "origin", url))
    const out = await create()
    assert.doesNotMatch(out, /Refused|Warning/, url)
  }
})

test("a Windows drive path is not treated as an SSH host", async () => {
  for (const origin of ["C:\\Users\\x\\repo", "C:/Users/x/repo"]) {
    const { create } = await fresh((w, gh) => {
      git(w.canonical, "remote", "set-url", "origin", origin)
      gh.set({ bare: origin })
    })
    const out = await create()
    assert.doesNotMatch(out, /Refused|Warning/, origin)
  }
})

test("closing counts local work even when the merged version was never fetched", async () => {
  const s = await thread()
  await s.publish()
  remoteCommit(s.gh, "thread/a", "theirs.txt")
  git(s.gh.bare, "update-ref", "refs/pull/1/head", "refs/heads/thread/a")
  s.gh.pr(1, { state: "MERGED", headRefOid: s.gh.head("thread/a") })
  commitFile(s.wt, "m.txt", "m")
  assert.match(await s.call("thread_close", { key: "a" }), /1 commit .*not in/)
  const lost = await thread()
  await lost.publish()
  lost.gh.pr(1, { state: "MERGED", headRefOid: "1".repeat(40) })
  assert.match(await lost.call("thread_close", { key: "a" }), /could not compare/i)
})
