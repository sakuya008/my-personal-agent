# my-personal-agent-tui

Captura 的终端界面，以 dsh 插件组合包的形式安装到 `tui` profile，不修改 dsh 核心。界面用 [Ink](https://github.com/vadimdemedes/ink)（React 的终端渲染器）绘制，进程内直接驱动 dsh 的 Agent、审批、权限预设、斜杠命令与会话服务。

## 安装与启动

```sh
# 在仓库根目录；需要 PATH 上有 pnpm
zzx plugin --profile tui add ./plugins/tui
zzx                    # 不带参数即进入终端界面，等同 zzx tui
zzx --continue         # 恢复本目录最近一段对话（也可用 zzx -c）
zzx --resume <session> # 恢复指定会话（也可用 zzx -r <session>）
```

插件以 `link:` 方式安装，修改 `src/` 后重启即生效。profile 位于 `$DSH_HOME/profiles/tui`，组合包为 `@deepseek-ai/dsh-base` 加本插件；模型路由（`llm-pi-ai`）、默认模型（`agent-default-model`）、MCP 服务（`mcp-manager`）与无子代理默认偏好由 `src/web-config.ts` 自动继承自 `$DSH_HOME/profiles/web/cordis.patch.yml`，网页端设置页修改后重启 `zzx` 即可生效。会话与网页端共用 `$DSH_HOME/sessions`。

## 功能

| 区域 | 内容 |
|---|---|
| 头部 | ANSI Shadow 字符画 “CAPTURA”（铂金象牙银到冷静钢蓝渐变）、名称、模型与推理强度、工作目录 |
| 对话 | 用户消息（含图片/文件附件标签）、Markdown 渲染的回复（含对齐的表格）、图片内联 24-bit TrueColor 半块缩略图（`▀`）、折叠/可展开的思考摘要、工具调用（名称、关键参数、输出前三行或完整输出）、回合结束的文件改动摘要（`workspace-changes`）、通知 |
| 运行中 | 柔和暗蓝→亮蓝扫光状态行、旋转标志、计时、输出 token 数；流式到达的正文与思考实时显示；上方实时显示 Goal 进度、Todo 任务清单、后台任务与待发 `» Steer` / `◦ Queue` 队列 |
| 输入框 | 多行编辑（`\` + 回车或 Alt+回车换行）、空框按 `←` 直达历史会话、↑/↓ 历史、`/` 命令补全、`@` 工作区文件模糊补全、Ctrl+A/E/U/K/W；运行中支持 `Tab` 切换「立即插话纠偏（Steer）」与「排队（Queue）」；支持剪贴板截图粘贴（Ctrl+V / Alt+V）、文件拖拽/路径粘贴自动附带，以及 `/file <路径>` |
| 历史会话 | 空框按 `←`（或 `/sessions`）打开分栏历史会话浏览器：实时搜索标题/路径/全文、Tab 切换全部/当前目录、右侧只读预览与滚动、回车清屏切换、顶部 `+ New conversation`（或 `Ctrl+N` / `/new`）新建会话、`→` / `Esc` 返回 |
| 图片查看 | `/view`（别名 `/img`、`/image`、`/open`）打开分栏图片画廊，支持 TrueColor 像素预览并一键调起系统看图器（`omaview`）打开高清原图 |
| 审批 | 工具需要提权时在原位以统一钢蓝 `⚠︎` 卡片提问：1/y 允许一次，2/n/Esc 拒绝 |
| 提问 | 回答 agent 的提问（`tool-ask-user` 与 `user-questions`），支持模型主动发起单选/多选/自由回复，以及计划模式的计划审批 |
| 底栏 | 权限模式（Shift+Tab 循环切换）、`[PLAN]` / `[GOAL]` / `[jobs]` / `[N img · /view]` / `[verbose]` 状态徽章、实时上下文占用（`ctx 已用/上限 (%)`，超 70%/88% 变色提醒）、模型名或按键提示 |

| 按键 | 作用 |
|---|---|
| `←`（空框） | 打开分栏历史会话浏览器（右侧只读预览，支持全文搜索；按 `→` 或 `Esc` 返回） |
| Ctrl+V / Alt+V | 粘贴剪贴板里的截图、复制的文件或文本（Wayland 走 `wl-paste`，X11 走 `xclip`） |
| 拖入文件 | 直接拖放文件到终端（或粘贴本地文件路径）自动作为图片/文件附件暂存 |
| `@` | 在输入框内实时模糊搜索并引用当前工作区文件（↑/↓ 选择，Tab/Enter 插入，Esc 关闭） |
| Ctrl+O | 展开/折叠思考全文与完整工具输出（含最近一轮详情面板） |
| Tab（运行中） | 切换运行中发送方式：`» Steer`（下一思考步立即插话纠偏） / `◦ Queue`（本轮结束后排队发送） |
| Backspace（空框） | 移除最后一个待发送附件 |
| Esc | 中断当前回合 |
| Ctrl+C | 清空输入与待发送附件；均为空时运行中则中断，空闲时连按两次退出 |
| Ctrl+D | 退出 |

内置命令：`/new`（清屏新建会话）、`/sessions`（别名 `/history`、`/resume`，分栏查看与切换历史会话）、`/prev`（切回上一会话）、`/model [名称|强度]`（交互式切换模型与推理强度）、`/mode [名称]`、`/file [路径...|clear]`（别名 `/attach`、`/paste`）、`/view [编号|latest|路径]`（别名 `/img`、`/image`、`/open`，预览图片或用系统看图器打开）、`/copy [code]`（复制最后回复或代码块）、`/help`、`/export [路径]`（导出对话为 Markdown）、`/skills`（列出已安装技能）、`/jobs`（查看后台任务）、`/steer <消息>`、`/queue [消息|clear]`、`/exit`；dsh 命令注册表里的命令（`/plan`、`/goal`、`/compact`、`/permission`）照常执行，还没有会话时会先创建会话。默认跟随 Web 的无子代理模式（`no-subagents`），启动时加 `zzx --subagents` 可临时启用子代理与工作流工具。

会话在发出第一条消息时才创建，只打开界面不会留下空会话。退出时清除输入框并打印恢复命令。界面运行期间 console 输出写入 `$DSH_HOME/logs/tui.log`，输入历史保存在 `$DSH_HOME/tui-history.json`。

## 结构

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 插件入口：参数解析、终端检查、console 重定向、输入历史、挂载与退出 |
| `src/engine.ts` | 驱动 Agent，把会话事件与实时流转换为界面状态；审批、权限模式、命令、附件、恢复 |
| `src/attachments.ts` | 图片魔数识别、拖放与路径解析、Wayland/X11 剪贴板读取 |
| `src/images.ts` | 24-bit TrueColor 半块（`▀`）图片渲染、本地图片路径提取与系统看图器启动 |
| `src/workspace.ts` | 工作区 `@` 文件模糊搜索、代码块提取与 Wayland/X11 剪贴板写入 |
| `src/web-config.ts` | 自动从 Web profile 继承模型路由、默认模型、MCP 配置与无子代理偏好 |
| `src/ui/App.tsx` | 布局与全局按键 |
| `src/ui/views.tsx` | 头部、对话条目、运行状态、底栏、审批框、恢复列表 |
| `src/ui/input.tsx` | 输入框 |
| `src/ui/markdown.tsx` | 终端 Markdown 渲染 |
| `src/mark.ts` | 头部字符画 “CAPTURA”（ANSI Shadow 字体，渐变着色） |
| `src/theme.ts` | 配色 |

`.tsx` 文件带 `@jsxRuntime automatic` / `@jsxImportSource react` 注释：dsh 从源码启动时 tsx 读取仓库根 tsconfig，那里没有 JSX 设置。

类型检查：`node_modules/.bin/tsc -p plugins/tui/tsconfig.json --noEmit`（在仓库根目录）。

## 已知限制

- 模型服务若不做增量流式输出，正文与思考会在生成结束时一次性出现（界面照常显示运行状态）。
- 第一次运行、还没有任何会话时，菜单里只有内置命令（缓存为空）。
- 若需要启用子代理工具，请用 `zzx --subagents` 启动。
