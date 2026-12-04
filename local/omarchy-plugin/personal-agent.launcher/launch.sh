#!/bin/bash
# Open the my personal agent web UI from the Omarchy bar.
#   launch.sh open    [url] [service]  focus an open agent window, else open it as a web app
#   launch.sh tab     [url] [service]  open it in a normal browser tab
#   launch.sh restart [url] [service]  restart the agent service
# The service is started first when it is not running. The web UI needs its login token
# once per service start; the token is in: journalctl --user -u <service> -n 5 -o cat

set -u
ACTION="${1:-open}"
URL="${2:-http://127.0.0.1:3080/}"
SERVICE="${3:-my-personal-agent.service}"
TITLE="my personal agent"

notify() {
  if command -v omarchy-notification-send >/dev/null 2>&1; then
    omarchy-notification-send -g 󰚩 "$TITLE" "$1"
  else
    notify-send "$TITLE" "$1"
  fi
}

wait_ready() {
  for _ in $(seq 1 120); do
    curl -s -o /dev/null -m 1 "$URL" && return 0
    sleep 0.25
  done
  return 1
}

ensure_running() {
  if ! systemctl --user is-active --quiet "$SERVICE"; then
    if ! systemctl --user start "$SERVICE"; then
      notify "无法启动 $SERVICE，查看：journalctl --user -u $SERVICE"
      exit 1
    fi
  fi
  if ! wait_ready; then
    notify "$SERVICE 已启动，但 $URL 30 秒内没有响应"
    exit 1
  fi
}

# A web-app window (class chrome-127.0.0.1__…), or a browser window whose
# active tab is the agent UI. Terminals titled like the agent don't count.
find_window() {
  local host
  host=$(sed -E 's#^[a-z]+://([^/:]+).*#\1#' <<<"$URL")
  hyprctl clients -j 2>/dev/null | jq -r --arg host "$host" --arg title "$TITLE" '
    .[] | select(
      (.class | ascii_downcase | startswith("chrome-" + $host))
      or ((.class | test("^(chromium|google-chrome|brave-browser|vivaldi|microsoft-edge|helium)"; "i"))
          and (.title | contains($title)))
    ) | .address' | head -n1
}

focus() {
  hyprctl dispatch "hl.dsp.focus({ window = \"address:$1\" })" >/dev/null 2>&1 \
    || hyprctl dispatch focuswindow "address:$1" >/dev/null
}

case "$ACTION" in
  open)
    addr=$(find_window)
    if [[ -n $addr ]]; then
      focus "$addr"
      # Bring the service back too, in case the page is open but the server died.
      systemctl --user is-active --quiet "$SERVICE" || ensure_running
      exit 0
    fi
    ensure_running
    exec omarchy-launch-webapp "$URL"
    ;;
  tab)
    ensure_running
    exec omarchy-launch-browser "$URL"
    ;;
  restart)
    if systemctl --user restart "$SERVICE" && wait_ready; then
      notify "已重启 $SERVICE"
    else
      notify "重启 $SERVICE 失败，查看：journalctl --user -u $SERVICE"
      exit 1
    fi
    ;;
  *)
    echo "usage: $0 {open|tab|restart} [url] [service]" >&2
    exit 2
    ;;
esac
