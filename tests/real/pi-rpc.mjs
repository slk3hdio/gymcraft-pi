import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { serverFixture } from "../fixture.mjs"

const cleanup = []
const { cwd, log } = await serverFixture({ after: fn => cleanup.push(fn) })
const requestLog = join(cwd, "requests.json")
const cli = resolve("node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js")
const child = spawn(process.execPath, [cli,
  "--mode", "rpc", "--model", "scripted/game-loop", "--no-session", "--no-extensions",
  "--no-builtin-tools", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-context-files", "--offline",
  "--agent-dir", join(cwd, "agent"), "--session-dir", join(cwd, "sessions"),
  "-e", resolve("dist/index.js"), "-e", resolve("tests/real/scripted-provider.mjs"),
], {
  cwd, env: { ...process.env, SCRIPTED_API_KEY: "test", GYMCRAFT_PI_REQUEST_LOG: requestLog },
  stdio: ["pipe", "pipe", "pipe"],
})
let stdout = "", stderr = "", confirmations = 0, settled = false
child.stderr.on("data", chunk => { stderr += chunk })
const lines = createInterface({ input: child.stdout })
lines.on("line", line => {
  stdout += line + "\n"
  let event
  try { event = JSON.parse(line) } catch { return }
  if (event.type === "extension_ui_request" && event.method === "confirm") {
    confirmations++
    if (confirmations === 1) {
      assert.equal(log.connects.length, 0)
      assert.equal(log.resets.length, 0)
      assert.match(event.message, /将恢复环境基线/)
    } else {
      assert.equal(log.resets.length, 1)
      assert.match(event.message, /不恢复基线/)
    }
    child.stdin.write(JSON.stringify({ type: "extension_ui_response", id: event.id, confirmed: true }) + "\n")
  }
  if (event.type === "agent_settled") settled = true
})
const exited = new Promise((resolveExit, reject) => {
  child.on("error", reject)
  child.on("exit", code => resolveExit(code))
})
child.stdin.write(JSON.stringify({ id: "start-loop", type: "prompt", message: "Run the scripted GymCraft loop" }) + "\n")
const deadline = Date.now() + 45000
while (!settled && Date.now() < deadline) {
  if (child.exitCode !== null) break
  await new Promise(resolveWait => setTimeout(resolveWait, 20))
}
try {
  assert.equal(settled, true, "真实 Pi 循环未完成\n" + stdout + "\n" + stderr)
  assert.equal(confirmations, 2)
  assert.equal(log.connects.length, 1)
  assert.equal(log.resets.length, 1)
  assert.equal(log.steps.length, 1)
  assert.equal(log.closes, 1)
  const requests = JSON.parse(readFileSync(requestLog, "utf8"))
  assert.equal(requests.length, 4)
  const bodies = requests.map(request => JSON.stringify(request.messages))
  assert.match(bodies[1], /STATE_0!/)
  assert.match(bodies[2], /STATE_1!/)
  assert.match(bodies[2], /FEEDBACK_1!/)
  assert.doesNotMatch(bodies[3], /STATE_1!/)
  for (const body of bodies) assert.doesNotMatch(body, /SECRET_INFO|1234567/)
  const tools = requests.map(request => JSON.stringify(request.tools))
  assert.equal(tools[0].includes("gymcraft_execute_action"), false)
  assert.equal(tools[1].includes("gymcraft_execute_action"), true)
  assert.equal(tools[2].includes("gymcraft_execute_action"), true)
  assert.equal(tools[3].includes("gymcraft_execute_action"), false)
  console.log("Pi 1.10.0 真实 RPC 循环通过：2 次授权、1 次 Reset、1 次 Step、1 次 CloseSession")
} finally {
  child.kill()
  await Promise.race([exited, new Promise(resolveWait => setTimeout(resolveWait, 2000))])
  for (const fn of cleanup) await fn()
}
