# Captura

[English](README.md) | 中文

**Captura** 是一个面向 Linux（深度适配 Arch / Omarchy 桌面）的私有、自托管个人 AI 智能体工作空间，提供高速 Nord 风格终端界面（`cap` / `captura`）与共享会话的 Web 界面。

本项目基于开源智能体框架 **[DeepSeek Harness（`dsh`）](https://github.com/deepseek-ai/deepseek-harness)** 及其 [Cordis](https://github.com/cordiverse/cordis) 插件架构二次开发：移除了所有遥测、云端账号绑定与外发探测，并新增了独立设计的 Ink 终端交互前端以及 Linux / Omarchy 发行包体系。

<a id="key-features"></a>

## 核心特性

- **隐私优先的本地基线**：彻底移除遥测、OTel 上传、官方云端账号/模型路由、插件注册表探测及内置联网抓取；仅连接你自己配置的本地模型或 OpenAI 兼容端点。完整改动清单见 `local/README.md`。
- **原生终端界面（`cap` / `captura`）**：
  - **分栏历史会话浏览器**：空输入框按 `←`（或 `/sessions`）一键唤起，支持标题/路径实时过滤与 SQLite FTS 全文检索、`Tab` 切换全部（含跨目录与 Web 会话）/ 当前目录、右侧只读预览与翻页、清屏防串屏切换、`/prev` 切回上一会话，以及顶部 `+ New conversation`（`/new`、`Ctrl+N`）随时开启新对话。
  - **终端内看图与原图查看**：自动在对话流内渲染 24-bit TrueColor 半块（`▀`）彩色缩略图（Alacritty / Foot / Kitty / Ghostty / tmux 全兼容），并支持 `/view` 分栏图片画廊与一键调用 `omaview`（`xdg-open`）查看高清原图。
  - **完整智能体交互**：交互式 `/model` 模型与推理强度切换、运行中 `» Steer` / `◦ Queue` 插话与排队（`Tab` 切换）、`@` 工作区文件模糊补全、`Ctrl+V` 剪贴板贴图/贴文件、文件拖放附带、`Ctrl+O` 展开思考与工具详情以及回合文件改动摘要。详见 `plugins/tui/README.md`。
- **共享 Web UI 与 Omarchy 集成**：Web 端（`cap web`，默认端口 `3080`）与 TUI 共用 `~/.personal-agent` 下的会话、模型路由和 MCP 配置；附带 Omarchy 顶部状态栏启动器组件（`local/omarchy-plugin/`）与 systemd 用户常驻服务模板。

<a id="install-from-releases"></a>

## 从 Releases 安装

环境要求：**Linux x86_64**、**Node.js >= 24**（可选依赖：`imagemagick` 用于终端缩略图预览，`wl-clipboard` 或 `xclip` 用于剪贴板粘贴，`xdg-utils` 用于打开高清原图）。

| 使用环境 | 前往 [Releases](https://github.com/sakuya008/my-personal-agent/releases) 下载 | 安装方式 |
|---|---|---|
| **Arch Linux / Omarchy（推荐）** | `captura-<ver>-1-x86_64.pkg.tar.zst` | `sudo pacman -U captura-<ver>-1-x86_64.pkg.tar.zst` |
| **其他 Linux / 免 `sudo`** | `captura-<ver>-linux-x64.tar.gz` | `tar -xzf captura-<ver>-linux-x64.tar.gz && cd captura-<ver>-linux-x64 && ./install.sh` |
| 已有 `dsh` 主程序（仅装 TUI 插件） | `my-personal-agent-tui-<ver>.tgz` | 新用户无需下载 |

安装完成后，运行 `cap`（或 `captura`）启动终端界面，或运行 `cap web` 在 `http://127.0.0.1:3080` 打开网页端配置模型与 MCP：

```sh
cap
cap web
```

<a id="run-from-source"></a>

## 从源码运行

```sh
git clone https://github.com/sakuya008/my-personal-agent.git
cd my-personal-agent
pnpm install
pnpm run build:artifacts
./local/bin/cap
```

在本地一键构建 Linux 独立发行包与 Arch `PKGBUILD`：

```sh
node local/package-linux.mjs --skip-build
```

<a id="based-on-deepseek-harness-dsh"></a>

## 基于 DeepSeek Harness（`dsh`）

Captura 基于 DeepSeek AI 开源的 [DeepSeek Harness（`dsh`）](https://github.com/deepseek-ai/deepseek-harness) 智能体框架及其 [Cordis](https://github.com/cordiverse/cordis) 插件体系构建。上游核心的开发指南与架构文档保留在 [docs/](docs/development.zh.md) 目录中供参考。

<a id="license"></a>

## 许可证

[MIT](LICENSE)

第三方依赖及其许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
