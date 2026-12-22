# GymCraft Pi

适配 `@earendil-works/pi-coding-agent@1.10.0` 的 GymCraft 扩展。提供 `/gymcraft` 命令、四个管理工具及运行期 `gymcraft_execute_action`，运行时无需 Python、模型代理或额外进程。

## 安装

```sh
pi install /absolute/path/gymcraft-pi-0.1.0.tgz
```

开发时可直接加载编译入口：

```sh
pi -e /absolute/path/gymcraft-pi/dist/index.js
```

包内已编入 `gymcraft-llm` 和 GymCraft TS SDK。gRPC、protobuf、Nunjucks、TOML 与 TypeBox 是 npm 运行依赖，Pi SDK 由宿主提供。

## 配置与命令

扩展只读取 `ctx.cwd` 下的 `.gymcraft/environment.toml` 和 `.gymcraft/llm.toml`，读取与列举不会创建文件。

```text
/gymcraft list
/gymcraft status
/gymcraft start [--entity <UUID>] [任务]
/gymcraft stop
```

手动 start 要求 Agent 空闲，确认成功后只调用一次 `pi.sendUserMessage(task)`。模型调用 `gymcraft_start` 不会重复提交任务。实体优先取显式参数，其次取 `environment.entity_uuid`，不会自动选择空闲环境。

## 模型工具

- `gymcraft_list_environments()`：仅查询配置地址。
- `gymcraft_status()`：只读当前会话状态，不发 RPC。
- `gymcraft_start({ entity_uuid?, task? })`：每次通过 `ctx.ui.confirm` 获得批准后执行一次 Connect 和 Reset。
- `gymcraft_stop()`：每次单独确认，等待在途动作后 CloseSession，不 reset。
- `gymcraft_execute_action({ actions })`：仅在运行中启用，每批只 Step 一次。

确认框超时 60 秒，取消、拒绝、无 UI 均失败关闭。动作工具使用 `executionMode: "sequential"`，每局按动作空间同名重注册，其他工具的启用状态不受影响。

观测只通过 `context` 事件修改当前请求副本。工具历史保留 feedback，最新状态附在请求末尾；成功助手消息结束时才确认首帧。`session_shutdown` 会释放连接。

## 开发

需要相邻的 `gymcraft-llm` 仓库（TS 包位于 `gymcraft-llm/packages/typescript`）和 `withme/src/main/typescript`。先构建 SDK 与公共包，再执行：

```sh
npm ci
npm test
npm pack
```

测试使用模拟 Pi API 和真实本地模拟 gRPC 服务，覆盖授权、重启动空间刷新、终局、双工具列表隔离和会话释放，无需模型密钥或 Minecraft 服务器。`npm run test:host` 另外启动 Pi 1.10.0 的真实 RPC 循环，以脚本模型完成两次授权、一次 Reset、一次 Step 和一次 CloseSession。

## 发布

- 推送到 `master` 或提交 PR 时，[CI 工作流](.github/workflows/ci.yml) 会把相邻的 `slk3hdio/gymcraft` 与 `slk3hdio/gymcraft-llm` 检出到 `deps/` 并链接成锁文件期望的同级目录，在 Node.js 22 下构建两个本地依赖后执行 `npm ci` 与 `npm test`。
- 发布时先更新 `package.json` 的 `version` 并提交，再推送同名标签：`git tag v0.1.1 && git push origin v0.1.1`。[Release 工作流](.github/workflows/release.yml) 校验 tag 与 `package.json` 版本一致后重新测试、打包，发布到 npm，并创建附带 `.tgz` 与 `SHA256SUMS.txt` 的 GitHub Release。
- npm 发布默认使用 OIDC Trusted Publishing，仓库无需长期 token（npmjs.com 已登记仓库 `slk3hdio/gymcraft-pi`、workflow `release.yml`）；若仓库设置了 `NPM_TOKEN` secret 则优先使用它，仅用于首次引导发布。注意：npmjs.com 上的 Trusted Publisher 必须勾选 **Allow npm publish**（默认只有 `npm stage publish` 权限，直接发布会报 403）；全新包首次发布会先显示 `0.0.0-stage` 占位版本，待 npm 自动校验完成后正式版本才可见。

