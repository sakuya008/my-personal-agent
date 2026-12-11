---
description: "子智能体运行时让主智能体继续推进工作，巡检长时间运行的子智能体，并在子智能体完成后提醒验收产出。"
kind: "package-reference"
---

# @deepseek-ai/dsh-subagent-supervisor

[English](README.md) | 中文

## 概述

一个可选组合包，包含一个 Host 插件和它在 Web **插件**页上的配置页。它跟踪每个父 Agent 的子智能体，在三个时点介入：

1. **防摸鱼（拦截空等）。** 父 Agent 有可独立推进的工作时，它的 `wait_agent` 调用会被拒绝，并返回面向模型的原因。启用 Team 任务板时，只要存在无负责人、`ready` 且 `pending` 的任务就拒绝，原因中列出这些任务并要求认领；剩余任务都被运行中的工作阻塞或已分配后放行。`maxBoardDenials` 限制连续拒绝次数，调用其他工具会重新计数。未启用任务板时，若父 Agent 自子任务启动或上次等待结束后没有调用过自己的工具，就拒绝等待，每个运行中的子智能体最多 `maxNudgesPerChild` 次。匹配 `idleTools` 的工具（如 `subagent`、`wait_agent`、`list_agents`、`send_message`）不算干活；派生工具也在其中，因为它的调用在子智能体启动之后才结束。
2. **空转巡检。** 父 Agent 的 `wait_agent` 正在执行时（全力模式下父 Agent 正在执行回合时也算，因为该模式让它少等待），若子智能体运行时间达到 `childCheckIntervalMs` 的整数倍、模型步数达到 `maxChildStepsWarn`、或上下文压缩达到 `maxChildCompactionsWarn` 次，就向父 Agent 收件箱投递一条巡检通知。插入会结束正在进行的等待，或在正在干活的父 Agent 下一步送达，父 Agent 随即可以抽查文件、询问进度或中止子智能体。每次子智能体运行最多 `maxWatchdogAlertsPerChild` 条通知。
3. **完成验收提醒。** 子智能体运行结束时，父 Agent 收件箱收到一条通知，要求先核实产出再接受。通知会标出非 `completed` 的停止原因、空的最终回复、短于 `minOutputChars` 的回复以及上下文压缩。只有非 `completed` 停止、空回复或发生过压缩时才附完整的内容核查清单；其余情况只有一行，因为短回复往往就是任务要求的状态行。
4. **全力模式**（`busyMode`，默认关闭）。适合子智能体运行时主模型本来会闲着的部署。开启后：子智能体每次启动、每次等待结束后，主智能体没干活就调用 `wait_agent` 都会被拦截（不再是每个子智能体只拦一次），最多连续 `busyMaxHolds` 次，调用干活的工具或派出新子智能体后重新计数；启用任务板但没有可认领任务时也走同样的检查；一次等待持续 `busyWaitSliceMs` 就被打断一次，并收到列出运行中子智能体的“找活干”通知，自上次干活或派出子智能体以来每收到一次通知，下一次打断的间隔就翻倍；`subagent`/`subagent_fork` 因名额已满被拒时，结果里会要求主智能体自己先接手这份任务。主智能体用完连续拦截次数仍没干活时，在它再次干活前等待不再被拦截，但仍按翻倍的间隔（默认 2、4、8 分钟……）打断提醒，调用次数有上限。关闭 `waitGuard` 时本模式照样生效，关闭 `watchdog` 时计时器照样运行。主模型的步数会增加。

通知使用 `subagent-supervisor` 消息来源和 `notice` 形式，插入下一步而不启动新轮次；空闲父 Agent 由子智能体运行时自己的完成消息唤醒。

## 使用本包

本组合包随安装提供，列在可选组合包中。在**插件**页打开，或加入 profile 的 bundles：

```json
{ "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "@deepseek-ai/dsh-subagent-supervisor"] } } }
```

除 `idleTools` 外所有字段都是 volatile：在组合包页面或 profile 的 `cordis.patch.yml` 中修改后无需重启即生效。字段及默认值见[英文 README](README.md#use-this-package)。

## 模型体验

被拒绝的等待是 `wait_agent` 的错误结果，列出运行中的子智能体（耗时、步数、压缩次数）、已占用的子智能体槽位，以及任务板模式下可认领的任务 id 与标题。巡检通知和带强警告信号的验收通知是各几百 token 的用户消息，其余验收通知只有一行。每次拒绝最多多一步模型调用；每条巡检通知多一步，每次子智能体运行受 `maxWatchdogAlertsPerChild` 限制。不改动系统提示词和工具目录，请求缓存前缀不变。

## 已知限制与延期工作

- 验收提醒看不到子智能体的任务说明，无法自行判断是否照抄原文，只能要求父 Agent 检查。
- 步数来自本地子智能体的 `agent/pre-step`；外部 provider 不报告步数和压缩。
- 文案只有英文和简体中文，其他界面语言回退到英文。
