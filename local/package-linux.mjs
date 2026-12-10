#!/usr/bin/env node
/**
 * Build a standalone Linux / Omarchy distribution bundle for Captura:
 *   - `dist-release/captura-<ver>-linux-<arch>.tar.gz` (self-contained runtime + TUI + Omarchy plugin + install.sh)
 *   - `dist-release/my-personal-agent-tui-<ver>.tgz` (standalone TUI plugin tarball)
 *   - `dist-release/PKGBUILD` (Arch Linux / Omarchy package recipe)
 *   - `dist-release/SHA256SUMS.txt`
 *
 * Usage:
 *   node local/package-linux.mjs [--version 1.3.0] [--out dist-release] [--skip-build]
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { chmod, copyFile, cp, glob, lstat, mkdir, readFile, readdir, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { arch as hostArch } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'

const root = resolve(import.meta.dirname, '..')
const tuiDir = join(root, 'plugins', 'tui')

function run(cmd, args, opts = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd ?? root,
      env: opts.env ?? process.env,
      stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    })
    let timer
    if (opts.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        child.kill('SIGTERM')
        rejectPromise(new Error(`${cmd} ${args.join(' ')} timed out after ${opts.timeoutMs}ms`))
      }, opts.timeoutMs)
    }
    let out = ''
    let err = ''
    if (opts.capture) {
      child.stdout.on('data', chunk => { out += chunk.toString('utf8') })
      child.stderr.on('data', chunk => { err += chunk.toString('utf8') })
    }
    child.on('error', (error) => {
      if (timer !== undefined) clearTimeout(timer)
      rejectPromise(error)
    })
    child.on('close', (code) => {
      if (timer !== undefined) clearTimeout(timer)
      if (code === 0) resolvePromise({ out, err })
      else rejectPromise(new Error(`${cmd} ${args.join(' ')} failed with code ${code ?? -1}${err ? `\n${err}` : ''}`))
    })
  })
}

function resolvePnpm() {
  if (process.env.PNPM_BIN && existsSync(process.env.PNPM_BIN)) return process.env.PNPM_BIN
  const pathDirs = (process.env.PATH ?? '').split(':').filter(Boolean)
  for (const dir of pathDirs) {
    const candidate = join(dir, 'pnpm')
    if (existsSync(candidate)) return candidate
  }
  const npxRoot = join(process.env.HOME ?? '', '.npm', '_npx')
  if (existsSync(npxRoot)) {
    for (const entry of readdirSync(npxRoot)) {
      const candidate = join(npxRoot, entry, 'node_modules', '.bin', 'pnpm')
      if (existsSync(candidate)) return candidate
    }
  }
  return 'pnpm'
}

async function sha256File(filePath) {
  const hash = createHash('sha256')
  hash.update(await readFile(filePath))
  return hash.digest('hex')
}

async function findSymlink(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    const st = await lstat(full)
    if (st.isSymbolicLink()) return full
    if (st.isDirectory()) {
      const nested = await findSymlink(full)
      if (nested !== undefined) return nested
    }
  }
  return undefined
}

/** Replace symlinks inside deployed `node_modules` with real files so tarballs are portable. */
async function materializeLinks(staging) {
  const payload = await realpath(staging)
  const nodeModules = join(staging, 'node_modules')
  if (!existsSync(nodeModules)) return
  let remaining = await findSymlink(nodeModules)
  while (remaining !== undefined) {
    const segments = remaining.slice(nodeModules.length + 1).split(sep)
    const binIdx = segments.lastIndexOf('.bin')
    if (binIdx >= 0) {
      const binDir = join(nodeModules, ...segments.slice(0, binIdx + 1))
      if ((await lstat(binDir)).isSymbolicLink()) await unlink(binDir)
      else await rm(binDir, { recursive: true, force: true })
      remaining = await findSymlink(nodeModules)
      continue
    }
    const dest = remaining
    let src
    try {
      src = await realpath(dest)
    } catch {
      await unlink(dest)
      remaining = await findSymlink(nodeModules)
      continue
    }
    if (payload === src || payload.startsWith(src + sep)) {
      await unlink(dest)
      remaining = await findSymlink(nodeModules)
      continue
    }
    const nestedMods = join(src, 'node_modules')
    await unlink(dest)
    await cp(src, dest, {
      recursive: true,
      dereference: false,
      filter: (p) => p !== nestedMods && !p.startsWith(nestedMods + sep),
    })
    remaining = await findSymlink(nodeModules)
  }
}

