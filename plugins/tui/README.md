# my-personal-agent-tui

my personal agent 的终端界面，以 dsh 插件组合包的形式安装到 `tui` profile，不修改 dsh 核心。界面用 [Ink](https://github.com/vadimdemedes/ink)（React 的终端渲染器）绘制，进程内直接驱动 dsh 的 Agent、审批、权限预设、斜杠命令与会话服务。

## 安装与启动

```sh
# 在仓库根目录；需要 PATH 上有 pnpm
dsh plugin --profile tui add ./plugins/tui
dsh            # 不带参数即进入终端界面，等同 dsh tui
dsh tui --continue          # 恢复本目录最近一段对话
dsh tui --resume <session>  # 恢复指定会话
```

插件以 `link:` 方式安装，修改 `src/` 后重启即生效。profile 位于 `$DSH_HOME/profiles/tui`，组合包为 `@deepseek-ai/dsh-base` 加本插件；模型路由写在该 profile 的 `cordis.patch.yml`（不能放在 home patch，否则会覆盖网页端「模型」设置页的修改）。会话与网页端共用 `$DSH_HOME/sessions`。

## 功能

| 区域 | 内容 |
|---|---|
| 头部 | 终端像素画品牌标志（中子束击穿细胞）、名称、模型与推理强度、工作目录 |
| 对话 | 用户消息、Markdown 渲染的回复、折叠的思考摘要、工具调用（名称、关键参数、输出前三行）、通知 |
| 运行中 | 旋转标志、计时、输出 token 数；流式到达的正文与思考实时显示 |
| 输入框 | 多行编辑（`\` + 回车或 Alt+回车换行）、↑/↓ 历史、`/` 命令补全（Tab 补全、回车执行）、Ctrl+A/E/U/K/W |
| 审批 | 工具需要提权时在原位提问：1/y 允许一次，2/n/Esc 拒绝 |
| 底栏 | 权限模式（Shift+Tab 循环切换）、模型名或按键提示 |

| 按键 | 作用 |
|---|---|
| Esc | 中断当前回合 |
| Ctrl+C | 清空输入；输入为空时运行中则中断，空闲时连按两次退出 |
| Ctrl+D | 退出 |

内置命令：`/help`、`/new`、`/resume`、`/mode [名称]`、`/model`、`/exit`；其余命令（如 `/compact`、`/goal`）转发给 dsh 的命令注册表。

会话在发出第一条消息时才创建，只打开界面不会留下空会话。退出时清除输入框并打印恢复命令。界面运行期间 console 输出写入 `$DSH_HOME/logs/tui.log`，输入历史保存在 `$DSH_HOME/tui-history.json`。

## 结构

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 插件入口：参数解析、终端检查、console 重定向、输入历史、挂载与退出 |
| `src/engine.ts` | 驱动 Agent，把会话事件与实时流转换为界面状态；审批、权限模式、命令、恢复 |
| `src/ui/App.tsx` | 布局与全局按键 |
| `src/ui/views.tsx` | 头部、对话条目、运行状态、底栏、审批框、恢复列表 |
| `src/ui/input.tsx` | 输入框 |
| `src/ui/markdown.tsx` | 终端 Markdown 渲染 |
| `src/mark.ts` | 品牌标志的像素画（按几何参数生成） |
| `src/theme.ts` | 配色 |

`.tsx` 文件带 `@jsxRuntime automatic` / `@jsxImportSource react` 注释：dsh 从源码启动时 tsx 读取仓库根 tsconfig，那里没有 JSX 设置。

类型检查：`node_modules/.bin/tsc -p plugins/tui/tsconfig.json --noEmit`（在仓库根目录）。

## 已知限制

- 模型服务若不做增量流式输出，正文与思考会在生成结束时一次性出现（界面照常显示运行状态）。
- dsh-base 不挂载 `ask_user_question` 工具，模型在终端界面里不能发起选择题式提问；挂载它之前需要先补上终端答题界面（`user-questions/request` 应答）。
- 不组合 agent 预设：从网页端以某个预设创建的会话，在这里按 dsh-base 的工具运行。
