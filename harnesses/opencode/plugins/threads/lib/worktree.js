// What removing a worktree would lose that a clean `git status` does not show.
import { lstatSync, readdirSync, readlinkSync, existsSync } from "node:fs"
import path from "node:path"
import { git, gitRaw, succeeds } from "./git.js"

const OPERATIONS = {
  MERGE_HEAD: "merge",
  "rebase-merge": "rebase",
  "rebase-apply": "rebase",
  CHERRY_PICK_HEAD: "cherry-pick",
  REVERT_HEAD: "revert",
  // Left over between the commits of a multi-commit pick or revert.
  sequencer: "cherry-pick or revert",
  BISECT_LOG: "bisect",
}

export async function inProgress(worktree) {
  const names = Object.keys(OPERATIONS)
  const paths = (await git(worktree, "rev-parse", ...names.flatMap((n) => ["--git-path", n]))).split("\n")
  const found = names.find((_, i) => existsSync(path.resolve(worktree, paths[i])))
  return found && OPERATIONS[found]
}

const stat = (file) => {
  try {
    return lstatSync(file)
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return
    throw error
  }
}

const records = async (worktree, ...args) => (await gitRaw(worktree, ...args, "-z")).split("\0").filter(Boolean)

async function index(worktree) {
  return (await records(worktree, "ls-files", "-s")).map((line) => {
    const tab = line.indexOf("\t")
    const [mode, sha] = line.slice(0, tab).split(" ")
    return { mode, sha, file: line.slice(tab + 1) }
  })
}

// git removes an uninitialised submodule directory along with whatever was put in it.
export async function strayGitlinks(worktree) {
  const found = []
  for (const { mode, file } of await index(worktree)) {
    const directory = path.join(worktree, file)
    if (mode !== "160000" || !stat(directory)) continue
    if (stat(directory).isDirectory() && !readdirSync(directory).length) continue
    // A real repository here makes git itself refuse the removal.
    if (!(await succeeds(worktree, "rev-parse", "--resolve-git-dir", path.join(directory, ".git")))) found.push(file)
  }
  return found
}

// Edits to skip-worktree and assume-unchanged files, which `status` never reports.
export async function hiddenEdits(worktree) {
  // "S" is skip-worktree; a lowercase tag is assume-unchanged.
  const flagged = new Set(
    (await records(worktree, "ls-files", "-v")).filter((l) => /^(S|[a-z]) /.test(l)).map((l) => l.slice(2)),
  )
  if (!flagged.size) return []
  const changed = []
  const regular = []
  for (const entry of await index(worktree)) {
    if (!flagged.has(entry.file) || entry.mode === "160000") continue
    const file = path.join(worktree, entry.file)
    const found = stat(file)
    // Absent is normal in a sparse checkout, and there is nothing to lose.
    if (!found) continue
    if (entry.mode === "120000") {
      if (!found.isSymbolicLink() || readlinkSync(file) !== (await gitRaw(worktree, "cat-file", "blob", entry.sha))) {
        changed.push(entry.file)
      }
    } else if (found.isFile()) regular.push(entry)
    else changed.push(entry.file)
  }
  // hash-object applies the same line-ending and filter conversion as `git add`.
  for (let i = 0; i < regular.length; i += 500) {
    const batch = regular.slice(i, i + 500)
    const hashes = (await git(worktree, "hash-object", "--", ...batch.map((e) => e.file))).split("\n")
    changed.push(...batch.filter((e, n) => e.sha !== hashes[n]).map((e) => e.file))
  }
  return changed
}

// Commits this worktree's HEAD visited that no ref reaches; the reflog dies with the worktree.
export async function orphans(canonical, worktree) {
  const visited = [...new Set((await git(worktree, "log", "-g", "-n", "5000", "--format=%H", "HEAD")).split("\n"))]
    .filter(Boolean)
  if (!visited.length) return []
  const unreached = new Set((await git(canonical, "rev-list", ...visited, "--not", "--glob=refs/*", "HEAD")).split("\n"))
  const lost = visited.filter((hash) => unreached.has(hash))
  if (!lost.length) return []
  const shown = await git(canonical, "log", "--no-walk=unsorted", "--format=%h %s", ...lost.slice(0, 5))
  return [
    "Commits from this worktree that no branch or tag reaches:",
    ...shown.split("\n").map((line) => line.slice(0, 120)),
    ...(lost.length > 5 ? [`...and ${lost.length - 5} more`] : []),
    "Recover one with `git branch <name> <hash>` before git prunes it.",
  ]
}
