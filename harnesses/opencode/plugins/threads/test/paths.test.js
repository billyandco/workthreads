import test from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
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

test("sameFolder compares Windows path forms, case and symlinked folders", () => {
  assert.equal(typeof gitlib.sameFolder, "function")
  assert.equal(gitlib.sameFolder("C:\\Users\\x\\repo\\", "c:/users/x/repo"), true)
  assert.equal(gitlib.sameFolder("C:\\Users\\x\\repo", "C:\\Users\\x\\other"), false)
  if (process.platform !== "win32") {
    assert.equal(gitlib.sameFolder("/a/B", "/a/b"), false)
    assert.equal(gitlib.sameFolder("/a/b", "/a/b"), true)
  }
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "same-folder-")))
  const one = path.join(root, "one")
  const two = path.join(root, "two")
  const link = path.join(root, "link")
  mkdirSync(one)
  mkdirSync(two)
  symlinkSync(one, link, process.platform === "win32" ? "junction" : "dir")
  assert.equal(gitlib.sameFolder(link, one), true)
  assert.equal(gitlib.sameFolder(one, link), true)
  assert.equal(gitlib.sameFolder(one, two), false)
})
