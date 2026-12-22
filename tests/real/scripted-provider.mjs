import { writeFileSync } from "node:fs"
import { createAssistantMessageEventStream, getCurrentTools } from "@earendil-works/pi-ai"

let requestId = 0
const requests = []

/** 真实 Pi 循环的脚本模型：依次启动、动作、停止并完成回答。 */
export default function scriptedProvider(pi) {
  pi.registerProvider("scripted", {
    baseUrl: "http://127.0.0.1",
    apiKey: "$SCRIPTED_API_KEY",
    api: "scripted",
    models: [{
      id: "game-loop", name: "Scripted Game Loop", reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 4096,
    }],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream()
      const index = requestId++
      requests.push({ messages: context.messages, tools: getCurrentTools(context.messages) })
      writeFileSync(process.env.GYMCRAFT_PI_REQUEST_LOG, JSON.stringify(requests, null, 2))
      const output = {
        role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "pending", timestamp: Date.now(),
      }
      queueMicrotask(() => {
        stream.push({ type: "start", partial: output })
        if (index < 3) {
          const call = index === 0 ? { name: "gymcraft_start", arguments: { entity_uuid: "test", task: "RPC_TASK" } }
            : index === 1 ? { name: "gymcraft_execute_action", arguments: { actions: "/jump" } }
              : { name: "gymcraft_stop", arguments: {} }
          const toolCall = { type: "toolCall", id: "rpc-call-" + index, ...call }
          output.content.push(toolCall)
          output.stopReason = "toolUse"
          stream.push({ type: "toolcall_start", contentIndex: 0, partial: output })
          stream.push({ type: "toolcall_end", contentIndex: 0, toolCall, partial: output })
          stream.push({ type: "done", reason: "toolUse", message: output })
        } else {
          output.content.push({ type: "text", text: "RPC_DONE" })
          output.stopReason = "stop"
          stream.push({ type: "text_start", contentIndex: 0, partial: output })
          stream.push({ type: "text_end", contentIndex: 0, content: "RPC_DONE", partial: output })
          stream.push({ type: "done", reason: "stop", message: output })
        }
        stream.end()
      })
      return stream
    },
  })
}
