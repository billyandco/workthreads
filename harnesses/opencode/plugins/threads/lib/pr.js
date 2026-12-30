// Publishing a thread's branch as a GitHub pull request, and merging it when the user asks.
import path from "node:path"
import { git, run, succeeds, resolveCommit } from "./git.js"
import { inProgress } from "./worktree.js"
import { printable } from "./ignored.js"

const ORIGINAL = "## The user's original message\n"
const CONTRACT = "## Report contract\n"
const SECRET = /^(\.env(\..*)?|.*\.(env|pem|key|p12|pfx|jks|keystore)|key\.properties|id_(rsa|dsa|ecdsa|ed25519)(_sk)?|\.envrc|\.npmrc|[._]netrc|\.pypirc|credentials\.json|.*service-?account.*\.json)$/is
const TEMPLATE = /^(\.env\.(.*\.)?(example|sample|template)|(example|sample|template)\.env)$/is
const OFFLINE = /error connecting to|could not resolve host|no such host|dial tcp|connection (refused|reset|timed out)|network is (unreachable|down)|i\/o timeout|TLS handshake|timed out|HTTP 5\d\d/i
const AUTH = /gh auth login|HTTP 401|bad credentials/i
const METHODS = { merge: "mergeCommitAllowed", squash: "squashMergeAllowed", rebase: "rebaseMergeAllowed" }

const TWICE = "one message of the user cannot both mark a draft ready and merge it. Tell them where it stands, and ask."

