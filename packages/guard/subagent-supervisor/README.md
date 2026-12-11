---
description: "Keep the lead agent working while subagents run, check on long-running subagents, and ask for a review of finished subagent output."
kind: "package-reference"
---

# @deepseek-ai/dsh-subagent-supervisor

English | [中文](README.zh.md)

## Overview

An optional bundle with one Host plugin and its settings page on the Web **Plugins** page. It watches the subagents of every parent agent and acts at three points:

1. **Wait guard.** A parent's `wait_agent` call is refused with a model-facing reason while it has independent work. With an enabled Team task board, the call is refused while an unowned `pending` task is `ready`; the reason lists those tasks and asks the parent to claim one. Once every remaining task is blocked by or assigned to running work, waits pass. `maxBoardDenials` caps consecutive refusals, and any other tool call resets the count. Without a task board, a wait is refused when the parent ran no tool of its own since its children started or since its last wait, at most `maxNudgesPerChild` times per running child. Tools matching `idleTools` (such as `subagent`, `wait_agent`, `list_agents`, `send_message`) do not count as work; the spawning tools are listed because their call settles after the child starts.
2. **Watchdog.** While a parent's `wait_agent` call is executing (in full-effort mode, also while the parent is in the middle of a turn, because that mode keeps it out of waits), a child that has run for a multiple of `childCheckIntervalMs`, reached `maxChildStepsWarn` model steps, or `maxChildCompactionsWarn` context compactions produces a check-in notice in the parent's inbox. The insertion ends a wait in progress, or reaches a working parent at its next step, so the parent can spot-check the child's files, ask for status, or interrupt it. Each child run gets at most `maxWatchdogAlertsPerChild` notices.
3. **Review reminder.** When a child run ends, the parent's inbox receives a notice asking it to verify the output before accepting it. The notice flags a non-`completed` stop reason, an empty final reply, a reply shorter than `minOutputChars`, and context compactions. Only a non-`completed` stop, an empty reply, or a compaction adds the full substance checklist; otherwise the notice is one line, because a short reply is often the status line the brief asked for.
4. **Full-effort mode** (`busyMode`, off by default). For deployments where the lead's model would otherwise sit idle while subagents run. While it is on: an idle `wait_agent` is held after every child start and every finished wait, not once per child, up to `busyMaxHolds` holds in a row (any working tool call or new child resets the count), and a task board with nothing claimable falls through to the same check; a wait that lasts `busyWaitSliceMs` is ended once with a "find work" notice listing the running children, and every such notice since the lead last worked or started a child doubles the next slice; and a `subagent`/`subagent_fork` call refused because every slot is taken gets a request to start on that brief itself. Once the lead uses up its holds without working, its waits pass unheld until it works again, and the doubling slices (2, 4, 8 minutes at the default) keep checking it at a bounded cost. The mode works with `waitGuard` off, and its timer runs with `watchdog` off. Expect more lead model steps.

Notices carry the `subagent-supervisor` message source with the `notice` form. They are inserted into the next step without starting a turn; the subagent runtime's own completion message wakes an idle parent.

## Use this package

The bundle is shipped with the installation and listed among the optional bundles. Switch it on from **Plugins**, or add it to a profile's bundles:

```json
{ "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "@deepseek-ai/dsh-subagent-supervisor"] } } }
```

Every field except `idleTools` is volatile: edits on the bundle page, or in the profile's `cordis.patch.yml`, apply without a restart.

```yaml
- id: subagent-supervisor
  name: '@deepseek-ai/dsh-subagent-supervisor'
  config:
    enabled: true                 # master switch
    waitGuard: true               # refuse idle wait_agent calls
    maxNudgesPerChild: 1          # without a task board: refusals per running child
    maxBoardDenials: 3            # with a task board: consecutive refusals
    watchdog: true
    childCheckIntervalMs: 600000  # 0 turns time-based check-ins off
    maxChildStepsWarn: 60         # 0 turns the step check-in off
    maxChildCompactionsWarn: 1    # 0 turns the compaction check-in off
    maxWatchdogAlertsPerChild: 3
    enableReviewReminder: true
    minOutputChars: 30            # 0 turns the short-reply flag off
    busyMode: false               # full-effort mode
    busyWaitSliceMs: 120000       # 0 turns wait slicing off
    busyMaxHolds: 2               # held idle waits in a row in full-effort mode
    idleTools: [subagent, subagent_fork, wait_agent, list_agents, send_message, list_subagent_models, team_task_list, team_task_get, todo_write]
```

## Model experience

A refused wait is an error result of the `wait_agent` call naming the running children (elapsed time, steps, compactions), the subagent slots in use, and, with a task board, the claimable task ids and subjects. Check-in notices and review notices with strong warning signs are user messages of a few hundred tokens each; other review notices are one line. The wait guard adds at most one extra model step per refusal; the watchdog adds one step per check-in, bounded by `maxWatchdogAlertsPerChild` per child run. Nothing is added to the system prompt or the tool catalog, so the request-cache prefix is unchanged.

## Known limitations and deferred work

- The review reminder cannot see the child's brief, so it cannot detect copied source material itself; it asks the parent to check.
- Step counts come from `agent/pre-step` of local children; external providers report no steps or compactions.
- Copy is English and Simplified Chinese; other UI languages fall back to English.
