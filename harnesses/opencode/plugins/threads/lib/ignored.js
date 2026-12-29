import { createHash } from "node:crypto"

// Which git-ignored paths may be deleted along with a worktree. An allowlist: anything
// not known to be regenerable is kept.

// Dependency and tool caches: whatever is in them was copied or generated there.
const CACHES = new Set(["node_modules", "Pods", ".dart_tool", ".gradle", ".symlinks", ".venv", ".kotlin", ".cxx", "__pycache__", "DerivedData"])
const OUTPUT = new Set(["build", "ephemeral", ".idea", "coverage", "dist", ".next", "target"])
const FILES = /^(\.flutter-plugins|\.flutter-plugins-dependencies|\.DS_Store|local\.properties|Generated\.xcconfig|flutter_export_environment\.sh|GeneratedPluginRegistrant\..*|.*\.iml|.*\.pyc)$/s
const SECRET = /^\.env(\.(?!example$).*)?$/is
// Listed first and in full when refusing, so the user cannot miss one.
const SENSITIVE = /^(\.env(\.(?!example$).*)?|.*\.(jks|keystore|p8|p12|pem|key)|key\.properties|google-services\.json|GoogleService-Info\.plist)$/is

// `path` as git prints it: a trailing slash means a whole ignored directory.
export function regenerable(path) {
  const isDirectory = path.endsWith("/")
  const parts = path.split("/").filter(Boolean)
  const name = parts.at(-1)
  const dirs = isDirectory ? parts : parts.slice(0, -1)
  if (dirs.some((d) => CACHES.has(d))) return true
  if (SECRET.test(name)) return false
  return dirs.some((d) => OUTPUT.has(d)) || (!isDirectory && FILES.test(name))
}

const sensitive = (path) => SENSITIVE.test(path.split("/").filter(Boolean).at(-1))
// A name with a line break would read as two entries.
export const printable = (path) => (/[\n\r]/.test(path) ? JSON.stringify(path) : path)

// Secrets first and uncapped; then others, whole, while 20 names and 1500 characters allow.
export function listing(paths) {
  const shown = paths.filter(sensitive).map(printable)
  let size = shown.join("\n").length
  for (const name of paths.filter((p) => !sensitive(p)).map(printable)) {
    size += name.length + 1
    if (shown.length >= 20 || size > 1500) break
    shown.push(name)
  }
  const rest = paths.length - shown.length
  return rest ? [...shown, `...and ${rest} more`] : shown
}

export const fingerprint = (paths) => createHash("sha256").update(JSON.stringify([...paths].sort())).digest("hex")
