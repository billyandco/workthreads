import { execFile } from "node:child_process"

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
