import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import path from "node:path"

test("git checks text files out with LF on every platform", () => {
  const root = path.join(import.meta.dirname, "..")
  const files = [
    "package.json",
    "harnesses/opencode/install.mjs",
    "harnesses/opencode/agents/lead.md",
    "harnesses/opencode/plugins/threads/index.js",
  ]
  const { stdout, status } = spawnSync("git", ["check-attr", "eol", "--", ...files], { cwd: root, encoding: "utf8" })
  assert.equal(status, 0)
  const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  for (const file of files) {
    assert.ok(lines.some((line) => line.includes(`${file}: eol: lf`)), file)
  }
})
