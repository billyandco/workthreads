import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const script = path.join(import.meta.dirname, "../scripts/version.mjs")
const FILES = ["package.json", "harnesses/opencode/plugins/threads/package.json"]

// A repository whose main branch is at `version`, with a branch checked out.
function repo(version = "1.2.3") {
  const cwd = mkdtempSync(path.join(tmpdir(), "version-"))
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, stdio: "pipe" })
  const set = (v, files = FILES) => {
    for (const f of files) {
      mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true })
      writeFileSync(path.join(cwd, f), `{\n  "name": "x",\n  "version": "${v}"\n}\n`)
    }
  }
  set(version)
  git("init", "-qb", "main")
  git("add", "-A")
  git("commit", "-qm", "base")
  git("switch", "-qc", "change")
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" })
  const versions = () => FILES.map((f) => JSON.parse(readFileSync(path.join(cwd, f), "utf8")).version)
  return { set, run, versions }
}

for (const [level, version] of [["major", "2.0.0"], ["minor", "1.3.0"], ["patch", "1.2.4"]]) {
  test(`bump ${level} updates every file and passes the check`, () => {
    const r = repo()
    assert.equal(r.run("bump", level).status, 0)
    assert.deepEqual(r.versions(), [version, version])
    const { status, stdout } = r.run("check", "main")
    assert.equal(status, 0)
    assert.equal(stdout.trim(), `1.2.3 -> ${version} (${level})`)
  })
}

for (const [name, version] of [["unchanged", "1.2.3"], ["lower", "1.2.2"], ["skipping a step", "1.2.5"], ["not reset", "1.3.3"]]) {
  test(`check refuses a version that is ${name}`, () => {
    const r = repo()
    r.set(version)
    const { status, stderr } = r.run("check", "main")
    assert.equal(status, 1)
    assert.match(stderr, /1\.2\.4 \(patch\)/)
  })
}

test("check refuses files that disagree", () => {
  const r = repo()
  r.set("1.2.4", FILES.slice(0, 1))
  assert.match(r.run("check", "main").stderr, /Use the bump command/)
})

test("an unknown level or base is an error and changes nothing", () => {
  const r = repo()
  assert.equal(r.run("bump", "huge").status, 1)
  assert.equal(r.run("check", "nope").status, 1)
  assert.deepEqual(r.versions(), ["1.2.3", "1.2.3"])
})

test("the files in this repository agree", () => {
  const [a, b] = FILES.map((f) => JSON.parse(readFileSync(path.join(import.meta.dirname, "..", f), "utf8")).version)
  assert.equal(a, b)
})
