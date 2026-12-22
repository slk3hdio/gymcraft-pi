import type { GameFrame } from "gymcraft-llm"

/** 当前请求唯一观测块的明确边界，正文只来自最新真实观测。 */
export function observationBlock(frame: GameFrame): string {
  return "\n<gymcraft-observation frame=" + frame.id + ">\n" + (frame.initial ?? frame.state) +
    "\n</gymcraft-observation>"
}

/** 将观测注入 Pi 请求副本，不修改持久化消息或其他工具结果。 */
export function injectPiObservation<T extends { role: string; content?: unknown }>(messages: T[],
  frame?: GameFrame): T[] {
  if (!frame || !messages.length) return frame && !messages.length ? [fallback(frame) as unknown as T] : messages
  const last = messages.at(-1)!
  if (last.role === "user") return [...messages.slice(0, -1), appendText(last, observationBlock(frame))]
  const trailing = trailingToolResults(messages)
  if (trailing === 1 && isGameResult(last)) {
    return [...messages.slice(0, -1), appendText(last, observationBlock(frame))]
  }
  return [...messages, fallback(frame) as unknown as T]
}

/** 计算末尾连续工具结果数量，多组结果时不能安全选择拼接目标。 */
function trailingToolResults(messages: { role: string }[]): number {
  let count = 0
  for (let index = messages.length - 1; index >= 0; index--) {
    if (!isToolResult(messages[index])) break
    count++
  }
  return count
}

/** 判断消息是否为 Pi 或通用聊天协议的工具结果。 */
function isToolResult(message: { role: string }): boolean {
  return message.role === "toolResult" || message.role === "tool"
}

/** 仅允许扩充本扩展的游戏工具结果。 */
function isGameResult(message: { role: string }): boolean {
  if (!isToolResult(message)) return false
  const value = message as { toolName?: unknown; name?: unknown }
  const name = value.toolName ?? value.name
  return typeof name === "string" && name.startsWith("gymcraft_")
}

/** 在字符串或内容块数组末尾追加文本，保持消息角色和其他字段。 */
function appendText<T extends { content?: unknown }>(message: T, text: string): T {
  if (typeof message.content === "string") return { ...message, content: message.content + text }
  if (Array.isArray(message.content)) {
    return { ...message, content: [...message.content, { type: "text", text }] }
  }
  return { ...message, content: [{ type: "text", text }] }
}

/** 其他工具或多结果场景使用仅本次请求可见的用户角色观测。 */
function fallback(frame: GameFrame) {
  return { role: "user", content: [{ type: "text", text: observationBlock(frame).trimStart() }], timestamp: Date.now() }
}