// Credentials in a URL must never reach a tool's output.
const scrub = (text) => text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s'"]*@/gi, "$1")
const quote = (word) => (/^[\w.-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)
const normal = (text) => text.replace(/\s+/g, " ").trim().toLowerCase()
const given = (value) => typeof value === "string" && !!value.trim()

const secret = (file) => {
  const name = file.split("/").at(-1)
  return SECRET.test(name) && !TEMPLATE.test(name)
}

// In a prompt this plugin composed, only the quoted message is the user's.
function userText(message, record) {
  const { text } = message
  if (message.id !== record.promptID && !(text.includes(ORIGINAL) && text.includes(CONTRACT))) return text
  const end = text.lastIndexOf(CONTRACT)
  const start = text.lastIndexOf(ORIGINAL, end)
  return start < 0 || end < 0 ? "" : text.slice(start + ORIGINAL.length, end)
}

// gh knows nothing of ~/.ssh/config aliases when it is given a URL.
async function resolveAlias(url) {
  if (/^[A-Za-z]:[\\/]/.test(url) || url.startsWith("\\\\")) return url
  const [, host, file] = url.match(/^ssh:\/\/(?:[^@/]+@)?([^:/]+)(?::\d+)?\/(.+)$/) ?? url.match(/^(?:[^@/:]+@)?([^:/]+):(?!\/)(.+)$/) ?? []
  if (!host || host.startsWith("-")) return url
  const config = await run("ssh", ["-G", host], { timeout: 10_000 }).catch(() => "")
  const name = config.match(/^hostname (\S+)$/m)?.[1] ?? host
  return `https://${name === "ssh.github.com" ? "github.com" : name}/${file.replace(/\.git$/, "")}`
}

const verdict = (check) => {
  if (check.__typename === "StatusContext" || check.context) {
    return check.state === "SUCCESS" ? "ok" : ["PENDING", "EXPECTED"].includes(check.state) ? "pending" : "failing"
  }
  if (check.status !== "COMPLETED") return "pending"
  return ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(check.conclusion) ? "ok" : "failing"
}

function blockers(pr) {
  const named = (kind) =>
    (pr.statusCheckRollup ?? []).filter((c) => verdict(c) === kind).map((c) => printable(c.name ?? c.context))
  const failing = named("failing")
  const pending = named("pending")
  const lines = [
    ...(failing.length ? [`Failing checks: ${failing.join(", ")}`] : []),
    ...(pending.length ? [`Pending checks: ${pending.join(", ")}`] : []),
    ...(pr.reviewDecision === "REVIEW_REQUIRED" ? ["A required review is missing."] : []),
    ...(pr.reviewDecision === "CHANGES_REQUESTED" ? ["A reviewer requested changes."] : []),
  ]
  return lines.length ? lines : ["A branch protection rule is not satisfied."]
}

export function pullRequests({ ctx, canonical, records, load, update, claim, head }) {
  const setting = (cwd, name) => git(cwd, "config", "--get", name).catch(() => "")

  async function mode() {
    const value = (await setting(canonical, "threads.pullRequest")).toLowerCase()
    if (["", "draft", "ready", "off"].includes(value)) return { mode: value || "draft" }
    // Someone who wrote "false" or "no" did not mean to publish.
    return { mode: "off", unknown: value }
  }

  const gh = (args, options) => run("gh", args, { cwd: canonical, ...options })
  const gitRun = (cwd, args, options) => run("git", ["-C", cwd, ...args], options)

  // The GitHub repository behind `origin`, or why pull requests are not possible.
  async function lookup() {
    const origin = await git(canonical, "remote", "get-url", "origin").catch(() => "")
    if (!origin) return { problem: "no-origin", reason: "there is no `origin` remote" }
    const url = scrub(await resolveAlias(origin))
    if (url.startsWith("-")) return { problem: "repository", reason: "the `origin` URL starts with \"-\"" }
    let found
    try {
      const fields = "nameWithOwner,url,defaultBranchRef,mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed"
      found = JSON.parse(await gh(["repo", "view", url, "--json", fields]))
    } catch (error) {
      const why = scrub(error.message).slice(0, 300)
      if (error.code === "ENOENT") return { problem: "no-gh", reason: "gh is not installed" }
      if (error.killed || OFFLINE.test(why)) return { problem: "network", reason: `GitHub could not be reached (${why})` }
      if (error.code === 4 || AUTH.test(why)) {
        return { problem: "auth", reason: `gh is not logged in for ${url} (${why})` }
      }
      return {
        problem: "repository",
        reason: `origin is not on GitHub, or the repository was not found or is not accessible: ${url} (${why})`,
      }
    }
    const base = found.defaultBranchRef?.name
    if (!base) return { problem: "empty", reason: `the GitHub repository at ${url} has no default branch (it is empty)` }
    // A push may go elsewhere than a fetch.
    const targets = (await git(canonical, "remote", "get-url", "--push", "--all", "origin")).split("\n")
    for (const target of new Set(targets)) {
      if (target === origin) continue
      const to = scrub(await resolveAlias(target))
      const same = !to.startsWith("-") && (await gh(["repo", "view", to, "--json", "url"]).then((o) => JSON.parse(o).url === found.url, () => false))
      if (!same) return { problem: "repository", reason: `\`origin\` pushes to ${to}, which could not be confirmed to be ${found.url}` }
    }
    const { host } = new URL(found.url)
    const name = host === "github.com" ? found.nameWithOwner : `${host}/${found.nameWithOwner}`
    return { repo: { ...found, name, base } }
  }

  // Checked before a thread exists, so the user can fix the project first.
  async function setup() {
    if ((await mode()).mode === "off") return {}
    const { problem, reason, repo } = await lookup()
    if (!problem) return { base: repo.base }
    if (problem === "network") {
      return { warning: `Warning: could not check that a pull request is possible: ${reason}.` }
    }
    const fix = {
      "no-origin": [
        `gh repo create ${quote(path.basename(canonical))} --private --source . --push`,
        "or, if the GitHub repository exists already:",
        "git remote add origin <url>",
        "git push -u origin HEAD",
      ],
      "no-gh": ["Install gh from https://cli.github.com, then:", "gh auth login"],
      auth: ["gh auth login"],
      empty: ["git push -u origin HEAD"],
      repository: [],
    }[problem]
    return {
      refused: [
        `Refused: this project is not set up for pull requests: ${reason}.`,
        ...(fix.length ? ["To set it up, the user runs in the main checkout:", ...fix] : []),
        "Or, to work locally without pull requests:",
        "git config threads.pullRequest off",
        "The user must choose. Show these commands; do not run any of them for the user.",
      ],
    }
  }

  // A thread starts from local commits, so its pull request would publish them too.
  async function unpushed(base, commit) {
    const upstream = base && (await resolveCommit(canonical, `refs/remotes/origin/${base}`))
    if (!upstream) return []
    const count = Number(await git(canonical, "rev-list", "--count", `${upstream}..${commit}`))
    if (!count) return []
    const commits = count === 1 ? "1 commit" : `${count} commits`
    const verb = count === 1 ? "is" : "are"
    return [`Warning: ${commits} this thread starts from ${verb} not on GitHub's ${base} yet; its pull request would include them.`]
  }

  async function findPr(repo, branch) {
    const fields = "number,url,state,isDraft,headRefOid,baseRefName,isCrossRepository"
    const all = JSON.parse(
      await gh(["pr", "list", "-R", repo.name, `--head=${branch}`, "--state", "all", "--json", fields]),
    ).filter((p) => !p.isCrossRepository)
    return all.find((p) => p.state === "OPEN") ?? all.sort((a, b) => b.number - a.number)[0]
  }

  const view = async (repo, number) => {
    const fields = "state,isDraft,headRefOid,baseRefName,mergeStateStatus,statusCheckRollup,reviewDecision,url"
    return JSON.parse(await gh(["pr", "view", String(number), "-R", repo.name, "--json", fields]))
  }

  const messages = (record) => ctx.session.context({ sessionID: record.sessionID })
  const saidByUser = (message, record, words) =>
    given(words) && !!message && normal(userText(message, record)).includes(normal(words))
  const setPr = (record, patch) => update(record.key, (c) => ({ pr: { ...c.pr, ...patch } }))

  // Why the worktree cannot be published or merged from, if it cannot.
  async function unclean(worktree) {
    const operation = await inProgress(worktree)
    if (operation) return `a ${operation} is in progress in the worktree. Finish or abort it first.`
    if (await git(worktree, "status", "--porcelain", "--untracked-files=all")) {
      return "the worktree has uncommitted or untracked files. Commit through `implementer` first."
    }
  }

  const fetchHead = (worktree, branch) =>
    gitRun(worktree, ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`])

  // The thread's branch as it is on GitHub, if it is there.
  async function fetchOwn(worktree, branch) {
    if (!(await gitRun(worktree, ["ls-remote", "origin", `refs/heads/${branch}`])).trim()) return undefined
    await fetchHead(worktree, branch)
    return `refs/remotes/origin/${branch}`
  }

  // Secret-looking files added or changed by any commit that a push would send, deleted later or not.
  async function secrets(worktree, range, published) {
    const out = await gitRun(worktree, [
      "--no-replace-objects", "log", "-z", "--format=", "--name-only", "--root", "--no-renames",
      "--no-show-signature", "--diff-merges=combined", "--diff-filter=AMT", range, ...(published ? [`^${published}`] : []), "--",
    ])
    return [...new Set(out.split("\0").map((f) => f.replace(/^\n+/, "")).filter((f) => f && secret(f)))]
  }

  async function publish(record, repo, { title, body, reopen, userWords }, refuse) {
    const { worktree, branch } = record
    const { mode: wanted, unknown } = await mode()
    if (wanted === "off" && !saidByUser((await messages(record)).findLast((m) => m.type === "user"), record, userWords)) {
      return refuse(
        `threads.pullRequest is "${unknown ?? "off"}", so work stays local. Nothing was pushed. Only if the user asked for a pull request in their latest message, pass their exact words in userWords.`,
      )
    }
    if (branch === repo.base) return refuse(`${branch} is the default branch; it only changes through a pull request.`)
    let pr = await findPr(repo, branch)
    const sha = await git(worktree, "rev-parse", "HEAD")
    if (pr?.state === "CLOSED" && reopen !== true) {
      return refuse(`${pr.url} was closed without merging. Ask the user; if they want a new pull request, pass reopen: true.`)
    }
    if (pr?.state === "MERGED" && pr.headRefOid === sha) return refuse(`there is nothing to publish; ${pr.url} is merged.`)
    if (pr?.state !== "OPEN") pr = undefined
    if (!pr && !(given(title) && given(body))) return refuse("title and body are both required to open a pull request.")
    for (const [name, value] of Object.entries({ title, body })) {
      if (value !== undefined && typeof value !== "string") return refuse(`${name} must be a string.`)
    }

    await fetchHead(worktree, repo.base)
    const published = await fetchOwn(worktree, branch)
    const range = `refs/remotes/origin/${repo.base}..${sha}`
    if ((await git(worktree, "rev-list", "--count", range)) === "0") {
      return refuse(`there is nothing to publish: no commits beyond origin/${repo.base}.`)
    }
    const found = await secrets(worktree, range, published)
    if (found.length) {
      return [
        "Refused: commits on this branch add or change files that look like secrets. Nothing was pushed.",
        ...found.slice(0, 30).map(printable),
        ...(found.length > 30 ? [`...and ${found.length - 30} more`] : []),
        "Deleting a file in a later commit does not remove it from history. Tell the user.",
      ]
    }

    let pushed
    try {
      pushed = await gitRun(
        worktree,
        ["push", "--porcelain", "--no-follow-tags", "--no-recurse-submodules", "origin", `${sha}:refs/heads/${branch}`],
        { timeout: 120_000 },
      )
    } catch (error) {
      if (/non-fast-forward|fetch first/.test(`${error.stdout}${error.message}`)) {
        return refuse(`GitHub has commits on ${branch} that this thread lacks. Nothing was pushed. Call pr_sync to bring them in.`)
      }
      const known = error.killed ? "it is unknown whether the branch reached GitHub" : "nothing was published"
      throw new Error(`push failed, ${known}: ${scrub(`${error.message}\n${error.stdout ?? ""}`.trim())}`)
    }
    const moved = !/^=\t/m.test(pushed)

    const bodyArgs = given(body) ? ["--body-file", "-"] : []
    let number = pr?.number
    let url = pr?.url
    let state = pr ? (pr.isDraft ? "draft" : "ready") : wanted === "ready" ? "ready" : "draft"
    let done
    const partly = (error) =>
      new Error(`the branch is on GitHub, but the pull request was not ${pr ? "updated" : "opened"}: ${scrub(error.message)}`)
    if (!pr) {
      const out = await gh(
        ["pr", "create", "-R", repo.name, `--head=${branch}`, `--base=${repo.base}`, `--title=${title}`, ...bodyArgs,
          ...(state === "draft" ? ["--draft"] : [])],
        { input: body },
      ).catch((error) => {
        throw partly(error)
      })
      url = out.match(/https:\/\/\S+\/pull\/(\d+)/)?.[0]
      if (!url) throw partly(new Error(`gh did not print its URL: ${out.trim()}`))
      number = Number(url.split("/").at(-1))
      done = "Pull request opened."
    }
    // Recorded before anything else can fail, so an unseen version is never taken for a seen one.
    if (moved || record.pr?.number !== number || record.pr?.head !== sha) {
      const at = (await messages(record)).at(-1)?.time.created ?? 0
      await update(record.key, () => ({ pr: { number, url, state, head: sha, at } }))
    } else await setPr(record, { state })
    if (pr && (given(title) || given(body))) {
      await gh(
        ["pr", "edit", String(number), "-R", repo.name, ...(given(title) ? [`--title=${title}`] : []), ...bodyArgs],
        { input: given(body) ? body : undefined },
      ).catch((error) => {
        throw partly(error)
      })
      done = "Pull request updated."
    }

    const behind = (await git(worktree, "rev-list", "--count", `${sha}..refs/remotes/origin/${repo.base}`)) !== "0"
    return [
      moved ? `Pushed ${sha.slice(0, 12)} to ${branch}.` : "Nothing new to push.",
      done ?? "The open pull request has this branch.",
      ...(behind ? [`The branch is behind origin/${repo.base}; call pr_sync to bring it up to date.`] : []),
    ]
  }

  async function sync(record, repo, _, refuse) {
    const { worktree, branch } = record
    if (branch === repo.base) return refuse(`${branch} is the default branch.`)
    await fetchHead(worktree, repo.base)
    const published = await fetchOwn(worktree, branch)
    const lines = []
    for (const from of [...(published ? [branch] : []), repo.base]) {
      const count = Number(await git(worktree, "rev-list", "--count", `HEAD..refs/remotes/origin/${from}`))
      if (!count) continue
      const stopped = await mergeFrom(worktree, from)
      if (stopped) return [...lines, ...stopped]
      lines.push(
        from === branch
          ? `Merged ${count === 1 ? "1 commit" : `${count} commits`} made to ${branch} on GitHub. Tell the user.`
          : `Merged origin/${from} into ${branch}.`,
      )
    }
    if (!lines.length) return [`Already up to date with origin/${repo.base}.`]
    return [...lines, "Rerun the tests, then call pr_publish."]
  }

  // Merges a fetched branch; returns what stopped it, if something did.
  async function mergeFrom(worktree, from) {
    try {
      await gitRun(worktree, ["merge", "--no-edit", "--ff", "--no-squash", "--commit", `refs/remotes/origin/${from}`])
    } catch (error) {
      const conflicted = (await gitRun(worktree, ["diff", "--name-only", "-z", "--diff-filter=U"])).split("\0").filter(Boolean)
      if (!conflicted.length && !(await inProgress(worktree))) throw error
      return [
        conflicted.length ? `Merge conflict with origin/${from} in:` : `The merge stopped: ${scrub(error.message)}`,
        ...conflicted.map(printable),
        "The merge is left in progress. Have `implementer` resolve and commit it, call pr_sync again, then rerun the tests.",
      ]
    }
  }

  async function ready(record, repo, { undo, userWords }, refuse) {
    const said = (await messages(record)).findLast((m) => m.type === "user")
    if (undo !== true) {
      if (!saidByUser(said, record, userWords)) {
        return refuse("userWords must be the user's exact words, from their latest message, asking to mark it ready. A request to merge is not one: ask the user.")
      }
      if (record.pr?.askedAt === said.id) return refuse(TWICE)
    }
    const pr = await findPr(repo, record.branch)
    if (pr?.state !== "OPEN") return refuse("there is no open pull request for this branch.")
    if ((await git(record.worktree, "rev-parse", "HEAD")) !== pr.headRefOid) {
      return refuse(`there are unpushed commits, or ${pr.url} has others. Call pr_publish first.`)
    }
    const draft = undo === true
    if (pr.isDraft !== draft) {
      await gh(["pr", "ready", String(pr.number), "-R", repo.name, ...(draft ? ["--undo"] : [])])
    }
    if (record.pr?.number === pr.number) await setPr(record, draft ? { state: "draft" } : { state: "ready", readyAt: said.id })
    return [`${pr.url} is ${draft ? "a draft" : "marked ready for review"}.`]
  }

  async function merge(record, { userWords, ready: both }, refuse) {
    const recorded = record.pr
    if (!given(userWords)) return refuse("userWords must be the user's exact words asking to merge.")
    if (!recorded) return refuse("there is no pull request recorded for this thread. Call pr_publish first.")
    const all = await messages(record)
    const at = all.findLastIndex((m) => m.type === "user")
    const said = all[at]
    // The user can only have seen this version once the turn that pushed it ended. A message
    // queued during that turn approves nothing.
    if (said && !all.slice(0, at).some((m) => m.type === "idle" && m.time.created > recorded.at)) {
      return refuse(
        `the user has not seen this version: it was pushed after they last wrote, or while they were writing. Report the link ${recorded.url} and stop.`,
      )
    }
    if (!saidByUser(said, record, userWords)) {
      return refuse("userWords does not occur in the user's latest message. Merge only when the user asks, in their own words.")
    }
    if (recorded.readyAt === said.id) return refuse(TWICE)
    const { worktree } = record
    const dirty = await unclean(worktree)
    if (dirty) return refuse(dirty)
    const { repo, reason } = await lookup()
    if (!repo) return refuse(`${reason}. Nothing was merged.`)

    const sha = await git(worktree, "rev-parse", "HEAD")
    // GitHub works out the merge state a moment after a change.
    const settled = async (unsettled) => {
      for (let attempt = 0; ; attempt++) {
        const now = await view(repo, recorded.number)
        if (!unsettled.includes(now.mergeStateStatus) || now.state !== "OPEN" || attempt === 2) return now
        await new Promise((resolve) => setTimeout(resolve, ctx.options?.retryMs ?? 2000))
      }
    }
    let pr = await settled(["UNKNOWN"])
    if (pr.state !== "OPEN") {
      if (pr.state === "MERGED" && pr.headRefOid === recorded.head) await setPr(record, { state: "merged" })
      return refuse(`the pull request is ${pr.state.toLowerCase()}, not open: ${pr.url}`)
    }
    if (sha !== pr.headRefOid) return refuse("the local HEAD differs from the pull request's head. Call pr_publish first.")
    if (pr.headRefOid !== recorded.head) {
      return refuse("GitHub's pull request is not the version this thread pushed. Call pr_publish, then report it to the user.")
    }
    if (pr.baseRefName !== repo.base) return refuse(`its base is ${pr.baseRefName}, not the default branch ${repo.base}.`)
    if (pr.isDraft) {
      // Agreeing takes a message sent after the user was told that this version is a draft.
      if (both !== true || !recorded.askedAt || recorded.askedAt === said.id) {
        await setPr(record, { askedAt: said.id })
        return refuse("the pull request is a draft. Ask the user whether to mark it ready and merge it, then stop. If they agree, call pr_merge with ready: true.")
      }
      await gh(["pr", "ready", String(recorded.number), "-R", repo.name])
      await setPr(record, { state: "ready" })
      pr = await settled(["UNKNOWN", "DRAFT"])
    }
    const status = pr.mergeStateStatus
    if (status !== "CLEAN" && status !== "HAS_HOOKS") {
      const why = {
        BEHIND: "the branch is behind the default branch; call pr_sync.",
        DIRTY: "the branch conflicts with the default branch; call pr_sync.",
        BLOCKED: "GitHub blocks the merge.",
        UNSTABLE: "checks have not all passed.",
        UNKNOWN: "GitHub is still calculating whether it can be merged; try again shortly.",
        DRAFT: "GitHub reports it as a draft.",
      }[status] ?? `GitHub reports merge state ${status}.`
      return [`Refused: ${why}`, ...(status === "BLOCKED" || status === "UNSTABLE" ? blockers(pr) : [])]
    }

    const chosen = (await setting(canonical, "threads.mergeMethod")).toLowerCase()
    const method = chosen || Object.keys(METHODS).find((m) => repo[METHODS[m]])
    if (!Object.hasOwn(METHODS, method ?? "") || !repo[METHODS[method]]) {
      return refuse(
        chosen
          ? `threads.mergeMethod "${chosen}" is not a method this repository allows (merge, squash or rebase).`
          : "the repository allows no merge method (see threads.mergeMethod).",
      )
    }
    // Keeps GitHub from recording the account's real address on the commit.
    const email = await setting(worktree, "user.email")
    const author = method !== "rebase" && email.endsWith("@users.noreply.github.com") ? ["--author-email", email] : []

    let failure
    try {
      await gh(["pr", "merge", String(recorded.number), "-R", repo.name, "--match-head-commit", sha, `--${method}`, ...author])
    } catch (error) {
      failure = scrub(error.message)
    }
    // Only GitHub knows what happened, whatever the command said.
    let after
    try {
      after = await view(repo, recorded.number)
    } catch (error) {
      return [
        `Error: ${failure ?? scrub(error.message)}`,
        `Could not confirm whether ${recorded.url} was merged; check it before doing anything else.`,
      ]
    }
    if (after.state === "MERGED") {
      await setPr(record, { state: "merged" })
      return [
        "Status: merged",
        "The pull request is merged. The main checkout was not changed; the user should pull.",
        ...(pr.statusCheckRollup?.length ? [] : ["Note: no checks ran on this pull request."]),
      ]
    }
    if (author.length && /invalid email/i.test(failure ?? "")) {
      return [
        `Refused: not merged. GitHub does not accept ${email} for this account, and without it the merge commit could show the account's real address.`,
        'The user can turn on "Keep my email addresses private" at https://github.com/settings/emails and ask again, or merge on GitHub if they do not mind.',
      ]
    }
    if (failure) return [`Error: not merged: ${failure}`]
    return ["GitHub accepted the request: the pull request is queued, not merged."]
  }

  // Runs a tool for the thread whose lead session is calling, one operation at a time.
  async function own(sessionID, action) {
    const found = (await records()).find((r) => r.sessionID === sessionID)
    if (!found) return "Refused: this session is not a thread; only a thread's own lead can use pull request tools."
    if (!found.worktree || !found.branch) return "Refused: the read-only main session has no branch to publish."
    const result = await claim(found.key, async () => {
      const record = await load(found.key)
      const refuse = (why) => [`Refused: ${why}`]
      let lines
      if (record.status === "closed") lines = refuse("this thread is closed.")
      else if (!(await succeeds(record.worktree, "rev-parse", "--git-dir"))) lines = refuse("the worktree directory is missing.")
      else if ((await git(record.worktree, "symbolic-ref", "--quiet", "HEAD").catch(() => "")) !== `refs/heads/${record.branch}`) {
        lines = refuse(`the worktree does not have branch ${record.branch} checked out.`)
      } else lines = await action(record, refuse)
      return head(await load(record.key), ...lines)
    })
    return result ?? `Refused: another operation is in flight for "${found.key}".`
  }

  // For tools that need GitHub, after the local checks.
  const online = (action, { clean = false, without = "Nothing was changed on GitHub." } = {}) =>
    async (record, args, refuse) => {
      const dirty = clean && (await unclean(record.worktree))
      if (dirty) return refuse(dirty)
      const { repo, reason } = await lookup()
      if (!repo) return refuse(`${reason}. ${without}`)
      return action(record, repo, args, refuse)
    }
  const kept = { clean: true, without: "The work stays committed on the branch; no pull request was made." }
  // git can quote the origin URL in an error, credentials and all.
  const tool = (action) => (args, signal, sessionID) =>
    own(sessionID, (record, refuse) => action(record, args, refuse)).catch((error) => `Error: ${scrub(error.message || String(error._tag))}`)

  // What became of the pull request, for closing. The user may have acted on GitHub's website.
  async function fate(record, tip) {
    const { number, url, state } = record.pr
    let now
    try {
      const { repo, reason } = await lookup()
      if (!repo) throw new Error(reason)
      now = await view(repo, number)
    } catch (error) {
      if (state === "merged" && record.pr.head === tip) return [`It was merged through ${url}.`]
      return [`Could not check pull request ${url} (${scrub(error.message)}). When last seen it was ${state}.`]
    }
    // The merged version may hold commits made on GitHub that were never fetched.
    if (!(await resolveCommit(canonical, now.headRefOid))) {
      await gitRun(canonical, ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "origin", `refs/pull/${number}/head`]).catch(() => {})
    }
    const known = await resolveCommit(canonical, now.headRefOid)
    const count = known ? Number(await git(canonical, "rev-list", "--count", `${known}..${tip}`)) : 0
    const extra = !known ? ["Could not compare the branch with the pull request; it may hold commits that are not in it."] : count ? [`${count === 1 ? "1 commit" : `${count} commits`} on the branch ${count === 1 ? "is" : "are"} not in the pull request.`] : []
    if (now.state === "MERGED") {
      await setPr(record, { state: "merged" })
      return [`It was merged through ${url}.`, ...extra]
    }
    if (now.state === "CLOSED") return [`Pull request ${url} was closed without merging.`, ...extra]
    return [`It is not merged. Pull request ${url} stays open; closing the thread does not close or merge it.`, ...extra]
  }

  // Committed work that no pull request has. Local git only, and never an error.
  async function pending(record) {
    try {
      if (!record.branch || (await mode()).mode === "off") return false
      if (!(await succeeds(canonical, "remote", "get-url", "origin"))) return false
      const tip = await resolveCommit(canonical, `refs/heads/${record.branch}`)
      const from = record.pr?.head ?? record.baseCommit
      return !!tip && (await git(canonical, "rev-list", "--count", `${from}..${tip}`)) !== "0"
    } catch {
      return false
    }
  }

  return {
    mode,
    setup,
    unpushed,
    pending,
    fate,
    publish: tool(online(publish, kept)),
    sync: tool(online(sync, kept)),
    ready: tool(online(ready)),
    merge: tool(merge),
  }
}