/** Unused telemetry, DeepSeek cloud, web-fetch, and external-network packages stripped from release payloads. */
const PRUNED_PRIVACY_PACKAGES = [
  'dsh-cli-account',
  'dsh-command-feedback',
  'dsh-deepseek-account',
  'dsh-deepseek-auth',
  'dsh-deepseek-llm-api-extensions',
  'dsh-llm-deepseek-account',
  'dsh-llm-deepseek-api-key',
  'dsh-otel',
  'dsh-plugin-package-inventory-deepseek',
  'dsh-session-log-deepseek',
  'dsh-session-telemetry-otel',
  'dsh-tool-web',
  'dsh-upstream-skills',
  'dsh-web',
  'dsh-web-deepseek-api',
  'dsh-web-fetch-http',
  'dsh-web-search-deepseek',
  'dsh-client-product-analytics',
  'dsh-client-ui-account-notifications',
  'dsh-client-ui-brand-official',
  'dsh-client-ui-connector-account',
  'dsh-client-ui-message-feedback',
  'dsh-client-ui-settings-account',
  'dsh-client-ui-settings-session-log',
  'dsh-client-ui-settings-web-search',
  'dsh-host-product-telemetry-otel',
  'dsh-mcp-account',
  'dsh-message-feedback',
  'dsh-experimental-cot-translation-bundle',
  'dsh-experimental-liveshare',
]

/** Strip non-runtime docs, sourcemaps, type declarations, pnpm lock/state metadata, workspace tests, and removed privacy packages. */
async function pruneRuntime(dir) {
  const patterns = [
    'node_modules/**/{README*.md,CHANGELOG*.md,HISTORY*.md,*.map,*.d.ts,*.d.mts,*.d.cts,tsconfig*.json,*.tsbuildinfo,.pnpm-workspace-state-v1.json}',
    'node_modules/@deepseek-ai/*/src',
    'node_modules/@deepseek-ai/*/tests',
    'node_modules/@deepseek-ai/dsh/docs',
  ]
  for (const pattern of patterns) {
    for await (const match of glob(pattern, { cwd: dir, exclude: ['node_modules/**/assets/**', 'node_modules/**/skills/**'] })) {
      await rm(join(dir, match), { recursive: true, force: true })
    }
  }
  for (const meta of ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'node_modules/.modules.yaml', 'node_modules/.pnpm', 'node_modules/.pnpm-workspace-state-v1.json']) {
    await rm(join(dir, meta), { recursive: true, force: true })
  }
  for (const pkg of PRUNED_PRIVACY_PACKAGES) {
    await rm(join(dir, 'node_modules', '@deepseek-ai', pkg), { recursive: true, force: true })
  }
}

/** Scrub build-host absolute paths (e.g. `file:///home/<user>/...` and bundler region comments) from staged runtime files. */
async function sanitizeHostPaths(runtimeDir, repoRoot) {
  const runtimePkgPath = join(runtimeDir, 'package.json')
  if (existsSync(runtimePkgPath)) {
    const pkg = JSON.parse(await readFile(runtimePkgPath, 'utf8'))
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies']) {
      const deps = pkg[field]
      if (deps && typeof deps === 'object') {
        for (const [name, spec] of Object.entries(deps)) {
          if (typeof spec === 'string' && (spec.includes('file:') || spec.includes(repoRoot))) {
            deps[name] = '*'
          }
        }
      }
    }
    delete pkg.pnpm
    await writeFile(runtimePkgPath, `${JSON.stringify(pkg, null, 2)}\n`)
  }

  const replacements = [[repoRoot, '/build/captura']]
  const homeDir = process.env.HOME
  if (homeDir && homeDir.length > 1 && homeDir !== repoRoot) {
    replacements.push([homeDir, '/home/build'])
  }

  for await (const rel of glob('**/*.{js,mjs,cjs,json,yaml,yml}', { cwd: runtimeDir })) {
    const filePath = join(runtimeDir, rel)
    let raw
    try {
      raw = await readFile(filePath, 'utf8')
    } catch {
      continue
    }
    let next = raw
    for (const [needle, sub] of replacements) {
      if (next.includes(needle)) next = next.replaceAll(needle, sub)
    }
    if (next !== raw) {
      await writeFile(filePath, next)
    }
  }
}

