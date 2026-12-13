# 本地隐私基线

本目录记录个人 fork 相对上游的改动，并提供可用于官方 npm 版 dsh 的 home patch。

## fork 内的改动

产品名为 `Captura`。改名时在仓库中全局替换该字符串即可（`grep -rl "Captura" packages apps/web | xargs sed -i 's/Captura/新名字/g'`），然后重新构建。

| 范围 | 改动 |
|---|---|
| DeepSeek 模型接入 | `dsh-base` 删除 `llm-deepseek`、`llm-deepseek-account`、`deepseek-account`、`deepseek-auth`、`deepseek-llm-api-extensions`、`session-log-deepseek`、`plugin-package-inventory-deepseek`、`web-search-deepseek`、`web-deepseek-api`；`dsh-headless` 删除对应的禁用行 |
| 默认模型 | `agent-default-model` 与 `dsh-acp-app` 指向 `llm-pi-ai` 自带的无密钥路由 `local`（`http://127.0.0.1:8080/v1`）；profile 自己的 `providers` 字典会整体替换它 |
| 遥测与外发探测 | `dsh-base` 删除 `otel`、`session-telemetry-otel`、`cli-account`、`upstream-skills`；`dsh-web-app` 删除 `desktop-product-telemetry`、`product-analytics`、`mcp-account`、`ui-connector-account`，`ui-plugin-manager` 设 `registryProbeEnabled: false`，`cordis` 预设将 `tool-plugin-market` 设为 `disabled: true`；`dsh-plugin-manager` 默认 `detailNpmFileSources: []`（不再从 jsDelivr/unpkg/npmmirror 拉取未安装插件详情）；`dsh-sdk-minimal` 删除 DeepSeek 接入与上传行，改用本地无密钥 `llm-pi-ai`；模型请求 `User-Agent` 改为 `captura/<version>`（去掉上游仓库 URL 与 profile 后缀） |
| 反馈 | `dsh-base` 删除 `command-feedback`（`/feedback`），`dsh-web-app` 删除 `message-feedback` 与 `ui-message-feedback`（消息点赞/点踩）：上游的反馈会触发 OTel 整段会话上传，在本 fork 中没有接收方 |
| 可选插件 | 插件页不再提供语音输入、语音朗读（DeepSeek 云端或 huggingface 模型下载）、自定义插件索引（GitHub）、变更请求（GitHub/GitLab 接口）、思维链翻译（Google/Bing 翻译）、LiveShare（外部 Relay）、连接器（飞书等），以及自动授权审查：已从 `official-bundles` 的 `OPTIONAL_BUNDLES`、`EXTENSION_BUNDLES`、`EXPERIMENTAL_BUNDLES` 中删除，且打包器会在发布产物中剔除所有已禁用的隐私/外连包 |
| 网页工具 | `dsh-base` 只挂载本机匿名抓取：`web`（`fetchProvider: http`）、`web-fetch-http`（`User-Agent: captura`）与 `tool-web`（`search: false`），模型有 `web_fetch`、没有 `web_search`；两个 DeepSeek 搜索提供方（`web-search-deepseek`、`web-deepseek-api`）已删除；`standard`、`ptc`、`cordis` 预设不再各自挂载 `tool-web`，由 `dsh-base` 的主机行提供 |
| Web 界面 | `dsh-web-app` 删除 `ui-settings-account`、`ui-account-notifications`、`ui-settings-session-log`、`ui-settings-web-search`、`ui-brand-official` |
| 品牌 | 侧栏、首屏、标签页图标与 PWA 图标改用 `BrandMark`（`ui-primitives`）：一束中子沿对角线击穿实心圆形癌细胞（同心圆细胞核），由 [`icon/gen-mark.py`](icon/gen-mark.py) 生成；去掉首屏鲸鱼动画、DeepSeek 标语与"预览版"徽章；界面文案中的 DSH / DeepSeek Harness 改为产品名；PWA 清单与 `index.html` 改名 |
| 模型可见身份 | 系统提示词身份行改为 `You are an AI agent named "Captura".`；创造模式开发上下文与 `cordis` 预设同步改名 |

预设中只要有一个插件无法启动，整个预设就无效，新建会话会以 `agentPreset/invalid` 失败。自定义预设（例如复制自 `standard` 的模式）在 fork 合并上游后需要对照新的 `presets/standard.patch.yml` 同步。

