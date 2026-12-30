#!/usr/bin/env node
// Copies the agents, skills and plugin into the OpenCode config folder, after backing up
// whatever they replace, and merges the few settings they need into opencode.json.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { parseArgs } from "node:util"

const HELP = `Usage: node install.mjs [options]

  --model <provider/model>   Model for every agent (default: opencode-go/deepseek-v4.1-flash)
  --keep-default-agent       Do not make the orchestrator the default agent
  --dry-run                  Show what would change and write nothing
  --help                     Show this text

Installs into $XDG_CONFIG_HOME/opencode, or ~/.config/opencode.`

const { values: options } = parseArgs({
  options: {
    model: { type: "string", default: "opencode-go/deepseek-v4.1-flash" },
    "keep-default-agent": { type: "boolean" },
    "dry-run": { type: "boolean" },
    help: { type: "boolean" },
  },
})
if (options.help) {
  console.log(HELP)
  process.exit()
}
// No "#variant": the checker agent adds its own.
if (!/^[^\s/"#]+\/[^\s"#]+$/.test(options.model)) fail(`--model must look like provider/model, got "${options.model}"`)

function fail(message) {
  console.error(`Error: ${message}`)
  process.exit(1)
}

const source = import.meta.dirname
const home = homedir()
const config = path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "opencode")
const data = path.join(process.env.XDG_DATA_HOME || path.join(home, ".local/share"), "opencode")
const forward = (p) => p.replaceAll("\\", "/")
const values = { HOME: forward(home), CONFIG_DIR: forward(config), DATA_DIR: forward(data), MODEL: options.model }
const fill = (text) => text.replace(/\{\{(\w+)\}\}/g, (all, name) => values[name] ?? all)
const read = (...parts) => readFileSync(path.join(...parts), "utf8")

const items = [
  ...readdirSync(path.join(source, "agents")).map((f) => `agents/${f}`),
  ...readdirSync(path.join(source, "skills")).map((f) => `skills/${f}`),
  "plugins/threads",
]

// Read and merge the settings before touching anything, so bad JSON stops the install early.
const settingsFile = path.join(config, "opencode.json")
const wanted = JSON.parse(fill(read(source, "config/opencode.example.json")))
let settings
if (existsSync(path.join(config, "opencode.jsonc"))) {
  console.log("Found opencode.jsonc, which this script does not edit. Merge config/opencode.example.json into it yourself.")
} else {
  let current = {}
  if (existsSync(settingsFile)) {
    try {
      current = JSON.parse(read(settingsFile))
    } catch (error) {
      fail(`${settingsFile} is not plain JSON (${error.message}). Nothing was changed.`)
    }
  }
  settings = merge(current)
}

function merge(current) {
  const next = { $schema: wanted.$schema, ...current }
  if (!options["keep-default-agent"]) next.default_agent = wanted.default_agent
  next.instructions = [...new Set([...(current.instructions ?? []), ...wanted.instructions])]
  next.agents = { ...current.agents }
  for (const [name, value] of Object.entries(wanted.agents)) next.agents[name] = { ...current.agents?.[name], ...value }
  const same = (a, b) => a.action === b.action && a.resource === b.resource && a.effect === b.effect
  const rules = current.permissions ?? []
  if (!Array.isArray(rules)) fail(`"permissions" in ${settingsFile} is not a list. Nothing was changed.`)
  next.permissions = [...rules, ...wanted.permissions.filter((w) => !rules.some((r) => same(r, w)))]
  return next
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-")
const backup = path.join(config, `backup-${stamp}`)
const replaced = [...items, ...(settings ? ["opencode.json"] : [])].filter((i) => existsSync(path.join(config, i)))

console.log(`${options["dry-run"] ? "Would install" : "Installing"} into ${config}`)
for (const item of items) console.log(`  ${existsSync(path.join(config, item)) ? "replace" : "add    "} ${item}`)
if (settings) console.log("  merge   opencode.json")
if (options["dry-run"]) process.exit()

for (const item of replaced) {
  mkdirSync(path.dirname(path.join(backup, item)), { recursive: true })
  cpSync(path.join(config, item), path.join(backup, item), { recursive: true, verbatimSymlinks: true })
}
for (const item of items) {
  const target = path.join(config, item)
  rmSync(target, { recursive: true, force: true })
  mkdirSync(path.dirname(target), { recursive: true })
  if (item.startsWith("agents/")) writeFileSync(target, fill(read(source, item)))
  else cpSync(path.join(source, item), target, { recursive: true })
}
if (settings) writeFileSync(settingsFile, `${JSON.stringify(settings, null, 2)}\n`)
const lessons = path.join(config, "lessons.md")
if (!existsSync(lessons)) writeFileSync(lessons, "# Lessons\nAdded by the `retro` skill after user approval. Max 20.\n")

if (replaced.length) console.log(`Backup: ${backup}`)
console.log(`Done. Next:
  1. Add the lines in config/AGENTS.example.md to ${path.join(config, "AGENTS.md")} if you want the slash commands.
  2. Run: opencode service restart`)