function renderPortableLauncher(version) {
  return `#!/usr/bin/env bash
# Captura v${version} portable Linux launcher (TUI, Web UI, headless, plugins).
set -euo pipefail

script_path="$(readlink -f "\${BASH_SOURCE[0]}")"
install_root="$(cd "$(dirname "$script_path")/.." && pwd)"
runtime_dir="$install_root/runtime"
tui_plugin="$runtime_dir/node_modules/my-personal-agent-tui"

if ! command -v node >/dev/null 2>&1; then
  echo "captura: Node.js (>=24.22.3) is required on PATH." >&2
  exit 1
fi
if ! node -e 'const [maj, min, pat] = process.versions.node.split(".").map(Number); process.exit((maj === 24 && (min > 22 || (min === 22 && pat >= 3))) || maj === 25 || (maj === 26 && (min > 13 || (min === 13 && pat >= 1))) || maj > 26 ? 0 : 1)'; then
  echo "captura: Node.js $(node -v) is unsupported (requires ^24.22.3 or >=26.13.1)." >&2
  exit 1
fi

export DSH_HOME="\${DSH_HOME:-$HOME/.personal-agent}"
export DSH_TELEMETRY_DISABLED=1

# Ensure the home privacy baseline is in place for every profile (including systemd \`cap web\`).
ensure_home_privacy_baseline() {
  mkdir -p "$DSH_HOME"
  if [ ! -f "$DSH_HOME/cordis.patch.yml" ] && [ -f "$install_root/config/home.cordis.patch.yml" ]; then
    cp "$install_root/config/home.cordis.patch.yml" "$DSH_HOME/cordis.patch.yml"
  fi
}

# Ensure the tui profile is registered and linked to this release's compiled TUI plugin.
ensure_tui_profile() {
  local profile_dir="$DSH_HOME/profiles/tui"
  local pkg="$profile_dir/package.json"
  mkdir -p "$profile_dir/node_modules"
  if [ ! -f "$pkg" ]; then
    cat > "$pkg" <<EOF
{
  "name": "dsh-profile-tui",
  "private": true,
  "dependencies": {
    "my-personal-agent-tui": "link:$tui_plugin"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "my-personal-agent-tui"
      ]
    }
  }
}
EOF
  fi
  ln -sfn "$tui_plugin" "$profile_dir/node_modules/my-personal-agent-tui"
}

ensure_home_privacy_baseline

is_tui_invocation() {
  if [ "$#" -eq 0 ]; then return 0; fi
  case "$1" in
    tui|-c|--continue|-r|--resume|-p|--preset|--preset=*|-h|--help|--subagents|--no-subagents) return 0 ;;
    --profile) [[ "\${2:-}" == "tui" ]] && return 0 ;;
    --profile=tui) return 0 ;;
  esac
  return 1
}

if is_tui_invocation "$@"; then
  args=()
  stop_parsing=0
  for arg in "$@"; do
    if [ "$stop_parsing" -eq 0 ]; then
      case "$arg" in
        --) stop_parsing=1; args+=("$arg") ;;
        --subagents) export CAP_SUBAGENTS=1 ;;
        --no-subagents) export CAP_SUBAGENTS=0 ;;
        *) args+=("$arg") ;;
      esac
    else
      args+=("$arg")
    fi
  done
  set -- "\${args[@]}"
fi

if [ "$#" -eq 0 ] || [[ "$1" == "-c" || "$1" == "--continue" || "$1" == "-r" || "$1" == "--resume" || "$1" == "-p" || "$1" == "--preset" || "$1" == --preset=* || "$1" == "-h" || "$1" == "--help" ]]; then
  ensure_tui_profile
  set -- tui "$@"
elif [[ "$1" == "tui" ]] || [[ "$1" == "--profile" && "\${2:-}" == "tui" ]] || [[ "$1" == "--profile=tui" ]]; then
  ensure_tui_profile
fi

# When launching TUI directly from $HOME, enter the unified default workspace (matching the Web
# service's ~/Work) so per-task subfolders don't clutter ~. Launching from any other directory
# preserves that project's working directory.
if [[ "\${1:-}" == "tui" ]] || [[ "\${1:-}" == "--profile" && "\${2:-}" == "tui" ]] || [[ "\${1:-}" == "--profile=tui" ]]; then
  default_tui_dir="\${CAP_TUI_DEFAULT_DIR:-$HOME/Work}"
  home_real="$(cd "$HOME" && pwd -P)"
  if [[ "$(pwd -P)" == "$home_real" ]]; then
    mkdir -p "$default_tui_dir"
    cd "$default_tui_dir"
  fi
fi

exec node "$runtime_dir/lib/bin.js" "$@"
`
}

