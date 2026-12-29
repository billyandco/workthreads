// Live state of a thread's session tree, and bounded waiting on it.

export const isBusy = (s) => !s.dead && s.time.busy != null && (s.time.idle == null || s.time.busy > s.time.idle)

// Plugins run inside the server, so this is when the server started.
const STARTED = Date.now() - process.uptime() * 1000

// session.wait is read-only and returns at once unless this server is executing the session.
async function notExecuting(ctx, sessionID) {
  const abort = new AbortController()
  let timer
  try {
    return await Promise.race([
      ctx.session.wait({ sessionID }, { signal: abort.signal }).then(() => true),
      new Promise((resolve) => (timer = setTimeout(resolve, ctx.options?.livenessMs ?? 2000, false))),
    ])
  } catch {
    return false
  } finally {
    clearTimeout(timer)
    abort.abort()
  }
}

export async function tree(ctx, sessionID) {
  const nodes = [await ctx.session.get({ sessionID })]
  for (let i = 0; i < nodes.length; i++) {
    let page = await ctx.session.list({ parentID: nodes[i].id, limit: 100 })
    for (;;) {
      nodes.push(...page.data)
      if (!page.cursor?.next) break
      page = await ctx.session.list({ cursor: page.cursor.next, limit: 100 })
    }
  }
  // A server killed mid-turn leaves time.busy set for good. Only a turn that began
  // before this server started can be such a leftover.
  for (const node of nodes) {
    if (!isBusy(node) || node.time.busy >= STARTED || !(await notExecuting(ctx, node.id))) continue
    const again = await ctx.session.get({ sessionID: node.id })
    node.time = again.time
    node.dead = isBusy(again) && again.time.busy < STARTED
  }
  return nodes
}

// permission.list and form.list only see their own location, so also ask the
// plugin instance loaded where the session runs.
const instances = (globalThis[Symbol.for("opencode-threads.instances")] ??= new Map())

export function register(ctx) {
  instances.set(ctx.location.directory, ctx)
  return () => {
    if (instances.get(ctx.location.directory) === ctx) instances.delete(ctx.location.directory)
  }
}

async function pendingAsks(ctx, nodes) {
  const asks = new Map()
  for (const { id: sessionID, location } of nodes) {
    for (const at of new Set([ctx, instances.get(location?.directory) ?? ctx])) {
      for (const p of await at.permission.list({ sessionID })) {
        asks.set(p.id, `Open session ${sessionID}: permission request, ${p.action}: ${p.resources.join(", ")}`)
      }
      for (const f of await at.session.form.list({ sessionID })) {
        const fields = (f.fields ?? []).map((x) => x.title ?? x.key).join(", ")
        asks.set(f.id, `Open session ${sessionID}: form "${f.title}"${fields ? ` (fields: ${fields})` : ""}`)
      }
    }
  }
  return asks
}

async function observe(ctx, sessionID, sentAt) {
  const nodes = await tree(ctx, sessionID)
  const asks = await pendingAsks(ctx, nodes)
  if (asks.size) return { kind: "waiting", asks: [...asks.values()], ids: [...asks.keys()].sort() }
  const [root, ...descendants] = nodes
  // A child that was created for this turn but has not started yet is still in play.
  const unstarted = (s) => s.time.busy == null && s.time.idle == null && s.time.created >= sentAt
  const settled =
    root.time.idle != null && root.time.idle >= sentAt && !isBusy(root) && !descendants.some((s) => isBusy(s) || unstarted(s))
  if (!nodes.some(isBusy)) {
    const died = nodes.some((s) => s.dead && s.time.busy >= sentAt)
    // Or the server stopped before the prompt ever ran.
    if (died || (!settled && sentAt < STARTED && (await notExecuting(ctx, sessionID)))) {
      return { kind: "settled", outcome: "interrupted", interrupted: true }
    }
  }
  return settled ? { kind: "settled", outcome: root.outcome } : { kind: "running" }
}

// Settled needs two consecutive settled observations, so the gap between a child
// finishing and its parent waking is not read as done.
export async function look(ctx, sessionID, sentAt) {
  let seen = await observe(ctx, sessionID, sentAt)
  if (seen.kind !== "settled") return seen
  await new Promise((resolve) => setTimeout(resolve, ctx.options?.pollIntervalMs ?? 1500))
  seen = await observe(ctx, sessionID, sentAt)
  return seen
}
