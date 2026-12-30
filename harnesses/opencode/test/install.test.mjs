import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const script = path.join(import.meta.dirname, "../install.mjs")
const forward = (p) => p.replaceAll("\\", "/")
function sandbox(files = {}, { backslashes = false } = {}) {
  const home = backslashes && process.platform !== "win32" ? path.join(mkdtempSync(path.join(tmpdir(), "install-")), "C:\\Users\\x") : mkdtempSync(path.join(tmpdir(), "install-"))
  const config = path.join(home, ".config/opencode")
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(config, name)), { recursive: true })
    writeFileSync(path.join(config, name), text)
  }
  const { XDG_CONFIG_HOME, XDG_DATA_HOME, ...env } = process.env
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { env: { ...env, HOME: home, USERPROFILE: home }, encoding: "utf8" })
  const read = (name) => readFileSync(path.join(config, name), "utf8")
  const backups = () => readdirSync(config).filter((f) => f.startsWith("backup-"))
  return { home, config, run, read, backups }
}

test("fresh install fills every placeholder", () => {
  const s = sandbox()
  assert.equal(s.run("--model", "acme/m1").status, 0)
  for (const f of readdirSync(path.join(s.config, "agents"))) {
    assert.doesNotMatch(s.read(`agents/${f}`), /\{\{/, f)
    assert.match(s.read(`agents/${f}`), /^model: acme\/m1(#\w+)?$/m, f)
  }
  assert.ok(s.read("agents/scout.md").includes(`"${forward(s.config)}/skills/*"`))
  assert.ok(existsSync(path.join(s.config, "plugins/threads/index.js")))
  const settings = JSON.parse(s.read("opencode.json"))
  assert.equal(settings.default_agent, "orchestrator")
  assert.deepEqual(settings.instructions, [`${forward(s.config)}/lessons.md`])
  for (const action of ["escalate", "pr_publish", "pr_sync", "pr_ready", "pr_merge"]) {
    assert.ok(settings.permissions.some((p) => p.action === action && p.resource === "*" && p.effect === "deny"), action)
  }
  assert.ok(existsSync(path.join(s.config, "plugins/threads/lib/pr.js")))
  assert.equal(s.backups().length, 0)
})

test("Windows paths are written with forward slashes in JSON and agent frontmatter", () => {
  const s = sandbox({}, { backslashes: true })
  const r = s.run("--model", "acme/m1")
  assert.equal(r.status, 0, r.stderr)
  const settings = JSON.parse(s.read("opencode.json"))
  assert.deepEqual(settings.instructions, [`${forward(s.config)}/lessons.md`])
  assert.ok(s.read("agents/scout.md").includes(`resource: "${forward(s.config)}/skills/*"`))
  assert.ok(s.read("agents/checker.md").includes(`resource: "${forward(s.config)}/skills/*"`))
  assert.ok(!s.read("agents/scout.md").includes("\\"))
})

test("existing settings and unrelated files are kept, replaced ones are backed up", () => {
  const mine = { model: "x/y", instructions: ["a.md"], agents: { explore: { model: "q/r" }, mine: {} }, permissions: [{ action: "shell", resource: "rm *", effect: "deny" }] }
  const s = sandbox({ "opencode.json": JSON.stringify(mine), "agents/lead.md": "old lead", "agents/mine.md": "mine", "lessons.md": "my lessons" })
  assert.equal(s.run().status, 0)
  const now = JSON.parse(s.read("opencode.json"))
  assert.equal(now.model, "x/y")
  assert.deepEqual(now.agents.explore, { model: "q/r", disabled: true })
  assert.deepEqual(now.agents.mine, {})
  assert.deepEqual(now.permissions[0], mine.permissions[0])
  assert.equal(s.read("agents/mine.md"), "mine")
  assert.equal(s.read("lessons.md"), "my lessons")
  const [b] = s.backups()
  assert.equal(s.read(`${b}/agents/lead.md`), "old lead")
  assert.deepEqual(JSON.parse(s.read(`${b}/opencode.json`)), mine)
})

test("a second install changes no settings", () => {
  const s = sandbox()
  s.run()
  const first = s.read("opencode.json")
  assert.equal(s.run().status, 0)
  assert.equal(s.read("opencode.json"), first)
})

test("--keep-default-agent leaves the default agent alone", () => {
  const s = sandbox({ "opencode.json": '{"default_agent":"build"}' })
  s.run("--keep-default-agent")
  assert.equal(JSON.parse(s.read("opencode.json")).default_agent, "build")
})

for (const [name, files, args] of [
  ["--dry-run", { "agents/lead.md": "old" }, ["--dry-run"]],
  ["invalid opencode.json", { "opencode.json": "{ // comment\n}", "agents/lead.md": "old" }, []],
  ["a bad model name", { "agents/lead.md": "old" }, ["--model", "nope"]],
]) {
  test(`${name} writes nothing`, () => {
    const s = sandbox(files)
    const { status } = s.run(...args)
    assert.equal(status, name === "--dry-run" ? 0 : 1)
    assert.equal(s.read("agents/lead.md"), "old")
    assert.ok(!existsSync(path.join(s.config, "plugins")))
    assert.equal(s.backups().length, 0)
  })
}

test("opencode.jsonc is left alone and no opencode.json is created", () => {
  const s = sandbox({ "opencode.jsonc": "{ /* mine */ }" })
  assert.match(s.run().stdout, /opencode\.jsonc/)
  assert.equal(s.read("opencode.jsonc"), "{ /* mine */ }")
  assert.ok(!existsSync(path.join(s.config, "opencode.json")))
})