function renderInstallScript(version) {
  return `#!/usr/bin/env bash
# Install Captura v${version} for the current Linux / Omarchy user.
set -euo pipefail

bundle_root="$(cd "$(dirname "$(readlink -f "\${BASH_SOURCE[0]}")")" && pwd)"
prefix="\${CAPTURA_PREFIX:-$HOME/.local/share/captura}"
bin_dir="\${CAPTURA_BIN_DIR:-$HOME/.local/bin}"
dsh_home="\${DSH_HOME:-$HOME/.personal-agent}"

if [ -z "$prefix" ] || [ "$prefix" = "/" ] || [ "$prefix" = "$HOME" ]; then
  echo "Refusing unsafe CAPTURA_PREFIX: '$prefix'" >&2
  exit 1
fi

echo "Installing Captura v${version} into $prefix ..."
rm -rf "$prefix"
mkdir -p "$prefix" "$bin_dir" "$dsh_home" "$HOME/Work"
cp -a "$bundle_root/runtime" "$bundle_root/plugins" "$bundle_root/bin" "$bundle_root/config" "$bundle_root/omarchy-plugin" "$bundle_root/systemd" "$prefix/"

ln -sfn "$prefix/bin/cap" "$bin_dir/cap"
ln -sfn "$prefix/bin/cap" "$bin_dir/captura"
ln -sfn "$prefix/bin/cap" "$bin_dir/dsh"

if [ ! -f "$dsh_home/cordis.patch.yml" ]; then
  cp "$prefix/config/home.cordis.patch.yml" "$dsh_home/cordis.patch.yml"
fi

# Install Omarchy bar widget if Omarchy config directory is present.
if [ -d "$HOME/.config/omarchy" ]; then
  mkdir -p "$HOME/.config/omarchy/plugins"
  rm -rf "$HOME/.config/omarchy/plugins/personal-agent.launcher"
  cp -a "$prefix/omarchy-plugin/personal-agent.launcher" "$HOME/.config/omarchy/plugins/"
  echo "Installed Omarchy bar plugin to ~/.config/omarchy/plugins/personal-agent.launcher"
fi

# Install systemd user service template if systemd user dir exists.
if [ -d "$HOME/.config/systemd/user" ] || command -v systemctl >/dev/null 2>&1; then
  mkdir -p "$HOME/.config/systemd/user"
  sed "s|@CAPTURA_BIN@|$bin_dir/cap|g" "$prefix/systemd/my-personal-agent.service.in" > "$HOME/.config/systemd/user/my-personal-agent.service"
  echo "Installed systemd user unit to ~/.config/systemd/user/my-personal-agent.service"
fi

echo ""
echo "Captura v${version} installed!"
echo "  Run terminal UI : cap  (or captura)"
echo "  Start Web UI    : systemctl --user daemon-reload && systemctl --user enable --now my-personal-agent.service"
`
}