未改动：包名（`@deepseek-ai/dsh-*`）、默认数据目录 `~/.dsh`（本地启动器覆盖为 `~/.personal-agent`）、桌面版（Electron）。桌面版的更新源只在官方 CI 打包时注入，从本 fork 构建的版本没有更新源。依赖 DeepSeek 行或官方文案的上游测试与录制快照未更新。

## 启动器与常驻服务

[`bin/cap`](bin/cap) 从本 checkout 的源码启动 CLI（等同 `pnpm dsh`），是本项目的默认终端入口，可在任意目录运行（[`bin/dsh`](bin/dsh) 保留为指向 `cap` 的兼容链接供既有服务使用）：

| 设置 | 值 |
|---|---|
| 数据目录 | `DSH_HOME` 未设置时为 `~/.personal-agent`（模型路由、凭据、会话、工作区；2026-12-04 复制自 `~/.dsh`） |
| Node | mise 的 26.14.0，与安装依赖时的版本一致；升级 Node 后需重新 `pnpm install` |
| 环境 | 设置 `DSH_TELEMETRY_DISABLED=1` 与 `TSX_TSCONFIG_PATH`（tsx 从工作目录读取 tsconfig，工作区导入需要仓库的 paths） |

终端命令 `cap` 即此启动器，不带参数或带 `-c`/`--continue`/`-r`/`--resume` 时默认打开终端界面（`cap tui`）：`~/.local/bin/cap` 是指向它的符号链接；Omarchy 在 `/etc/mise/conf.d/omarchy-tools.toml` 中以 `auto_update = "4h"` 安装的官方 `npm:@deepseek-ai/dsh` 由 `~/.config/mise/config.toml` 的 `disable_tools` 屏蔽，不再进入 PATH 或自动更新。`cap plugin …` 需要 PATH 上有 pnpm。

systemd 用户服务 `~/.config/systemd/user/my-personal-agent.service` 用此启动器运行 `web --no-open --port 3080`，工作目录（新会话的默认工作区）为 `~/Work`，开机自启，不加载 `~/.config/dsh/env`。服务占用 3080 端口，终端中另起 Web 端需加 `--port`。

登录地址（含 token）打印在服务日志中：

```sh
journalctl --user -u my-personal-agent -n 5 -o cat
```

修改源码后：组合包与预设 YAML 重启服务即生效；TypeScript 与界面改动需先 `pnpm run build:artifacts`。

```sh
systemctl --user restart my-personal-agent
```

回退到官方版：旧服务 `dsh-web.service`、旧数据目录 `~/.dsh` 与官方包的安装文件原样保留。先删除 `~/.config/mise/config.toml` 中的 `disable_tools` 行与 `~/.local/bin/cap` 链接，再切换服务：

```sh
systemctl --user disable --now my-personal-agent && systemctl --user enable --now dsh-web
```

## 终端界面

终端界面是独立插件 [`plugins/tui`](../plugins/tui)（包名 `my-personal-agent-tui`），用 `cap plugin --profile tui add ./plugins/tui` 安装到 `tui` profile。`cap` 不带参数时即运行 `cap tui`。功能、按键与结构见插件的 README。

## Omarchy 状态栏

[`omarchy-plugin/personal-agent.launcher`](omarchy-plugin/personal-agent.launcher) 是安装在 `~/.config/omarchy/plugins/personal-agent.launcher/` 的状态栏组件的源副本，替代原来的 `dsh.launcher`（已移到回收站）。左键聚焦或打开 Web 端窗口，右键在浏览器标签页打开，中键重启服务；服务停止时图标变暗，点击会先启动服务。提示文字随 Omarchy 语言切换（`i18n/en.json`、`i18n/zh-CN.json`）。

修改后把副本复制回安装目录。图标在 `Widget.qml` 中以 `gen-mark.py --bar` 的路径绘制；Qt 按文件缓存已加载的组件，改动图标后需要 `omarchy restart shell` 才能看到。

## 内容

| 文件 | 作用 |
|---|---|
| [`home.cordis.patch.yml`](home.cordis.patch.yml) | home 级 patch：禁用所有遥测、数据上传、DeepSeek 云端账号/模型、DeepSeek 联网搜索、自动下载 |
| [`bin/cap`](bin/cap) | fork 的默认 CLI 启动器：终端 `cap` 命令与常驻服务共用（`bin/dsh` 软链指向它） |
| [`icon/gen-mark.py`](icon/gen-mark.py) | 品牌标志生成器（Web 版与状态栏版） |
| [`omarchy-plugin/`](omarchy-plugin) | Omarchy 状态栏组件的源副本 |
| [`netlog.mjs`](netlog.mjs) | Node 预加载钩子：记录 dsh 进程及其 Node 子进程的每次 TCP/IPC 连接、DNS 查询与 UDP 发送，用于验证 |

