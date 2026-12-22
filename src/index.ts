import type { ExtensionAPI, ExtensionContext, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent"
import { Type } from "typebox"
import { SessionController, type ConfirmationOutcome, type ConfirmationRequest } from "gymcraft-llm"
import { injectPiObservation } from "./context.js"

const ACTION_TOOL = "gymcraft_execute_action"
const CONFIRM_TIMEOUT = 60_000

type ConfirmContext = ExtensionContext | ExtensionToolContext
type Confirmer = (request: ConfirmationRequest, signal: AbortSignal) => Promise<ConfirmationOutcome>

/** GymCraft Pi 扩展入口；每个扩展实例只持有当前会话的一局游戏。 */
export default function gymcraft(pi: ExtensionAPI): void {
  let controller: SessionController | undefined
  let directory: string | undefined
  let terminalSummaryPending = false
  let commandId = 1
  const confirmers = new Map<string, Confirmer>()

  /** 按调用 ID 选择当前命令或工具的用户交互上下文。 */
  function controllerFor(ctx: ConfirmContext): SessionController {
    if (controller && directory !== ctx.cwd) {
      void controller.dispose()
      controller = undefined
    }
    if (!controller) {
      directory = ctx.cwd
      controller = new SessionController({
        directory: ctx.cwd,
        confirm: (request, signal) => confirmers.get(request.requestId)?.(request, signal) ?? Promise.resolve("unavailable"),
        hooks: {
          onActiveChange: active => refreshAction(active),
          onGameChange: game => {
            if (!game) {
              terminalSummaryPending = false
              refreshAction(false)
            }
          },
        },
      })
    }
    return controller
  }

  /** 读取当前工具集，仅增删游戏动作工具，其他扩展的变化保持原样。 */
  function refreshAction(active: boolean): void {
    const current = pi.getActiveTools()
    const has = current.includes(ACTION_TOOL)
    if (active && controller?.currentGame && !controller.currentGame.snapshot().done) {
      pi.registerTool(actionDefinition(controller.currentGame.actionDescription))
      if (!has) pi.setActiveTools([...current, ACTION_TOOL])
    } else if (has) pi.setActiveTools(current.filter(name => name !== ACTION_TOOL))
  }

  /** 通过 Pi 原生确认框展示精确影响，缺席 UI、超时和取消均拒绝。 */
  async function confirmWith(ctx: ConfirmContext, request: ConfirmationRequest,
    signal: AbortSignal): Promise<ConfirmationOutcome> {
    if (!ctx.hasUI) return "unavailable"
    const title = request.operation === "start" ? "允许本次 GymCraft 启动？" : "允许本次 GymCraft 停止？"
    const details = request.operation === "start"
      ? `服务：${request.address}\n实体：${request.entityUuid}\n任务：${request.task}\n` +
        `Reset：${JSON.stringify(request.resetOptions)}\n${request.impact}`
      : `实体：${request.entityUuid}\n当前步数：${request.steps}\n${request.impact}`
    return ctx.ui.confirm(title, details, { signal, timeout: CONFIRM_TIMEOUT })
  }

  /** 为一次命令或工具调用登记确认上下文，调用结束立即移除。 */
  async function withConfirmation<T>(id: string, ctx: ConfirmContext, run: () => Promise<T>): Promise<T> {
    confirmers.set(id, confirmWith.bind(undefined, ctx))
    try {
      return await run()
    } finally {
      confirmers.delete(id)
    }
  }

  /** 返回纯文本工具结果，details 不保存观测帧。 */
  function result(text: string) {
    return { content: [{ type: "text" as const, text }], details: {} }
  }

  /** 创建当前动作空间的工具定义，同名重注册会替换旧说明和执行器。 */
  function actionDefinition(description: string): ToolDefinition {
    return {
      name: ACTION_TOOL,
      label: "GymCraft Action",
      description,
      parameters: Type.Object({ actions: Type.String({ description: "One /command per line" }) }),
      defaultActive: false,
      executionMode: "sequential",
      async execute(toolCallId, params: { actions: string }, signal, _onUpdate, ctx) {
        const game = controllerFor(ctx)
        const executed = await game.execute(params.actions, toolCallId, signal)
        if (executed.ended) terminalSummaryPending = true
        return result(executed.feedback)
      },
    }
  }

  /** 注册四个管理工具，停止后它们仍可继续调用。 */
  function managementTool(name: string, description: string, parameters: ToolDefinition["parameters"],
    execute: ToolDefinition["execute"]): void {
    pi.registerTool({ name, label: name, description, parameters, executionMode: "sequential", execute })
  }

  managementTool("gymcraft_list_environments",
    "List environments at the configured project address without connecting or resetting.", Type.Object({}),
    async (_id, _params, signal, _update, ctx) => result(JSON.stringify(await controllerFor(ctx).listEnvironments(signal))))
  managementTool("gymcraft_status",
    "Read this session's GymCraft phase, entity, steps and end reason without an RPC.", Type.Object({}),
    async (_id, _params, _signal, _update, ctx) => result(JSON.stringify(controllerFor(ctx).status())))
  managementTool("gymcraft_start",
    "Request one user-approved GymCraft start. Approval is required every time and resets once after approval.",
    Type.Object({
      entity_uuid: Type.Optional(Type.String({ description: "Full entity UUID; otherwise use project configuration" })),
      task: Type.Optional(Type.String({ description: "Task for this run" })),
    }),
    async (id, params: { entity_uuid?: string; task?: string }, signal, _update, ctx) => {
      const game = controllerFor(ctx)
      const started = await withConfirmation(id, ctx, () => game.start({
        entityUuid: params.entity_uuid, task: params.task, requestId: id,
      }, signal))
      if (started.ok) terminalSummaryPending = false
      return result(started.message)
    })
  managementTool("gymcraft_stop",
    "Request one separate user-approved stop. Waits for in-flight actions and closes without reset.", Type.Object({}),
    async (id, _params, signal, _update, ctx) => {
      const stopped = await withConfirmation(id, ctx,
        () => controllerFor(ctx).stop({ requestId: id }, signal))
      if (stopped.ok) terminalSummaryPending = false
      return result(stopped.message)
    })

  pi.registerTool(actionDefinition("Run one ordered GymCraft action batch. Available after an approved start. " +
    "Use one /command per line, for example /timeout 8, /jump and /noop when supported."))

  pi.registerCommand("gymcraft", {
    description: "GymCraft: list | status | start [--entity UUID] [task] | stop",
    handler: async (args, ctx) => {
      const game = controllerFor(ctx)
      if (args.trim() === "list") {
        ctx.ui.notify(JSON.stringify(await game.listEnvironments(ctx.signal)), "info")
        return
      }
      if (args.trim() === "status" || !args.trim()) {
        ctx.ui.notify(JSON.stringify(game.status()), "info")
        return
      }
      if (args.trim() === "stop") {
        const id = "command-stop-" + commandId++
        const stopped = await withConfirmation(id, ctx, () => game.stop({ requestId: id }, ctx.signal))
        ctx.ui.notify(stopped.message, stopped.ok ? "info" : "warning")
        return
      }
      const match = /^start(?:\s+--entity\s+(\S+))?(?:\s+([\s\S]*))?$/.exec(args.trim())
      if (!match) {
        ctx.ui.notify("Usage: /gymcraft list | status | start [--entity UUID] [task] | stop", "warning")
        return
      }
      if (!ctx.isIdle()) throw Error("请在 Agent 空闲时手动启动 GymCraft")
      const id = "command-start-" + commandId++
      const started = await withConfirmation(id, ctx, () => game.start({
        entityUuid: match[1], task: match[2], requestId: id,
      }, ctx.signal))
      if (started.ok) {
        terminalSummaryPending = false
        const task = game.currentGame?.task
        if (task) pi.sendUserMessage(task)
      }
      ctx.ui.notify(started.message, started.ok ? "info" : "warning")
    },
  })

  pi.on("context", async (event) => {
    const game = controller?.currentGame
    if (!game) return undefined
    if (game.snapshot().done && !terminalSummaryPending) return undefined
    return { messages: injectPiObservation(event.messages, game.currentFrame()) }
  })

  pi.on("message_end", async event => {
    if (event.message.role !== "assistant" || event.message.stopReason === "error" || event.message.stopReason === "aborted") return
    const game = controller?.currentGame
    const frame = game?.currentFrame()
    if (game && frame) game.acknowledge(frame.id)
  })

  pi.on("agent_settled", async () => {
    if (controller?.currentGame?.snapshot().done) terminalSummaryPending = false
  })

  pi.on("session_start", async () => {
    terminalSummaryPending = false
  })

  pi.on("session_shutdown", async () => {
    confirmers.clear()
    refreshAction(false)
    const current = controller
    controller = undefined
    directory = undefined
    terminalSummaryPending = false
    await current?.dispose()
  })
}
