#!/usr/bin/env node
// Usage: node scripts/version.mjs bump <major|minor|patch>
//        node scripts/version.mjs check <base ref>
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"

// Every file that carries the version. The first one is the source of truth.
const FILES = ["package.json", "harnesses/opencode/plugins/threads/package.json"]
const LEVELS = ["major", "minor", "patch"]

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
const fail = (message) => {
  console.error(`Error: ${message}`)
  process.exit(1)
}
const versionIn = (text, where) => {
  const { version } = JSON.parse(text)
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`${where} has version "${version}"; expected x.y.z`)
  return version
}
function next(version, level) {
  const [major, minor, patch] = version.split(".").map(Number)
  return { major: `${major + 1}.0.0`, minor: `${major}.${minor + 1}.0`, patch: `${major}.${minor}.${patch + 1}` }[level]
}

const [command, argument] = process.argv.slice(2)
const current = versionIn(readFileSync(FILES[0], "utf8"), FILES[0])

if (command === "bump" && LEVELS.includes(argument)) {
  const version = next(current, argument)
  for (const file of FILES) {
    const text = readFileSync(file, "utf8")
    writeFileSync(file, text.replace(/("version":\s*")[^"]*"/, `$1${version}"`))
  }
  console.log(`${current} -> ${version}`)
} else if (command === "check" && argument) {
  for (const file of FILES) {
    const version = versionIn(readFileSync(file, "utf8"), file)
    if (version !== current) fail(`${file} says ${version} but ${FILES[0]} says ${current}. Use the bump command.`)
  }
  // The tip of the base branch, so a version another pull request already took is caught.
  let before
  try {
    before = versionIn(git("show", `${argument}:${FILES[0]}`), argument)
  } catch (error) {
    fail(`could not read ${FILES[0]} at ${argument}: ${error.stderr?.trim() || error.message}`)
  }
  const level = LEVELS.find((l) => next(before, l) === current)
  if (!level) {
    const allowed = LEVELS.map((l) => `${next(before, l)} (${l})`).join(", ")
    fail(`version is ${current}, and ${argument} is at ${before}. It must be one of: ${allowed}. See .claude/skills/bump-version/SKILL.md`)
  }
  console.log(`${before} -> ${current} (${level})`)
} else {
  fail("usage: version.mjs bump <major|minor|patch> | check <base ref>")
}