## 禁用了什么

| 类别 | 行 id | 原行为 |
|---|---|---|
| 遥测与上传 | `session-log-deepseek` | 随 DeepSeek 请求附带完整会话日志（上游默认开启） |
| | `plugin-package-inventory-deepseek` | 随 DeepSeek 请求附带插件包清单 |
| | `session-telemetry-otel`、`otel` | 反馈触发的完整会话 OTel 上传至 `dsh-otel-collector.deepseeksvc.com` |
| | `desktop-product-telemetry`、`product-analytics` | 桌面端产品使用事件上报 |
| | `deepseek-llm-api-extensions` | DeepSeek 请求的扩展字段，含匿名安装 ID |
| 云端账号与模型 | `deepseek-account`、`deepseek-auth`、`cli-account`、`mcp-account` | DeepSeek 账号；登录后轮询 `harness.deepseek.com` 通知 |
| | `llm-deepseek`、`llm-deepseek-account` | DeepSeek 官方模型路由 |
| | `ui-account-notifications`、`ui-settings-account`、`ui-connector-account`、`ui-settings-session-log` | 对应的 Web 界面 |
| 联网搜索 | `web-search-deepseek`、`web-deepseek-api`、`ui-settings-web-search` | `web_search`（搜索词发往 DeepSeek 云端） |
| 自动下载 | `upstream-skills` | 连接器注册时从 GitHub 下载技能归档 |

`disabled: true` 让插件根本不被导入。home 层排在每个 profile 自己的 patch 之后，因此对所有 profile 生效，Web 设置页也无法重新打开。

`web_fetch`（`web`、`web-fetch-http`、`tool-web`）不在禁用之列：它由本机直接连接模型给出的网址，不带凭据、不经过第三方，与 agent 用 bash 的 curl 上网暴露面相同。它不限制目标地址，可以访问回环与内网主机，调用前也不请求确认。

会话、附件、设置与凭据仍按上游默认存放在 `$DSH_HOME`（默认 `~/.dsh`）下。反馈只写入本地会话日志，其唯一上传通道 OTel 已禁用。模型路由（例如远程台式机上的 OpenAI 兼容服务）在各 profile 自己的 `cordis.patch.yml` 中配置。

## 应用

```sh
cp -p ~/.personal-agent/cordis.patch.yml ~/.personal-agent/cordis.patch.yml.bak-$(date +%Y%m%d-%H%M%S)
cp local/home.cordis.patch.yml ~/.personal-agent/cordis.patch.yml
systemctl --user restart my-personal-agent
```

开启 HMR 的 profile（`web`）会热重载 home patch；重启服务可确保从干净状态加载。上游升级后，若新增了外发数据的插件，需要在本文件中补充对应行。在本 fork 上运行时，已从组合包删除的行会在启动时打印 `entry "<id>" not found`，不影响运行。

## 验证

检查组合后的配置树（不启动插件）：

```sh
dsh --profile web --dump-config
```

目标行应带 `disabled: true`；旧版本中不存在的行只会在 stderr 打印 `entry "<id>" not found`。

记录运行时的所有连接：

```sh
NETLOG_FILE=/tmp/dsh-netlog.txt NODE_OPTIONS="--import $PWD/local/netlog.mjs" dsh web --no-open --port 39123
```

在页面上操作一轮后查看 `/tmp/dsh-netlog.txt`。2026-12-04 在 dsh 0.2.2-rc.5 上的结果：启动加 Web UI 操作期间没有出站连接；一轮对话只连接了 profile 中配置的模型主机。

## 已知边界

- **agent 执行的 shell 命令可以联网。** 上游沙箱只限制文件写入，不限制网络；bash、PTC 运行时等子进程的流量不经过本 patch。`netlog.mjs` 也看不到 curl、git 等非 Node 子进程。
- **子进程继承 dsh 的环境变量。** 服务的 `EnvironmentFile` 中的密钥（例如不再使用的 `DEEPSEEK_API_KEY`）对 agent 的 shell 命令可见。
- **插件管理器**在你安装插件时通过 pnpm 访问 npm registry；这是用户主动操作，不属于遥测。
- **桌面版（Electron）**未覆盖：它使用自己保留的 `desktop` profile，并带有自动更新。
