---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-11-subagent-supervisor-source

[English](2026-12-11-subagent-supervisor-source.md) | 中文

## 概述

新增 subagent-supervisor 消息生产者类型，以 notice 形式承载巡检通知和验收提醒。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-11-subagent-supervisor-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-24-todo-reminder-source"
    after: "9e20518e8b8b6f658461b4acb75ae6ca95bde184603055b4f2c7cb1a64fd46f0"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-24-todo-reminder-source"
    after: "da70cc1970c0d932ecda845ef46b942f5a51976591b3e4795c522cedd9822c28"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-24-todo-reminder-source"
    after: "51e74ccd2301bae1c2a00a10836a0a705770fb1ce96ed6ae42be9c7d28cde8df"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-24-todo-reminder-source"
    after: "e73536026a272747af4da609124e02d7b29de3187b1e8f2f96c1661afb01fb67"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

仍为 Session 格式 V4。当前读取器保留所有既有来源类型与事件字段。已发布的 V4 读取器接受用户与开发者消息中非空的未知生产者类型，保留其 notice 摘要与文本，并正常推导模型历史，因此启用监工时写入的 Session 在组合包关闭或移除后仍可读取。同样的来源对象可出现在排队的收件箱消息或标题请求消息中，不改变事件判别字段、头部或既有来源含义。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/session/session-format-v3-to-v4/tests/attribution.spec.ts packages/session/session-format-v3-to-v4/tests/message-sources.spec.ts（12 个测试通过）；pnpm exec vitest run packages/guard/subagent-supervisor（2 个文件，38 个测试通过）。

<a id="dev-note"></a>
## 开发备注

无。
