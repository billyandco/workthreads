import test from "node:test"
import assert from "node:assert/strict"
import * as gitlib from "../lib/git.js"

test("Windows path forms from git and Node compare equal", () => {
  assert.equal(typeof gitlib.samePath, "function")
  assert.equal(gitlib.samePath("C:\\Users\\x\\repo", "C:/Users/x/repo"), true)
  assert.equal(gitlib.samePath("C:\\Users\\x\\repo\\", "c:/users/x/repo"), true)
  assert.equal(gitlib.samePath("C:\\Users\\x\\repo", "C:\\Users\\x\\other"), false)
})

test("path comparison is case-sensitive only off Windows", () => {
  assert.equal(typeof gitlib.samePath, "function")
  assert.equal(gitlib.samePath("/a/b", "/a/b"), true)
  // Windows path keys fold case while POSIX paths stay exact.
  assert.equal(gitlib.samePath("/a/B", "/a/b"), process.platform === "win32")
})