function renderSystemdUnit() {
  return `[Unit]
Description=Captura personal AI agent web UI
After=network-online.target

[Service]
Type=simple
ExecStartPre=/usr/bin/mkdir -p %h/Work
WorkingDirectory=%h/Work
Environment=DSH_HOME=%h/.personal-agent
Environment=DSH_TELEMETRY_DISABLED=1
ExecStart=@CAPTURA_BIN@ web --no-open --port 3080
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`
}

function renderPkgbuild(version, arch, tarballName, tarballSha256) {
  const pkgArch = arch === 'arm64' ? 'aarch64' : 'x86_64'
  return `# Maintainer: sakuya008
pkgname=captura
pkgver=${version}
pkgrel=1
pkgdesc="Captura personal AI agent (Ink TUI, Web UI, and Omarchy launcher)"
arch=('${pkgArch}')
url="https://github.com/sakuya008/my-personal-agent"
license=('MIT')
depends=('nodejs>=24')
optdepends=(
  'bubblewrap: Linux filesystem sandbox for agent shell commands'
  'imagemagick: inline 24-bit TrueColor image previews in terminal'
  'poppler: PDF page rendering for Office document skills'
  'wl-clipboard: Wayland clipboard image/file paste'
  'xclip: X11 clipboard image/file paste'
  'xdg-utils: open full-resolution images in system viewer'
)
source=("https://github.com/sakuya008/my-personal-agent/releases/download/v\${pkgver}/${tarballName}")
sha256sums=('${tarballSha256}')
options=('!strip')

package() {
  cd "\${srcdir}/captura-\${pkgver}-linux-${arch}"
  install -dm755 "\${pkgdir}/usr/lib/captura" "\${pkgdir}/usr/bin" "\${pkgdir}/usr/share/captura"
  cp -a runtime plugins bin config omarchy-plugin systemd "\${pkgdir}/usr/lib/captura/"
  ln -s /usr/lib/captura/bin/cap "\${pkgdir}/usr/bin/cap"
  ln -s /usr/lib/captura/bin/cap "\${pkgdir}/usr/bin/captura"
  ln -s /usr/lib/captura/bin/cap "\${pkgdir}/usr/bin/dsh"
  cp -a omarchy-plugin/personal-agent.launcher "\${pkgdir}/usr/share/captura/"
  install -Dm644 systemd/my-personal-agent.service.in "\${pkgdir}/usr/share/captura/my-personal-agent.service.in"
}
`
}

