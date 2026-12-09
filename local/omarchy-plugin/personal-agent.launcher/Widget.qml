import QtQuick
import QtQuick.Shapes
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Ui

// Captura launcher.
//   left click    focus the open agent window, or open the web UI as an app window
//   right click   open the web UI in a normal browser tab
//   middle click  restart the agent service
// The mark is dimmed while the service is down; any click starts it.
BarWidget {
  id: root
  moduleName: "personal-agent.launcher"

  readonly property string url: String(setting("url", "http://127.0.0.1:3080/"))
  readonly property string service: String(setting("service", "my-personal-agent.service"))
  readonly property int pollSec: Math.max(5, Math.min(300, Number(setting("pollSec", 15))))
  readonly property string pluginDir: decodeURIComponent(String(Qt.resolvedUrl(".")).replace(/^file:\/\//, "")).replace(/\/$/, "")
  readonly property string launcher: pluginDir + "/launch.sh"

  property bool serviceUp: false
  property bool checked: false
  property int recheckRemaining: 0

  readonly property color barForeground: bar ? bar.barForeground : Color.foreground
  readonly property color iconColor: serviceUp ? barForeground : Qt.darker(barForeground, 1.55)

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  function launch(action) {
    Util.execArgv([launcher, action, url, service])
    // Poll a few times during cold start/restart so the icon updates promptly even if startup takes >3s.
    recheckRemaining = 4
    recheck.restart()
  }

  function refresh() {
    if (!statusProc.running) statusProc.running = true
  }

  Process {
    id: statusProc
    command: ["systemctl", "--user", "is-active", "--quiet", root.service]
    onExited: function(exitCode) {
      root.serviceUp = exitCode === 0
      root.checked = true
    }
  }

  Timer {
    interval: root.pollSec * 1000
    repeat: true
    running: true
    triggeredOnStart: true
    onTriggered: root.refresh()
  }

  Timer {
    id: recheck
    interval: 2000
    repeat: true
    onTriggered: {
      root.refresh()
      root.recheckRemaining -= 1
      if (root.recheckRemaining <= 0) recheck.stop()
    }
  }

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    tooltipText: !root.checked ? strings.t("tooltip.checking")
      : root.serviceUp ? strings.t("tooltip.running")
      : strings.t("tooltip.stopped")
    iconComponent: Component {
      // The agent mark (BrandMark in the fork's ui-primitives): a neutron beam piercing a cancer
      // cell, symmetric about its diagonal. The bar scales icons to its 12 px icon size, so this
      // variant widens the rays and the channel and leaves the channel empty.
      Item {
        width: 24
        height: 24
        Shape {
          anchors.fill: parent
          antialiasing: true
          preferredRendererType: Shape.CurveRenderer
          ShapePath {
            fillColor: root.iconColor
            fillRule: ShapePath.OddEvenFill
            strokeWidth: -1
            strokeColor: "transparent"
            PathSvg { path: "M6.989 8.616L17.184 18.811A7.3 7.3 0 0 1 6.989 8.616ZM10.438 12.064L13.736 15.362A2.6 2.6 0 0 1 10.438 12.064ZM8.616 6.989L18.811 17.184A7.3 7.3 0 0 0 8.616 6.989ZM12.064 10.438L15.362 13.736A2.6 2.6 0 0 0 12.064 10.438Z" }
          }
          ShapePath {
            fillColor: root.iconColor
            fillRule: ShapePath.WindingFill
            strokeWidth: -1
            strokeColor: "transparent"
            PathSvg { path: "M1.365 2.373L6.739 7.747A0.712 0.712 0 0 1 7.747 6.739L2.373 1.365A0.712 0.712 0 0 1 1.365 2.373ZM18.053 19.061L19.255 20.263A0.712 0.712 0 0 1 20.263 19.255L19.061 18.053A0.712 0.712 0 0 1 18.053 19.061ZM0.101 4.485L4.415 8.799A0.600 0.600 0 0 1 5.263 7.950L0.950 3.637A0.600 0.600 0 0 1 0.101 4.485ZM3.637 0.950L7.950 5.263A0.600 0.600 0 0 1 8.799 4.415L4.485 0.101A0.600 0.600 0 0 1 3.637 0.950Z" }
          }
        }
      }
    }
    onPressed: function(b) {
      if (b === Qt.RightButton) root.launch("tab")
      else if (b === Qt.MiddleButton) root.launch("restart")
      else root.launch("open")
    }
  }
}
