import test from "node:test"
import assert from "node:assert/strict"
import extension from "../dist/index.js"
import { serverFixture } from "./fixture.mjs"

/** 模拟 Pi 扩展 API 的工具、命令和事件，执行器仍调用真实公共包与 gRPC。 */
class FakePi {
  tools = new Map()
  commands = new Map()
  handlers = new Map()
  active = ["read"]
  sent = []

  registerTool(definition) {
    this.tools.set(definition.name, definition)
    if (definition.defaultActive !== false && !this.active.includes(definition.name)) this.active.push(definition.name)
  }
  registerCommand(name, definition) { this.commands.set(name, definition) }
  on(name, handler) { this.handlers.set(name, handler); return () => this.handlers.delete(name) }
  getActiveTools() { return [...this.active] }
  setActiveTools(names) { this.active = [...new Set(names)] }
  sendUserMessage(text) { this.sent.push(text) }
  async emit(name, event, ctx) { return this.handlers.get(name)?.(event, ctx) }
}

/** 创建可编程授权和界面通知的 Pi 上下文。 */
function context(cwd) {
  const state = { allow: false, hasUI: true, confirmations: [], notices: [], idle: true }
  const controller = new AbortController()
  const ctx = {
    cwd, hasUI: true, signal: controller.signal, isIdle: () => state.idle,
    ui: {
      confirm: async (title, message, options) => {
        state.confirmations.push({ title, message, options })
        return state.allow
      },
      notify: (message, type) => state.notices.push({ message, type }),
    },
  }
  Object.defineProperty(ctx, "hasUI", { get: () => state.hasUI })
  return { ctx, state }
}

/** 验证 Pi 管理工具、授权、临时观测、空间刷新和释放的完整生命周期。 */
test("Pi 扩展在模拟宿主中完成授权游戏循环", async t => {
  const { cwd, log } = await serverFixture(t, { until: 1, spaces: [["jump", "noop"], ["jump"]] })
  const pi = new FakePi()
  extension(pi)
  const { ctx, state } = context(cwd)
  const signal = new AbortController().signal
  const execute = (name, params = {}, id = name + Math.random()) =>
    pi.tools.get(name).execute(id, params, signal, undefined, ctx)
  for (const name of ["gymcraft_list_environments", "gymcraft_status", "gymcraft_start", "gymcraft_stop"]) {
    assert.ok(pi.active.includes(name), name)
  }
  assert.equal(pi.active.includes("gymcraft_execute_action"), false)
  await execute("gymcraft_list_environments", {}, "list")
  assert.equal(log.lists, 1)
  await execute("gymcraft_status", {}, "status")
  assert.equal(log.lists, 1)

  state.allow = false
  const denied = await execute("gymcraft_start", { entity_uuid: "test", task: "MODEL_TASK" }, "start-denied")
  assert.match(denied.content[0].text, /未批准/)
  assert.equal(log.connects.length, 0)
  state.allow = true
  const started = await execute("gymcraft_start", { entity_uuid: "test", task: "MODEL_TASK" }, "start")
  assert.match(started.content[0].text, /已启动/)
  assert.equal(log.connects.length, 1)
  assert.equal(log.resets.length, 1)
  assert.equal(pi.sent.length, 0)
  assert.ok(pi.active.includes("gymcraft_execute_action"))
  assert.match(pi.tools.get("gymcraft_execute_action").description, /\/noop/)
  assert.equal(state.confirmations.at(-1).options.timeout, 60000)
  assert.ok(state.confirmations.at(-1).options.signal)

  const startResult = { role: "toolResult", toolName: "gymcraft_start", content: [{ type: "text", text: "STARTED" }] }
  const first = await pi.emit("context", { messages: [startResult] }, ctx)
  assert.match(first.messages.at(-1).content.at(-1).text, /STATE_0!/)
  assert.equal(startResult.content.length, 1)
  await pi.emit("message_end", { message: { role: "assistant", stopReason: "toolUse" } }, ctx)

  const action = await execute("gymcraft_execute_action", { actions: "/jump" }, "action")
  assert.match(action.content[0].text, /FEEDBACK_1!/)
  assert.equal(log.steps.length, 1)
  assert.equal(pi.active.includes("gymcraft_execute_action"), false)
  const terminal = await pi.emit("context", { messages: [{ role: "user", content: "summarize" }] }, ctx)
  assert.match(terminal.messages.at(-1).content, /STATE_1!/)
  await pi.emit("agent_settled", {}, ctx)
  const settled = await pi.emit("context", { messages: [{ role: "user", content: "hello" }] }, ctx)
  assert.equal(settled, undefined)

  state.allow = false
  await execute("gymcraft_stop", {}, "stop-denied")
  assert.equal(log.closes, 0)
  state.allow = true
  await execute("gymcraft_stop", {}, "stop")
  assert.equal(log.closes, 1)
  assert.ok(pi.active.includes("gymcraft_start"))
  assert.ok(pi.active.includes("read"))

  await pi.commands.get("gymcraft").handler("start --entity test MANUAL_TASK", ctx)
  assert.deepEqual(pi.sent, ["MANUAL_TASK"])
  assert.equal(log.resets.length, 2)
  assert.doesNotMatch(pi.tools.get("gymcraft_execute_action").description, /\/noop/)
  assert.match(pi.tools.get("gymcraft_execute_action").description, /\/jump/)
  await pi.emit("session_shutdown", {}, ctx)
  assert.equal(log.closes, 2)
  assert.ok(pi.active.includes("read"))
  assert.equal(pi.active.includes("gymcraft_execute_action"), false)
})

/** 无交互界面时启动失败关闭，不发送 Connect 或 Reset。 */
test("Pi 无 UI 授权失败关闭", async t => {
  const { cwd, log } = await serverFixture(t)
  const pi = new FakePi()
  extension(pi)
  const { ctx, state } = context(cwd)
  state.hasUI = false
  const result = await pi.tools.get("gymcraft_start").execute("no-ui", { entity_uuid: "test" },
    new AbortController().signal, undefined, ctx)
  assert.match(result.content[0].text, /未批准/)
  assert.equal(log.connects.length, 0)
  assert.equal(log.resets.length, 0)
  await pi.emit("session_shutdown", {}, ctx)
})