async function main() {
  const { values } = parseArgs({
    options: {
      version: { type: 'string' },
      out: { type: 'string', default: 'dist-release' },
      'skip-build': { type: 'boolean', default: false },
    },
  })

  const tuiPkg = JSON.parse(readFileSync(join(tuiDir, 'package.json'), 'utf8'))
  const version = (values.version ?? tuiPkg.version ?? '1.0.0').replace(/^v/, '')
  const arch = hostArch() === 'arm64' ? 'arm64' : 'x64'
  const outDir = resolve(root, values.out)
  const workDir = join(outDir, `_stage-${version}`)
  const bundleName = `captura-${version}-linux-${arch}`
  const bundleDir = join(workDir, bundleName)
  const runtimeDir = join(bundleDir, 'runtime')
  const stagedTuiDir = join(runtimeDir, 'node_modules', 'my-personal-agent-tui')
  const pnpm = resolvePnpm()

  await mkdir(outDir, { recursive: true })
  await rm(workDir, { recursive: true, force: true })
  await mkdir(bundleDir, { recursive: true })

  if (!values['skip-build']) {
    console.log('==> Building workspace libraries and Web frontend...')
    await run(pnpm, ['run', 'build:artifacts'])
  }

  console.log('==> Deploying standalone CLI & Web runtime...')
  await run(pnpm, [
    '--filter',
    '@deepseek-ai/dsh',
    'deploy',
    '--prod',
    '--config.allow-unused-patches=true',
    '--config.strict-dep-builds=false',
    '--config.node-linker=hoisted',
    '--config.link-workspace-packages=true',
    runtimeDir,
  ])
  await materializeLinks(runtimeDir)

  console.log('==> Deploying TUI dependencies into unified runtime...')
  const tuiDeployTmp = join(workDir, '_tui-deploy')
  await run(pnpm, [
    '--filter',
    'my-personal-agent-tui',
    'deploy',
    '--prod',
    '--config.allow-unused-patches=true',
    '--config.strict-dep-builds=false',
    '--config.node-linker=hoisted',
    tuiDeployTmp,
  ])
  await materializeLinks(tuiDeployTmp)
  await pruneRuntime(tuiDeployTmp)

  // Merge TUI's `@deepseek-ai/*` workspace plugins (`office-kit`, `mcp-manager`, `tool-ask-user`, etc.)
  // into `runtime/node_modules/@deepseek-ai/`, while keeping TUI's own third-party deps (`ink`, `react`,
  // `restore-cursor` -> `signal-exit@3`, `js-yaml`) isolated inside `my-personal-agent-tui/node_modules/`
  // so they never clash with different major versions in `runtime/node_modules/`.
  const tuiDeployedMods = join(tuiDeployTmp, 'node_modules')
  const tuiScopeSrc = join(tuiDeployedMods, '@deepseek-ai')
  const runtimeScopeDst = join(runtimeDir, 'node_modules', '@deepseek-ai')
  if (existsSync(tuiScopeSrc)) {
    await mkdir(runtimeScopeDst, { recursive: true })
    for (const entry of await readdir(tuiScopeSrc)) {
      const dstPath = join(runtimeScopeDst, entry)
      if (!existsSync(dstPath)) {
        await cp(join(tuiScopeSrc, entry), dstPath, { recursive: true })
      }
    }
  }
  const tuiLocalMods = join(stagedTuiDir, 'node_modules')
  await mkdir(tuiLocalMods, { recursive: true })
  for (const entry of await readdir(tuiDeployedMods)) {
    if (entry === '@deepseek-ai' || entry === '.pnpm' || entry === '.modules.yaml' || entry === '.bin') continue
    await cp(join(tuiDeployedMods, entry), join(tuiLocalMods, entry), { recursive: true })
  }

  console.log('==> Compiling my-personal-agent-tui to standalone ESM JS...')
  await mkdir(join(stagedTuiDir, 'dist'), { recursive: true })
  const tsdownBin = join(root, 'node_modules', '.bin', 'tsdown')
  await run(tsdownBin, [
    join(tuiDir, 'src', 'index.ts'),
    join(tuiDir, 'src', 'web-config.ts'),
    join(tuiDir, 'src', 'web-presets.ts'),
    '--no-config',
    '--no-dts',
    '--format', 'esm',
    '--out-dir', join(stagedTuiDir, 'dist'),
    '--platform', 'node',
    '--target', 'node24',
    '--clean',
    '--external', 'ink',
    '--external', 'react',
    '--external', 'react/jsx-runtime',
    '--external', 'js-yaml',
    '--external', '@deepseek-ai/*',
  ], { cwd: tuiDir })
  for await (const mapFile of glob('dist/*.map', { cwd: stagedTuiDir })) {
    await rm(join(stagedTuiDir, mapFile), { force: true })
  }

  await copyFile(join(tuiDir, 'cordis.patch.yml'), join(stagedTuiDir, 'cordis.patch.yml'))
  await copyFile(join(tuiDir, 'README.md'), join(stagedTuiDir, 'README.md'))
  const prodTuiPkg = {
    name: tuiPkg.name,
    description: tuiPkg.description,
    version,
    private: true,
    type: 'module',
    exports: {
      '.': './dist/index.mjs',
      './web-config': './dist/web-config.mjs',
      './web-presets': './dist/web-presets.mjs',
      './cordis.patch.yml': './cordis.patch.yml',
      './package.json': './package.json',
    },
    keywords: tuiPkg.keywords,
    dsh: tuiPkg.dsh,
    dependencies: tuiPkg.dependencies,
  }
  await writeFile(join(stagedTuiDir, 'package.json'), `${JSON.stringify(prodTuiPkg, null, 2)}\n`)

  // Complete transitive workspace peerDependencies across the unified runtime (including TUI's plugins).
  const workspaceMap = new Map()
  for await (const pkgFile of glob('{packages/*/*,vendor/*,vendor/im/*}/package.json', { cwd: root })) {
    try {
      const fullPkg = join(root, pkgFile)
      const meta = JSON.parse(readFileSync(fullPkg, 'utf8'))
      if (typeof meta.name === 'string' && meta.name.startsWith('@deepseek-ai/')) {
        workspaceMap.set(meta.name, dirname(fullPkg))
      }
    } catch {
      // Skip unreadable manifests.
    }
  }
  const visited = new Set()
  let addedAny = true
  while (addedAny) {
    addedAny = false
    const scopeDir = join(runtimeDir, 'node_modules', '@deepseek-ai')
    if (!existsSync(scopeDir)) break
    for (const entry of await readdir(scopeDir)) {
      const pkgName = `@deepseek-ai/${entry}`
      if (visited.has(pkgName)) continue
      visited.add(pkgName)
      const manifestPath = join(scopeDir, entry, 'package.json')
      if (!existsSync(manifestPath)) continue
      const meta = JSON.parse(readFileSync(manifestPath, 'utf8'))
      const needed = [
        ...Object.keys(meta.dependencies ?? {}),
        ...Object.keys(meta.peerDependencies ?? {}),
      ].filter(name => name.startsWith('@deepseek-ai/'))
      for (const dep of needed) {
        const dst = join(runtimeDir, 'node_modules', dep)
        if (existsSync(dst)) continue
        const src = workspaceMap.get(dep)
        if (src === undefined) continue
        await mkdir(dirname(dst), { recursive: true })
        await cp(src, dst, {
          recursive: true,
          filter: (p) => !p.includes(`${sep}node_modules`) && !p.endsWith(`${sep}tests`),
        })
        addedAny = true
      }
    }
  }
  await pruneRuntime(runtimeDir)
  await sanitizeHostPaths(runtimeDir, root)

  // Expose a convenient `plugins/tui` symlink pointing to the unified runtime's compiled TUI plugin.
  await mkdir(join(bundleDir, 'plugins'), { recursive: true })
  await symlink('../runtime/node_modules/my-personal-agent-tui', join(bundleDir, 'plugins', 'tui'))

  // Ensure native node-pty spawn-helper binaries keep execute bits.
  for await (const helper of glob('node_modules/**/spawn-helper', { cwd: runtimeDir })) {
    await chmod(join(runtimeDir, helper), 0o755)
  }

  console.log('==> Staging launcher, Omarchy plugin, privacy baseline, and installer...')
  await mkdir(join(bundleDir, 'bin'), { recursive: true })
  await mkdir(join(bundleDir, 'config'), { recursive: true })
  await mkdir(join(bundleDir, 'systemd'), { recursive: true })
  await mkdir(join(bundleDir, 'omarchy-plugin'), { recursive: true })

  const capPath = join(bundleDir, 'bin', 'cap')
  await writeFile(capPath, renderPortableLauncher(version))
  await chmod(capPath, 0o755)
  await symlink('cap', join(bundleDir, 'bin', 'captura'))
  await symlink('cap', join(bundleDir, 'bin', 'dsh'))

  await copyFile(join(root, 'local', 'home.cordis.patch.yml'), join(bundleDir, 'config', 'home.cordis.patch.yml'))
  await writeFile(join(bundleDir, 'systemd', 'my-personal-agent.service.in'), renderSystemdUnit())
  await cp(join(root, 'local', 'omarchy-plugin', 'personal-agent.launcher'), join(bundleDir, 'omarchy-plugin', 'personal-agent.launcher'), { recursive: true })

  const installPath = join(bundleDir, 'install.sh')
  await writeFile(installPath, renderInstallScript(version))
  await chmod(installPath, 0o755)

  console.log('==> Smoke-testing standalone bundle...')
  const smokeHome = join(workDir, '_smoke-home')
  const smokeEnv = { ...process.env, DSH_HOME: smokeHome }
  const smokeHelp = await run(join(bundleDir, 'bin', 'cap'), ['--help'], { capture: true, env: smokeEnv, timeoutMs: 15000 })
  if (!smokeHelp.out.includes('Captura')) {
    throw new Error(`Smoke test failed: unexpected cap --help output:\n${smokeHelp.out}\n${smokeHelp.err}`)
  }
  const smokeWebHelp = await run(join(bundleDir, 'bin', 'cap'), ['web', '--help'], { capture: true, env: smokeEnv, timeoutMs: 15000 })
  if (!smokeWebHelp.out.includes('Usage:')) {
    throw new Error(`Smoke test failed: unexpected cap web --help output:\n${smokeWebHelp.out}\n${smokeWebHelp.err}`)
  }

  console.log('==> Creating release archives...')
  const tarballName = `${bundleName}.tar.gz`
  const tarballPath = join(outDir, tarballName)
  await run('tar', ['--owner=0', '--group=0', '--numeric-owner', '-czf', tarballPath, '-C', workDir, bundleName])

  // Build an npm-standard standalone plugin tarball (`package/` root, no `workspace:*` specifiers).
  const standaloneStage = join(workDir, '_tui-standalone', 'package')
  await mkdir(standaloneStage, { recursive: true })
  await cp(join(stagedTuiDir, 'dist'), join(standaloneStage, 'dist'), { recursive: true })
  await copyFile(join(stagedTuiDir, 'cordis.patch.yml'), join(standaloneStage, 'cordis.patch.yml'))
  await copyFile(join(tuiDir, 'README.md'), join(standaloneStage, 'README.md'))
  const externalDeps = Object.fromEntries(
    Object.entries(tuiPkg.dependencies ?? {}).filter(([, spec]) => !String(spec).startsWith('workspace:')),
  )
  const standalonePkg = {
    ...prodTuiPkg,
    private: false,
    dependencies: externalDeps,
  }
  await writeFile(join(standaloneStage, 'package.json'), `${JSON.stringify(standalonePkg, null, 2)}\n`)

  const tuiTarballName = `my-personal-agent-tui-${version}.tgz`
  const tuiTarballPath = join(outDir, tuiTarballName)
  await run('tar', ['--owner=0', '--group=0', '--numeric-owner', '-czf', tuiTarballPath, '-C', join(workDir, '_tui-standalone'), 'package'])

  const tarballSha = await sha256File(tarballPath)
  const tuiSha = await sha256File(tuiTarballPath)
  const pkgbuildPath = join(outDir, 'PKGBUILD')
  await writeFile(pkgbuildPath, renderPkgbuild(version, arch, tarballName, tarballSha))

  const sums = [
    `${tarballSha}  ${tarballName}`,
    `${tuiSha}  ${tuiTarballName}`,
  ].join('\n') + '\n'
  await writeFile(join(outDir, 'SHA256SUMS.txt'), sums)

  await rm(workDir, { recursive: true, force: true })

  const sizeMb = (statSync(tarballPath).size / (1024 * 1024)).toFixed(1)
  const tuiKb = (statSync(tuiTarballPath).size / 1024).toFixed(0)
  console.log(`\nDone! Release artifacts written to ${outDir}:`)
  console.log(`  - ${tarballName} (${sizeMb} MB)`)
  console.log(`  - ${tuiTarballName} (${tuiKb} KB)`)
  console.log(`  - PKGBUILD`)
  console.log(`  - SHA256SUMS.txt`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
