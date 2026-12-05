# Captura

English | [中文](README.zh.md)

**Captura** is a private, self-hosted personal AI agent workspace for Linux (with first-class Arch / Omarchy integration), featuring a fast Nord-styled terminal UI (`zzx` / `captura`) and a shared Web UI.

Captura is forked from and built on top of **[DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness)** and its [Cordis](https://github.com/cordiverse/cordis) plugin architecture, stripped of all telemetry and cloud lock-in, and extended with a custom Ink terminal front end and Linux desktop packaging.

## Key Features

- **Privacy-first local baseline**: Removes telemetry, OTel uploads, upstream cloud account/model bindings, registry probes, and built-in web search/fetch; connect only the local or OpenAI-compatible model endpoints you configure. See `local/README.md` for the full privacy audit.
- **Native Terminal UI (`zzx` / `captura`)**:
  - **Historical Session Browser**: Press `←` on an empty prompt (or run `/sessions`) to open a split session browser with instant title/path filtering, SQLite FTS full-text search, `Tab` scope switching (All vs Current dir, including Web sessions), scrollable read-only previews, clean screen-reset switching, `/prev` toggle, and one-key `+ New conversation` (`/new`, `Ctrl+N`).
  - **Terminal Image Viewing**: Automatic inline 24-bit TrueColor half-block (`▀`) thumbnails (works in Alacritty, Foot, Kitty, Ghostty, and tmux) plus a `/view` split gallery that opens full-resolution originals in `omaview` (`xdg-open`).
  - **Rich Agent Workflow**: Interactive `/model` & reasoning-effort picker, mid-turn `» Steer` / `◦ Queue` delivery (`Tab`), `@` workspace file fuzzy completion, `Ctrl+V` clipboard image/file paste, drag-and-drop attachments, `Ctrl+O` expanded tool/thinking inspection, and per-turn diff summaries. See `plugins/tui/README.md`.
- **Unified Web UI & Omarchy Desktop**: Web UI (`zzx web`, default port `3080`) shares sessions, model routes, and MCP servers with the TUI under `~/.personal-agent`. Includes an Omarchy top-bar launcher widget (`local/omarchy-plugin/`) and a systemd user service template.

## Install from Releases

Requires **Linux x86_64** and **Node.js >= 24** (optional: `imagemagick` for inline terminal image thumbnails, `wl-clipboard` or `xclip` for clipboard paste, `xdg-utils` for opening full images).

| Environment | Download from [Releases](https://github.com/sakuya008/my-personal-agent/releases) | Install |
|---|---|---|
| **Arch Linux / Omarchy (Recommended)** | `captura-<ver>-1-x86_64.pkg.tar.zst` | `sudo pacman -U captura-<ver>-1-x86_64.pkg.tar.zst` |
| **Other Linux / No `sudo`** | `captura-<ver>-linux-x64.tar.gz` | `tar -xzf captura-<ver>-linux-x64.tar.gz && cd captura-<ver>-linux-x64 && ./install.sh` |
| Existing `dsh` users (TUI plugin only) | `my-personal-agent-tui-<ver>.tgz` | Not needed for new users |

After installing, run `zzx` (or `captura`) to open the terminal UI, or `zzx web` to open the Web UI at `http://127.0.0.1:3080` and configure models & MCP:

```sh
zzx
zzx web
```

## Run from Source

```sh
git clone https://github.com/sakuya008/my-personal-agent.git
cd my-personal-agent
pnpm install
pnpm run build:artifacts
./local/bin/zzx
```

To build standalone Linux release tarballs and an Arch `PKGBUILD` locally:

```sh
node local/package-linux.mjs --skip-build
```

## Based on DeepSeek Harness (`dsh`)

Captura builds upon the open-source [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) agent framework by DeepSeek AI and its [Cordis](https://github.com/cordiverse/cordis) plugin system. Upstream core documentation and architecture guides remain available under [docs/](docs/development.md).

## License

[MIT](LICENSE)

Third-party dependencies and their licenses are disclosed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
