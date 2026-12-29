import test from "node:test"
import assert from "node:assert/strict"
import { parseReport } from "../lib/report.js"

test("plain report", () => {
  const r = parseReport("Status: done\nResult: ok\nDecisions: use x\nFiles changed: a.js\nOpen questions: none")
  assert.deepEqual(r, { status: "done", decisions: ["use x"], filesChanged: ["a.js"], openQuestions: [] })
})

test("markdown bold, headings and multi-line lists", () => {
  const r = parseReport([
    "Intro.", "", "**Status:** Waiting", "**Result**: half", "- **Evidence:** log", "  line two", "### Branch: thread/a",
    "**Decisions:**", "- one", "* two", "", "1. three", "**Files changed:**", "- `a.js`", "  - b.js", "## Open questions", "- which db?",
  ].join("\n"))
  assert.equal(r.status, "waiting")
  assert.deepEqual(r.decisions, ["one", "two", "three"])
  assert.deepEqual(r.filesChanged, ["a.js", "b.js"])
  assert.deepEqual(r.openQuestions, ["which db?"])
})

test("no or unusable status", () => {
  for (const text of ["", undefined, null, "all good", "Status: maybe", "the status: done-ish here", "Status: done | waiting | failed"]) {
    assert.equal(parseReport(text).status, undefined, String(text))
  }
})

test("failed, and trailing prose does not enter lists", () => {
  const r = parseReport("**Status**: failed\nOpen questions:\n- q\n\nLet me know.")
  assert.equal(r.status, "failed")
  assert.deepEqual(r.openQuestions, ["q"])
})
