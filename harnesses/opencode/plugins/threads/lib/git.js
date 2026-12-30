import { execFile } from "node:child_process"
import { realpathSync } from "node:fs"
import path from "node:path"

// Argument arrays only; never a shell.
export const git = (cwd, ...args) => gitRaw(cwd, ...args).then((out) => out.trim())

// Untrimmed, for porcelain output where a leading space is significant.
export function gitRaw(cwd, ...args) {
  return new Promise((resolve, reject) => {
    execFile("git", ["-C", cwd, ...args], { maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(new Error(stderr.trim() || error.message), { code: error.code }))
      else resolve(stdout)
    })
  })
}

export const succeeds = (cwd, ...args) => git(cwd, ...args).then(() => true, () => false)

export async function resolveCommit(cwd, ref) {
  if (typeof ref !== "string" || !ref || ref.startsWith("-")) return undefined
  return git(cwd, "rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`).catch(() => undefined)
}

// Exit code 1 means "not an ancestor"; anything else is a real error.
export const isAncestor = (cwd, commit, of) =>
  git(cwd, "merge-base", "--is-ancestor", commit, of).then(
    () => true,
    (error) => {
      if (error.code === 1) return false
      throw error
    },
  )

// For git and gh calls that may reach the network: they never prompt and never hang.
export function run(file, args, { cwd, input, timeout = 60_000 } = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" }
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { cwd, env, timeout, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout)
      const why = error.killed ? "timed out" : stderr.trim() || error.message
      reject(Object.assign(new Error(why), { code: error.code, killed: error.killed, stdout }))
    })
    // A command that exits without reading its input must not crash the server.
    child.stdin.on("error", () => {})
    child.stdin.end(input)
  })
}

const WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\)/
const trimEnd = (p) => (p.length > 1 ? p.replace(/[\\/]+$/, "") : p)

export function pathKey(p) {
  const windows = process.platform === "win32" || WINDOWS_ABSOLUTE.test(p)
  if (!windows) return p
  const normal = WINDOWS_ABSOLUTE.test(p) ? path.win32.normalize(p) : path.resolve(p)
  return trimEnd(normal.replace(/^\\\\\?\\/, "")).toLowerCase()
}

export const samePath = (a, b) => pathKey(a) === pathKey(b)

const realPath = (p) => {
  try {
    return process.platform === "win32" ? realpathSync.native(p) : realpathSync(p)
  } catch {
    return p
  }
}

export const sameFolder = (a, b) => samePath(realPath(a), realPath(b))
