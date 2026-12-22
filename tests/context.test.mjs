import test from "node:test"
import assert from "node:assert/strict"
import { injectPiObservation, observationBlock } from "../dist/context.js"

const frame = { id: 7, step: 2, tick: "9", action: "/jump", details: "", state: "STATE_2", initial: undefined }

/** 验证唯一游戏结果可扩充，其他工具和多个结果使用临时用户消息。 */
test("Pi 观测只修改请求副本并保持工具配对", () => {
  const game = { role: "toolResult", toolName: "gymcraft_execute_action", content: [{ type: "text", text: "FEEDBACK" }] }
  const original = [{ role: "assistant", content: [] }, game]
  const injected = injectPiObservation(original, frame)
  assert.equal(game.content.length, 1)
  assert.equal(injected.at(-1).content.at(-1).text, observationBlock(frame))
  const other = { role: "toolResult", toolName: "read", content: [{ type: "text", text: "FILE" }] }
  const mixed = injectPiObservation([game, other], frame)
  assert.equal(other.content[0].text, "FILE")
  assert.equal(other.content.length, 1)
  assert.equal(mixed.at(-1).role, "user")
  assert.match(mixed.at(-1).content[0].text, /STATE_2/)
  const user = { role: "user", content: "continue" }
  const continued = injectPiObservation([user], frame)
  assert.match(continued[0].content, /^continue\n<gymcraft-observation/)
  assert.equal(user.content, "continue")
  assert.equal(injectPiObservation([user], undefined)[0], user)
})
