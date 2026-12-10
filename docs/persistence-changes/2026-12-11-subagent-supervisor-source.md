---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-11-subagent-supervisor-source

English | [中文](2026-12-11-subagent-supervisor-source.zh.md)

## Summary

Adds the subagent-supervisor message producer kind using notice form for wait-guard check-ins and review reminders.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

This remains Session format V4. Current readers retain every existing source kind and event field. Released V4 readers accept nonempty unknown producer kinds in user and developer messages, preserve their notice summary and text, and derive model history normally, so a Session written with the supervisor enabled stays readable after the bundle is disabled or removed. The same source objects may occur in queued inbox or title-request messages without altering event discriminators, headers, or existing source meanings.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/session/session-format-v3-to-v4/tests/attribution.spec.ts packages/session/session-format-v3-to-v4/tests/message-sources.spec.ts (12 tests passed); pnpm exec vitest run packages/guard/subagent-supervisor (2 files, 38 tests passed).

<a id="dev-note"></a>
## Dev Note

None.
