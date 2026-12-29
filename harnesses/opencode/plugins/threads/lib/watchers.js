// One background watcher per thread and kind across all plugin instances in the server.
// State lives on globalThis so a reloaded module still sees it.
const watchers = (globalThis[Symbol.for("opencode-threads.watchers")] ??= new Map())
const hosts = (globalThis[Symbol.for("opencode-threads.hosts")] ??= new Set())

// `run(key, promptID, signal, kind)` watches one turn or escalation; `resume()` starts all pending ones.
export function createHost({ projectID, run, resume }) {
  const host = {
    projectID,
    disposed: false,
    resume,
    start({ key, promptID, caller, kind }) {
      if (!caller) return
      const successor = () => [...hosts].find((h) => h.projectID === projectID)
      if (host.disposed) return successor()?.start({ key, promptID, caller, kind })
      // Keyed by kind, so a turn and an escalation do not abort each other.
      const id = `${projectID}/${key}${kind ? `#${kind}` : ""}`
      const current = watchers.get(id)
      if (current?.promptID === promptID) return
      current?.abort.abort()
      const entry = { host, projectID, promptID, abort: new AbortController() }
      watchers.set(id, entry)
      run(key, promptID, entry.abort.signal, kind)
        .catch((error) => console.error(`[threads] watcher for ${key} failed: ${error.message}`))
        .finally(() => watchers.get(id) === entry && watchers.delete(id))
    },
    stop(key) {
      for (const id of [`${projectID}/${key}`, `${projectID}/${key}#escalation`]) {
        watchers.get(id)?.abort.abort()
        watchers.delete(id)
      }
    },
    // Hand this instance's watchers to another one, whichever order a reload runs in.
    dispose() {
      host.disposed = true
      hosts.delete(host)
      for (const [id, entry] of watchers) {
        if (entry.host !== host) continue
        entry.abort.abort()
        watchers.delete(id)
      }
      const next = [...hosts].find((h) => h.projectID === projectID)
      next?.resume().catch((error) => console.error(`[threads] could not resume watching: ${error.message}`))
    },
  }
  hosts.add(host)
  return host
}

// Waiting that never keeps the process alive by itself.
export const rest = (ms, signal) =>
  new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    timer.unref?.()
    signal.addEventListener("abort", done)
  })
