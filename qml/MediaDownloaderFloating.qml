// ============================================================================
// MediaDownloaderFloating — Ventana flotante independiente
// ============================================================================
// Se abre como PanelWindow en modo popup/flotante.
// Reutiliza MediaDownloaderPanel como contenido.
// ============================================================================

import qs
import qs.services
import qs.modules.common
import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Wayland
import Quickshell.Hyprland

import qs.modules.ii.mediaDownloader

Scope {
    id: root

    property int windowWidth: 480
    property int windowHeight: 640

    // ─── Ventana ──────────────────────────────────────────────────────────

    PanelWindow {
        id: floatingWindow
        visible: GlobalStates.mediaDownloaderFloatingOpen ?? false

        function hide() {
            if (typeof GlobalStates.mediaDownloaderFloatingOpen !== "undefined") {
                GlobalStates.mediaDownloaderFloatingOpen = false;
            }
        }

        implicitWidth: root.windowWidth
        implicitHeight: root.windowHeight
        WlrLayershell.namespace: "quickshell:mediaDownloader"
        WlrLayershell.layer: WlrLayer.Top
        WlrLayershell.keyboardFocus: visible ? WlrKeyboardFocus.OnDemand : WlrKeyboardFocus.None
        color: "transparent"

        onVisibleChanged: {
            if (visible) {
                GlobalFocusGrab.addDismissable(floatingWindow);
            } else {
                GlobalFocusGrab.removeDismissable(floatingWindow);
            }
        }

        Connections {
            target: GlobalFocusGrab
            function onDismissed() {
                floatingWindow.hide();
            }
        }

        // ─── Contenido ────────────────────────────────────────────────────

        Rectangle {
            anchors.fill: parent
            radius: Appearance.rounding.screenRounding
            color: Appearance.colors.colLayer0
            border.width: 1
            border.color: Appearance.colors.colLayer0Border
            clip: true

            MediaDownloaderPanel {
                anchors.fill: parent
                showCloseButton: true
                onCloseRequested: floatingWindow.hide()
            }
        }
    }

    // ─── IPC para toggle ──────────────────────────────────────────────────

    IpcHandler {
        target: "mediaDownloaderFloating"

        function toggle() {
            if (typeof GlobalStates.mediaDownloaderFloatingOpen !== "undefined") {
                GlobalStates.mediaDownloaderFloatingOpen = !GlobalStates.mediaDownloaderFloatingOpen;
            }
        }

        function open() {
            if (typeof GlobalStates.mediaDownloaderFloatingOpen !== "undefined") {
                GlobalStates.mediaDownloaderFloatingOpen = true;
            }
        }

        function close() {
            if (typeof GlobalStates.mediaDownloaderFloatingOpen !== "undefined") {
                GlobalStates.mediaDownloaderFloatingOpen = false;
            }
        }
    }

    GlobalShortcut {
        name: "mediaDownloaderFloatingToggle"
        description: "Toggles Media Download Center floating window"

        onPressed: {
            if (typeof GlobalStates.mediaDownloaderFloatingOpen !== "undefined") {
                GlobalStates.mediaDownloaderFloatingOpen = !GlobalStates.mediaDownloaderFloatingOpen;
            }
        }
    }
}
