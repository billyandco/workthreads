// The grep permission matches the search pattern, not the file, so no rule can keep
// grep out of .env files. Drop their matches from the result instead.
const SECRET = /(^|[\\/])\.env(\.(?!example$)[^\\/]*)?$/

// Grep output is "<path>:" at column 0, then indented "  Line N: ..." matches.
export function redactEnv(text) {
  let hiding = false
  let hidden = false
  const kept = text.split("\n").filter((line) => {
    if (/^\S.*:$/.test(line)) hiding = SECRET.test(line.slice(0, -1))
    hidden ||= hiding
    return !hiding
  })
  return hidden ? `${kept.join("\n").trimEnd()}\n[.env matches hidden: this agent may not read .env files]` : text
}

export function redactHook(event) {
  if (event.tool !== "grep" || event.agent !== "answerer" || event.status !== "completed") return
  const { content } = event.result
  event.result = {
    ...event.result,
    content: typeof content === "string"
      ? redactEnv(content)
      : content?.map((c) => (c.type === "text" ? { ...c, text: redactEnv(c.text) } : c)),
  }
}
