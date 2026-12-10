# my-personal-agent-tui

Captura 的终端界面，以 dsh 插件组合包的形式安装到 `tui` profile，不修改 dsh 核心。界面用 [Ink](https://github.com/vadimdemedes/ink)（React 的终端渲染器）绘制，进程内直接驱动 dsh 的 Agent、审批、权限预设、斜杠命令与会话服务。

## 安装与启动

```sh
# 在仓库根目录；需要 PATH 上有 pnpm
cap plugin --profile tui add ./plugins/tui
cap                    # 不带参数即进入终端界面，等同 cap tui
cap --preset <id>      # 指定初始 Agent 预设模式（默认自动跟随 Web 端默认模式）
cap --continue         # 恢复本目录最近一段对话（也可用 cap -c）
cap --resume <session> # 恢复指定会话（也可用 cap -r <session>）
```

插件以 `link:` 方式安装，修改 `src/` 后重启即生效。profile 位于 `$DSH_HOME/profiles/tui`，组合包为 `@deepseek-ai/dsh-base` 加本插件，再加上 Web 端启用的插件（见下文「Web 插件实时同步」）；模型路由（`llm-pi-ai`）、默认模型（`agent-default-model`）、MCP 服务（`mcp-manager`）以及 Agent 预设列表与默认模式（`agent-preset-registry`）由 `src/web-config.ts` 与 `src/web-presets.ts` 自动继承自 Web 端及 `$DSH_HOME/profiles/web/cordis.patch.yml`，网页端修改默认模式后启动或 `/new` 新建会话即可自动跟随。会话与网页端共用 `$DSH_HOME/sessions`。

## 功能

| 区域 | 内容 |
|---|---|
| 头部 | ANSI Shadow 字符画 “CAPTURA”（铂金象牙银到冷静钢蓝渐变）、名称、模型与推理强度、工作目录 |
| 对话 | 用户消息（含图片/文件附件标签）、Markdown 渲染的回复（含自适应窄屏的对齐表格、OSC-8 可点击超链接与嵌套代码块）、图片内联 24-bit TrueColor 半块缩略图（`▀`）、默认聚合折叠的单行工具摘要（错误自动高亮预览；按 `Ctrl+O` 在底部面板展开完整思考与工具输出）、回合结束的文件改动摘要（`workspace-changes`）与 `/diff` 彩色统一 Diff 卡片、自动压缩分隔提示、通知 |
| 运行中 | 柔和暗蓝→亮蓝扫光状态行、旋转标志、计时、输出 token 数；流式到达的正文与思考实时显示；上方实时显示 Goal 进度、子代理实时状态条（含并发计数、名称、任务、实际模型与当前工具）、Todo 任务清单、实时刷新的后台任务与待发 `» Steer` / `◦ Queue` 队列 |
| 输入框 | 字素安全的多行编辑（支持 `Shift+Enter` / `Alt+Enter` / `\`+回车换行、最多 8 行自动滚动视口）、空框按 `←` 直达历史会话、↑/↓ 历史（保留未发草稿）与 `Ctrl+R` 反向历史搜索、`/` 命令补全、异步 `@` 工作区文件模糊补全、Ctrl+A/E/U/K/W 与 `Del` 前向删除；运行中支持 `Tab` 切换「立即插话纠偏（Steer）」与「排队（Queue）」；支持剪贴板截图粘贴（Ctrl+V / Alt+V）、文件拖拽/路径粘贴自动附带，以及 `/file <路径>` |
| 历史会话 | 空框按 `←`（或 `/sessions`）打开分栏历史会话浏览器：实时搜索标题/路径/SQLite FTS 全文、Tab 切换全部/当前目录、右侧只读预览与滚动、回车清屏切换、顶部 `+ New conversation`（或 `Ctrl+N` / `/new`）新建会话、`→` / `Esc` 返回 |
| 图片查看 | `/view`（别名 `/img`、`/image`、`/open`）打开分栏图片画廊，支持 TrueColor 像素预览并一键调起系统看图器打开高清原图 |
| 审批 | 工具需要提权时在原位以统一钢蓝 `⚠︎` 卡片展示具体命令/路径参数并提问：1/y 允许一次，2/n/Esc 拒绝（支持并发工具队列不死锁） |
| 提问 | 回答 agent 的提问（`tool-ask-user` 与 `user-questions`），支持模型主动发起单选/多选/自由回复，以及计划模式的计划审批 |
| 底栏 | 权限模式（Shift+Tab 循环切换）、当前 Agent 预设模式徽章（`/preset` 切换）、`[N/M agents]` 子代理徽章、`[PLAN]` / `[GOAL]` / `[jobs]` / `[mcp! N]` / `[N img · /view]` / `[verbose]` 状态徽章、宽屏会话标题、实时上下文占用（`ctx 已用/上限 (%)`，压缩后即时回落）、模型名或按键/剪贴板复制/Web 热同步提示；配色随 Omarchy 浅/深色主题自动适配 |

| 按键 | 作用 |
|---|---|
| `←`（空框） | 打开分栏历史会话浏览器（右侧只读预览，支持全文搜索；按 `→` 或 `Esc` 返回） |
| Ctrl+V / Alt+V | 粘贴剪贴板里的截图、复制的文件或文本（Wayland 走 `wl-paste`，X11 走 `xclip`） |
| 拖入文件 | 直接拖放文件到终端（或粘贴本地文件路径）自动作为图片/文件附件暂存 |
| `@` | 在输入框内实时模糊搜索并引用当前工作区文件（↑/↓ 选择，Tab/Enter 插入，Esc 关闭） |
| Ctrl+O | 打开底部左右分栏详情面板查看任意折叠项（左侧 `↑`/`↓` 或 `1`-`9` 选组，按 `→`/`Enter` 切到右侧用 `↑`/`↓` 滚动输出、`←` 返回左侧；任意焦点下均可用 `PgUp`/`PgDn` 翻页、`Tab`/`a` 切换全部视图、`Ctrl+O`/`Esc` 关闭） |
| Ctrl+R | 在输入框内增量反向搜索历史提示词（连按 `Ctrl+R` 切换下一条，`Enter` 填入，`Esc` 取消） |
| Tab（运行中） | 切换运行中发送方式：`» Steer`（下一思考步立即插话纠偏） / `◦ Queue`（本轮结束后排队发送） |
| Backspace（空框） | 移除最后一个待发送附件 |
| Esc | 中断当前回合 |
| Ctrl+C | 清空输入与待发送附件；均为空时运行中则中断，空闲时连按两次退出 |
| Ctrl+D | 退出 |

内置命令：`/new`（清屏新建会话）、`/sessions`（别名 `/history`、`/resume`，分栏查看与切换历史会话）、`/prev`（切回上一会话）、`/rename <标题>`（重命名当前会话）、`/fork`（从当前上下文分叉新会话）、`/preset [id|名称]`（交互式切换与 Web 同步的 Agent 预设模式：标准/无子代理/PTC/极简/创造及自定义模式）、`/model [名称|强度]`（交互式切换模型与推理强度）、`/mode [名称]`（查看或切换权限模式 / Agent 预设模式）、`/mcp [probe|restart <名>]`（查看、探测或重启 MCP 服务）、`/diff [序号|文件]`（查看彩色统一 Diff）、`/usage`（查看会话累计 Token 与缓存命中率）、`/context`（拆解上下文占比）、`/file [路径...|clear]`（别名 `/attach`、`/paste`）、`/view [编号|latest|路径]`（别名 `/img`、`/image`、`/open`，预览图片或用系统看图器打开）、`/copy [code]`（复制最后回复或代码块）、`/help`、`/export [路径]`（导出对话为 Markdown）、`/skills`（列出已安装技能，直接输入 `/<技能名>` 可触发）、`/plugins`（插件面板：列出 Web 启用并同步到 TUI 的插件、TUI 自带插件和随安装提供但未启用的插件及其在 TUI 中的状态；`Enter` 在 Web 中启用/停用、`x` 不在 TUI 中加载/恢复、`r` 重试加载失败的插件、`Esc` 关闭），`/agents`（打开分栏子代理检查与中断面板，左侧 `↑`/`↓` 选子代理，按 `→`/`Enter` 切到右侧用 `↑`/`↓` 与 `g`/`G` 滚动记录、`←` 返回左侧，支持 `x` 中断、`r` 刷新，亦支持 `/agents stop <名|id>`）、`/jobs [tail|kill <id>]`（查看、追踪输出或终止后台任务）、`/steer <消息>`、`/queue [消息|clear]`、`/exit`；dsh 命令注册表里的命令（`/plan`、`/goal`、`/compact`、`/permission`）照常执行，还没有会话时会先创建会话。默认自动跟随 Web 端 `agent-preset-registry` 的默认模式（启动时也支持 `cap --preset <id>` 临时指定）。

会话在发出第一条消息时才创建，只打开界面不会留下空会话。退出时清除输入框并打印恢复命令。界面运行期间 console 输出写入 `$DSH_HOME/logs/tui.log`，输入历史保存在 `$DSH_HOME/tui-history.json`。

## 结构

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 插件入口：参数解析、终端检查、console 重定向、输入历史、挂载与退出 |
| `src/engine.ts` | 驱动 Agent，把会话事件与实时流转换为界面状态；审批、权限模式、命令、附件、恢复 |
| `src/attachments.ts` | 图片魔数识别、拖放与路径解析、Wayland/X11 剪贴板读取 |
| `src/images.ts` | 24-bit TrueColor 半块（`▀`）图片渲染、本地图片路径提取与系统看图器启动 |
| `src/workspace.ts` | 工作区 `@` 文件模糊搜索、代码块提取与 Wayland/X11 剪贴板写入 |
| `src/web-config.ts` | 自动从 Web profile 继承模型路由、默认模型、MCP 配置、子代理设置与 Agent 预设默认设置 |
| `src/web-presets.ts` | 加载 Web 内置预设与 `$DSH_HOME/profiles/web/cordis.patch.yml` 自定义预设到 `agent-preset-registry` |
| `src/web-sync.ts` | 监听 `$DSH_HOME/profiles/web/cordis.patch.yml`，原地热同步子代理并发/深度限制与子代理模型路由设置 |
| `src/plugin-sync.ts` | Web 插件实时同步：让 TUI 的组合包列表跟随 Web profile（含第三方插件链接），并把 Web 端修改的 volatile 插件设置原地同步到运行中的 TUI |
| `src/clipboard-watch.ts` | 零轮询监听 Wayland 剪贴板复制并在底栏显示轻提示 |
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
- 若需要启用子代理工具，请用 `cap --subagents` 启动。

## Web 插件实时同步

Web 端是插件的唯一管理入口：在 Web **插件**页启用、关闭、安装或调参后，正在运行的 `cap` 会在几秒内跟上，无需重启，底栏会提示 `Synced Web plugins (…)` / `Synced Web settings (…)`。

- **组合包**：TUI 的 `dsh.profile.bundles` = TUI profile 自己列的组合包 + Web 启用的组合包（跳过只属于 Web 的 `@deepseek-ai/dsh-web-app`）。随安装提供的组合包按名字加入；从 Web 插件页安装的第三方插件装在 Web profile 里，同步器在 `profiles/tui/node_modules` 建一个指向它的链接并登记为 `link:` 依赖。改写清单后由 profile HMR（`root: []`，只做 profile 对齐，不监听模块）加载或卸载，只影响变化的行，不会重挂载终端界面。
- **设置**：TUI 里与 Web patch 同 id 的插件，其 volatile 字段取 Web 的值并原地生效，模型路由（`llm-pi-ai` 的 `providers`）和默认模型（`agent-default-model`）也包括在内；非 volatile 字段（如监工的 `idleTools`）要重启 `cap` 才生效。TUI profile patch 自己配置的行以 TUI 为准。
- **记录与排除**：同步器把自己加入的组合包和链接记在 `profiles/tui/.captura-web-sync.json`，TUI profile 自己列的组合包永远不会被移除。不想在 TUI 里加载某个 Web 插件时，把包名写进该文件的 `exclude` 数组。
- **不适合 TUI 的插件**：Web 启用的插件在 TUI 中启动失败时，同步器记下失败原因和版本（`.captura-web-sync.json` 的 `failed`），把它移出 TUI 并提示一次 `Web plugin could not load in TUI and is skipped (see /plugins)`；之后自动跳过，插件升级到新版本时自动重试，也可在 `/plugins` 里按 `r` 手动重试。插件作者可在 `package.json` 声明 `"dsh": { "bundle": { "tui": false } }`，表示不支持 TUI，同步器不会加载它。Web 列出但两边都没安装的包会提示 `not installed`。已停用第三方插件的链接在下次启动 `cap` 时清理。
- **在 TUI 里管理**：`/plugins` 面板的启用/停用直接写 Web profile，Web 与 TUI 同时生效，主要用 TUI 的人不必打开浏览器。
