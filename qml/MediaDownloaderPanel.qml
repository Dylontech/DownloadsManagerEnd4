pragma ComponentBehavior: Bound

// ============================================================================
// MediaDownloaderPanel — Panel completo (modo sidebar)
// ============================================================================
// Diseñado para ocupar todo el espacio de la sidebar derecha.
// Incluye: descargas activas, historial, favoritos, configuración.
// ============================================================================

import qs.services
import qs.modules.common
import qs.modules.common.widgets
import Quickshell
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

import qs.modules.ii.mediaDownloader

Item {
    id: root

    readonly property var ipc: MediaDownloaderIPC
    property bool showCloseButton: false
    signal closeRequested()

    Component.onCompleted: {
        if (root.ipc.backendReady) root.loadConfig();
    }

    Connections {
        target: MediaDownloaderIPC
        function onBackendReadyChanged() {
            if (MediaDownloaderIPC.backendReady) root.loadConfig();
        }
    }

    // ─── Config ───────────────────────────────────────────────────────────

    property string defaultPath: "~/Descargas/MediaDownloadCenter"
    property int maxConcurrent: 3
    property bool autoThumbnail: true
    property bool autoSubtitles: false
    property bool notifications: true
    property string cookiesFromBrowser: ""
    property string cookiesFile: ""

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: 16
        spacing: 12

        RowLayout {
            Layout.fillWidth: true
            spacing: 10

            Rectangle {
                Layout.preferredWidth: 36
                Layout.preferredHeight: 36
                radius: Appearance.rounding.small
                color: Appearance.colors.colPrimaryContainer
                MaterialSymbol {
                    anchors.centerIn: parent
                    text: "download"
                    iconSize: 22
                    color: Appearance.colors.colOnPrimaryContainer
                }
            }

            StyledText {
                Layout.fillWidth: true
                text: Translation.tr("Media Download Center")
                font.pixelSize: Appearance.font.pixelSize.large
                font.weight: Font.DemiBold
                color: Appearance.colors.colOnLayer0
                elide: Text.ElideRight
            }

            RippleButton {
                visible: root.showCloseButton
                Layout.preferredWidth: 34
                Layout.preferredHeight: 34
                buttonRadius: height / 2
                colBackground: Appearance.colors.colLayer1
                Accessible.name: Translation.tr("Close")
                onClicked: root.closeRequested()
                MaterialSymbol {
                    anchors.centerIn: parent
                    text: "close"
                    iconSize: 19
                    color: Appearance.colors.colOnSurfaceVariant
                }
            }
        }

        DownloadForm {
            id: form
            Layout.fillWidth: true
            onDownloadStarted: {
                if (tabBar.currentIndex === 0) activeList.refresh();
                else tabBar.currentIndex = 0;
            }
        }

        DownloadTabs {
            id: tabBar
            activeCount: activeList.count
            onCurrentIndexChanged: {
                if (currentIndex === 0) activeList.refresh();
                if (currentIndex === 1) historyList.refresh();
                if (currentIndex === 2) favoritesList.refresh();
            }
        }

        // ─── Content Area ─────────────────────────────────────────────────

        Rectangle {
            Layout.fillWidth: true
            Layout.fillHeight: true
            radius: Appearance.rounding.normal
            color: Appearance.colors.colLayer1
            clip: true

            SwipeView {
                id: swipeView
                anchors.fill: parent
                currentIndex: tabBar.currentIndex
                interactive: false

                // ─── Tab: Active Downloads ────────────────────────────────
                Item {
                    MediaActiveList {
                        id: activeList
                        anchors.fill: parent
                        anchors.margins: 8
                        emptyHint: form.idle ? Translation.tr("Paste a link to start downloading") : ""
                    }
                }

                // ─── Tab: History ─────────────────────────────────────────
                Item {
                    MediaHistoryList {
                        id: historyList
                        anchors.fill: parent
                        anchors.margins: 8
                        mode: "history"
                    }
                }

                // ─── Tab: Favorites ───────────────────────────────────────
                Item {
                    MediaHistoryList {
                        id: favoritesList
                        anchors.fill: parent
                        anchors.margins: 8
                        mode: "favorites"
                    }
                }

                // ─── Tab: Config ──────────────────────────────────────────
                Item {
                    Flickable {
                        anchors.fill: parent
                        anchors.margins: 8
                        contentHeight: configColumn.implicitHeight
                        clip: true

                        ColumnLayout {
                            id: configColumn
                            width: parent.width
                            spacing: 10

                            // ─── Descargas ────────────────────────────
                            ConfigSection {
                                title: Translation.tr("Downloads")

                                StyledText {
                                    Layout.fillWidth: true
                                    text: Translation.tr("Download Path")
                                    font.pixelSize: Appearance.font.pixelSize.small
                                    color: Appearance.colors.colOnLayer0
                                    opacity: 0.8
                                }

                                MaterialTextField {
                                    id: pathField
                                    Layout.fillWidth: true
                                    text: root.defaultPath
                                    onEditingFinished: {
                                        root.ipc.setConfig("default_download_path", text);
                                    }
                                }

                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: 8

                                    StyledText {
                                        Layout.fillWidth: true
                                        text: Translation.tr("Max Concurrent")
                                        font.pixelSize: Appearance.font.pixelSize.small
                                        color: Appearance.colors.colOnLayer0
                                        opacity: 0.8
                                    }

                                    StyledSpinBox {
                                        id: concurrentSpin
                                        from: 1
                                        to: 10
                                        value: root.maxConcurrent
                                        onValueModified: {
                                            root.ipc.setConfig("max_concurrent_downloads", String(value));
                                        }
                                    }
                                }

                                ConfigSwitch {
                                    Layout.fillWidth: true
                                    text: Translation.tr("Auto-download thumbnails")
                                    checked: root.autoThumbnail
                                    onCheckedChanged: {
                                        if (checked === root.autoThumbnail) return;
                                        root.autoThumbnail = checked;
                                        root.ipc.setConfig("auto_download_thumbnail", checked ? "true" : "false");
                                    }
                                }

                                ConfigSwitch {
                                    Layout.fillWidth: true
                                    text: Translation.tr("Auto-download subtitles")
                                    checked: root.autoSubtitles
                                    onCheckedChanged: {
                                        if (checked === root.autoSubtitles) return;
                                        root.autoSubtitles = checked;
                                        root.ipc.setConfig("auto_download_subtitles", checked ? "true" : "false");
                                    }
                                }

                                ConfigSwitch {
                                    Layout.fillWidth: true
                                    text: Translation.tr("Desktop notifications")
                                    checked: root.notifications
                                    onCheckedChanged: {
                                        if (checked === root.notifications) return;
                                        root.notifications = checked;
                                        root.ipc.setConfig("enable_notifications", checked ? "true" : "false");
                                    }
                                }
                            }

                            // ─── Cookies ──────────────────────────────
                            ConfigSection {
                                title: Translation.tr("Cookies (anti-bot)")

                                StyledText {
                                    Layout.fillWidth: true
                                    text: Translation.tr("Some services ask for a logged-in session. Import the cookies from your browser.")
                                    font.pixelSize: Appearance.font.pixelSize.smaller
                                    color: Appearance.colors.colOnLayer0
                                    opacity: 0.85
                                    wrapMode: Text.WordWrap
                                }

                                StyledComboBox {
                                    id: cookiesBrowserCombo
                                    Layout.fillWidth: true
                                    implicitHeight: 36
                                    buttonIcon: "cookie"
                                    model: [
                                        { text: Translation.tr("Disabled"), value: "" },
                                        { text: "Firefox", value: "firefox" },
                                        { text: "Chrome", value: "chrome" },
                                        { text: "Chromium", value: "chromium" },
                                        { text: "Brave", value: "brave" },
                                        { text: "Edge", value: "edge" },
                                        { text: "Opera", value: "opera" },
                                        { text: "Vivaldi", value: "vivaldi" },
                                    ]
                                    textRole: "text"
                                    valueRole: "value"
                                    currentIndex: {
                                        for (let i = 0; i < model.length; i++) {
                                            if (model[i].value === root.cookiesFromBrowser) return i;
                                        }
                                        return 0;
                                    }
                                    onActivated: (index) => {
                                        const browser = model[index].value;
                                        root.cookiesFromBrowser = browser;
                                        // El archivo y el navegador son excluyentes
                                        root.cookiesFile = "";
                                        cookiesPathField.text = "";
                                        root.ipc.setConfig("cookies_file", "");
                                        root.ipc.setConfig("cookies_from_browser", browser);
                                    }
                                }

                                MaterialTextField {
                                    id: cookiesPathField
                                    Layout.fillWidth: true
                                    placeholderText: Translation.tr("...or path to cookies.txt")
                                    text: root.cookiesFile
                                    onEditingFinished: {
                                        root.cookiesFile = text;
                                        root.ipc.setConfig("cookies_file", text);
                                    }
                                }
                            }

                            Item { Layout.fillHeight: true }
                        }
                    }
                }

                // ─── Tab: Logs ────────────────────────────────────────────
                Item {
                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 8
                        spacing: 4

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8

                            StyledText {
                                Layout.fillWidth: true
                                text: Translation.tr("Connection Logs")
                                font.pixelSize: Appearance.font.pixelSize.small
                                font.weight: Font.Medium
                                color: Appearance.colors.colOnLayer0
                            }

                            RippleButton {
                                buttonRadius: Appearance.rounding.small
                                buttonColor: Appearance.colors.colLayer2
                                implicitWidth: 68
                                implicitHeight: 32

                                StyledText {
                                    anchors.centerIn: parent
                                    text: Translation.tr("Copy")
                                    font.pixelSize: Appearance.font.pixelSize.smaller
                                    color: Appearance.colors.colOnLayer0
                                }

                                onClicked: {
                                    const texts = [];
                                    for (const entry of root.ipc.logBuffer) {
                                        texts.push(entry.time + " " + entry.message);
                                    }
                                    Quickshell.clipboardText = texts.join("\n");
                                    root.ipc.addLog("Logs copied to clipboard", "ok");
                                }
                            }

                            RippleButton {
                                buttonRadius: Appearance.rounding.small
                                buttonColor: Appearance.colors.colLayer2
                                implicitWidth: 68
                                implicitHeight: 32

                                StyledText {
                                    anchors.centerIn: parent
                                    text: Translation.tr("Clear")
                                    font.pixelSize: Appearance.font.pixelSize.smaller
                                    color: Appearance.colors.colOnLayer0
                                }

                                onClicked: {
                                    root.ipc.logBuffer = [];
                                }
                            }
                        }

                        ListView {
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            spacing: 1
                            clip: true

                            model: root.ipc.logBuffer
                            delegate: RowLayout {
                                id: logRow
                                required property var modelData
                                width: ListView.view.width
                                spacing: 8

                                StyledText {
                                    Layout.alignment: Qt.AlignTop
                                    Layout.topMargin: 4
                                    text: logRow.modelData.time
                                    font.pixelSize: Appearance.font.pixelSize.smaller
                                    color: Appearance.colors.colOnSurfaceVariant
                                    font.family: "monospace"
                                }

                                StyledText {
                                    Layout.fillWidth: true
                                    topPadding: 4
                                    bottomPadding: 4
                                    text: logRow.modelData.message
                                    textFormat: Text.PlainText
                                    font.pixelSize: Appearance.font.pixelSize.smaller
                                    color: logRow.modelData.type === "error" ? Appearance.colors.colError
                                         : logRow.modelData.type === "ok" ? Appearance.colors.colPrimary
                                         : logRow.modelData.type === "warn" ? Appearance.colors.colTertiary
                                         : Appearance.colors.colOnLayer0
                                    font.family: "monospace"
                                    wrapMode: Text.Wrap
                                }
                            }

                            DownloadEmptyState {
                                anchors.fill: parent
                                icon: "receipt_long"
                                title: Translation.tr("No logs yet")
                                visible: parent.count === 0
                            }
                        }
                    }
                }
            }
        }
    }

    // ─── Funciones ────────────────────────────────────────────────────────

    function loadConfig() {
        root.ipc.getConfig()
            .then((config) => {
                if (config) {
                    root.defaultPath = config.defaultDownloadPath || root.defaultPath;
                    root.maxConcurrent = config.maxConcurrentDownloads || 3;
                    root.autoThumbnail = config.autoDownloadThumbnail !== false;
                    root.autoSubtitles = config.autoDownloadSubtitles === true;
                    root.notifications = config.enableNotifications !== false;
                    root.cookiesFromBrowser = config.cookiesFromBrowser || "";
                    root.cookiesFile = config.cookiesFile || "";
                }
            })
            .catch(() => {});
    }

    // ─── Componente interno: sección de configuración ─────────────────────

    component ConfigSection: Rectangle {
        id: section
        property string title: ""
        default property alias sectionContent: sectionColumn.data

        Layout.fillWidth: true
        implicitHeight: sectionColumn.implicitHeight + 20
        radius: Appearance.rounding.normal
        color: Appearance.colors.colLayer2

        ColumnLayout {
            id: sectionColumn
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.margins: 10
            spacing: 8

            StyledText {
                Layout.fillWidth: true
                text: section.title
                font.pixelSize: Appearance.font.pixelSize.small
                font.weight: Font.Medium
                color: Appearance.colors.colOnLayer0
                opacity: 0.7
                visible: section.title.length > 0
            }
        }
    }
}
