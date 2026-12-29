const HEADER = /^\s{0,3}(?:#{1,6}\s*)?(?:[-*]\s+)?(?:\*\*|__)?\s*(status|result|evidence|branch|pull request|decisions|files changed|open questions)\s*(?:(?:\*\*|__)?\s*:|:?\s*$)(?:\*\*|__)?\s*(.*)$/i
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/
const LISTS = { decisions: "decisions", "files changed": "filesChanged", "open questions": "openQuestions" }

// Tolerant parse of the report contract. `status` is undefined when unusable.
export function parseReport(text) {
  const report = { status: undefined, decisions: [], filesChanged: [], openQuestions: [] }
  let list
  let blank = false
  const add = (value) => {
    const item = value.trim().replace(/^`([^`]*)`$/, "$1")
    if (item && !/^(none|n\/a|-)\.?$/i.test(item)) list.push(item)
  }
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const header = line.match(HEADER)
    if (header) {
      const name = header[1].toLowerCase()
      const value = header[2].trim()
      list = LISTS[name] ? (report[LISTS[name]] = []) : undefined
      blank = false
      if (name === "status" && !value.includes("|")) {
        report.status = value.replace(/^[*_`\s]+/, "").match(/^(done|waiting|failed)(?![\w-])/i)?.[1].toLowerCase()
      }
      if (list) add(value)
      continue
    }
    if (!list) continue
    const bullet = line.match(BULLET)
    if (!line.trim()) blank = true
    else if (bullet) add(bullet[1])
    else if (/^\s+/.test(line) && list.length) list[list.length - 1] += ` ${line.trim()}`
    else if (!blank && !list.length) add(line)
    else list = undefined
  }
  return report
}
