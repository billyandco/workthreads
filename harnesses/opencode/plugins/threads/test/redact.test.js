import test from "node:test"
import assert from "node:assert/strict"
import { redactEnv, redactHook } from "../lib/redact.js"

const block = (file, ...lines) => `${file}:\n${lines.map((l, i) => `  Line ${i + 1}: ${l}\n`).join("\n")}`
const found = (...blocks) => `Found 9 matches\n${blocks.join("\n\n")}`

for (const file of ["/r/.env", "/r/.env.local", "/r/pkg/.env.production", ".env"]) {
  test(`removes every match in ${file}`, () => {
    const out = redactEnv(found(block("/r/a.js", "TOKEN use"), block(file, "TOKEN=s3cret", "OTHER=s3cret"), block("/r/z.js", "TOKEN last")))
    assert.ok(!out.includes("s3cret"))
    assert.match(out, /TOKEN use/)
    assert.match(out, /TOKEN last/)
    assert.match(out, /\.env matches hidden/)
  })
}
test("keeps .env.example, similar names and code that mentions .env", () => {
  const text = found(block("/r/.env.example", "TOKEN="), block("/r/my.env.js", "x"), block("/r/a.js", 'load(".env"):', "/r/.env:"))
  assert.equal(redactEnv(text), text)
})
const event = (over = {}) => ({ tool: "grep", agent: "answerer", status: "completed", result: { content: [{ type: "text", text: found(block("/r/.env", "K=s3cret")) }], metadata: { matches: 1 } }, ...over })
test("hook rewrites array and string content for the answerer", () => {
  const a = event(); redactHook(a)
  assert.ok(!JSON.stringify(a).includes("s3cret")); assert.equal(a.result.metadata.matches, 1)
  const b = event({ result: { content: found(block("/r/.env", "K=s3cret")) } }); redactHook(b)
  assert.ok(!JSON.stringify(b).includes("s3cret"))
})
test("hook leaves other agents, tools and errors alone", () => {
  for (const over of [{ agent: "lead" }, { tool: "read" }, { status: "error", result: undefined, error: { message: "x" } }]) {
    const e = event(over), before = structuredClone(e); redactHook(e); assert.deepEqual(e, before)
  }
})
