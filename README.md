# dsh-subagent-picker

在输入栏（模型选择器旁边）加一个「子智能体」选择器，让用户主动决定本会话由谁执行任务，而不再只靠后台模型自动调度。

仓库地址：<https://github.com/winston-hoo/dsh-subagent-picker>

## 功能

- 输入栏右侧新增 `子智能体：自动 / Codex / Claude Code / 关闭` 下拉选择器。
- 选择按会话保存（每个会话互不影响），刷新页面后仍然保留。
- 选择结果同时作用于两处：
  1. **系统提示词**：在所选会话的系统提示末尾注入一段强制委派指令。
  2. **工具守卫**：通过 `tools.guard` 在工具执行前拦截，确保主模型真的照做。

| 模式 | 效果 |
| --- | --- |
| 自动调度（默认） | 不注入任何指令、不拦截任何工具，保持 DSH 默认行为。 |
| Codex 子智能体 | 主模型必须把完整任务交给 `subagent_codex`，不得自己先做别的；完成后转达结果。 |
| Claude Code 子智能体 | 同上，交给 `subagent_claude_code`。 |
| 关闭子智能体 | 主模型不得调用任何 `subagent*` 委派工具，由自己直接完成任务。 |

强制模式下会放行 `ask_user_question`，方便主模型在委派前向你澄清关键信息；若所选子智能体工具在当前环境不可用（例如对应 CLI 未安装），守卫不会把主模型锁死，而是由提示词要求它如实报告失败。

**选择器在线保护**：宿主只在收到该会话选择器组件的近期心跳（15 秒内）时才执行非自动模式。选择器被卸载、页面关闭、组件崩溃或停用插件后，模式会自动回退到「自动调度」，不会再出现“按钮没了但主智能体仍被锁死”的情况。

## 安装

环境要求：DSH Desktop `0.4.0-alpha.1`（已实测）；运行测试需要 Node.js `>= 22.13.0`。

```bash
git clone https://github.com/winston-hoo/dsh-subagent-picker.git
```

```bash
# 在 DSH 里用 plugin_manager 安装本地目录即可：
plugin_manager action=install_bundle target=<克隆目录的绝对路径>
```

或把它放进 profile 的 `node_modules` 并在 `cordis.patch.yml` 增加：

```yaml
- id: subagent-picker
  name: dsh-subagent-picker
```

## 使用

打开任意会话，在输入栏模型选择器左侧会出现 `子智能体：自动 ⌄`。点击后选择：

- **自动调度**：恢复默认，由主模型自行决定是否使用子智能体。
- **Codex 子智能体**：下一步起主模型会把你的请求整体交给 Codex。
- **Claude Code 子智能体**：交给 Claude Code。
- **关闭子智能体**：禁止委派。

选择是会话级的，不同会话可以设置不同模式。

## 数据位置

- 选择状态：`<DSH_HOME>/subagent-picker.json`（默认 `~/.dsh/subagent-picker.json`），结构为 `{ "sessions": { "<sessionId>": "codex" } }`，`auto` 不落盘。
- 本地 API：`POST /dsh-subagent-picker/api`，请求体 `{ "op": "get" | "set" | "alive" | "bye", "sessionId": "...", "mode"?: "auto" | "codex" | "claude" | "off" }`，仅允许本机地址访问。`alive` 为选择器在线心跳，`bye` 为组件卸载/页面关闭通知；`get`、`set` 也会刷新心跳。

## 说明

- 强制委派模式下，主模型在该会话内只负责「把任务交给子智能体 + 转达结果」，时间线维护、读文件、改代码、跑命令都由子智能体完成。
- 该模式对主智能体生效（`agent.id` 对应的会话）；子智能体内部的工具调用不会命中同一会话的模式。
- 主模型调用子智能体工具后得到的是启动回执而非结果，完成通知会由运行时在新的轮次送达，提示词里已要求主模型调用后结束本轮、不轮询。
- 选择器组件只读取 slot 的标准 `sessionId` 属性，不调用 `props.useSession()`（它是必须带 selector 的 hook；无参调用会让 slot 崩溃并被 DSH 从输入栏移除）。若以后扩展组件，请保持所有 hook 在组件顶层无条件调用。

## 故障恢复

- 选择器消失且无法切回时：先刷新页面；仍不行则在插件管理中停用并重新启用本插件（需要重启 DSH 生效），或删除 `<DSH_HOME>/subagent-picker.json` 后刷新页面，即可回到自动调度。
- 旧版本的选择器崩溃问题已修复；新版本即使选择器意外不在线，15 秒内也会自动回退到自动调度，不再阻塞主智能体。

## 测试

```bash
npm test
```

单元测试（11 项，`tests/host.test.mjs` + `tests/client.test.mjs`）覆盖：自动模式放行、关闭模式拦截所有 `subagent*` 与 `workflow`、Codex / Claude 强制模式放行所选工具并拒绝其他工具、所选工具不可用时不锁死会话、未知会话回退到自动模式、无心跳时不强制执行、心跳 15 秒过期后自动回退、`bye` 立即失效、`get` / `set` 刷新在线状态；客户端选择器只读 `sessionId` 且从不调用 `useSession()`、hook 数量跨会话稳定、挂载立即发送 `alive` 并每 4 秒重发、卸载发送 `bye`、无会话 ID 时禁用且不发请求。

在 DSH Desktop 中的实测结果：

- 选择器出现在输入栏模型选择器左侧，菜单四项可切换；刷新页面后选择保留。
- 选择 Codex 后，主模型对该会话的第一步工具调用为 `subagent_codex`，子智能体返回结果并由主模型转达。
- 选择关闭后，即使直接要求主模型调用 `subagent_fork`，主模型也按指令拒绝委派并自行回答。
- 选择 Claude Code 后，主模型确实调用了 `subagent_claude_code`。实测时本机 Claude Code 子智能体进程在查询阶段以 `invalid-result / exit code 1` 退出，主模型如实转达了该失败；这属于 Claude Code 后端本身的问题，选择器路由正常。
