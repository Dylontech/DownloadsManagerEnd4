pragma ComponentBehavior: Bound

// ============================================================================
// DownloadProgressCard — Card individual de progreso de descarga
// ============================================================================

import qs.services
import qs.modules.common
import qs.modules.common.widgets
import QtQuick
import QtQuick.Layouts

Item {
    id: root

    property var task: null
    readonly property bool hasTask: !!task
    readonly property real percent: Math.min(100, Math.max(0, task?.progress?.percent ?? 0))
    readonly property bool indeterminate: task?.status === "running" && percent === 0 && !task?.progress?.totalBytes

    signal pauseClicked(string taskId)
    signal resumeClicked(string taskId)
    signal cancelClicked(string taskId)
    signal removeClicked(string taskId)
    signal cancelPlaylistClicked(string playlistId)

    implicitHeight: hasTask ? cardRectangle.implicitHeight + 2 : 0
    visible: hasTask

    Behavior on implicitHeight {
        NumberAnimation { duration: 200; easing.type: Easing.OutCubic }
    }

    Rectangle {
        id: cardRectangle
        anchors.fill: parent
        implicitHeight: cardContent.implicitHeight + 20
        radius: Appearance.rounding.normal
        color: Appearance.colors.colLayer1
        border.width: 1
        border.color: Appearance.colors.colOutlineVariant

        ColumnLayout {
            id: cardContent
            anchors.fill: parent
            anchors.margins: 10
            spacing: 6

            // ─── Título + Estado ──────────────────────────────────────────

            RowLayout {
                Layout.fillWidth: true
                spacing: 8

                StyledText {
                    Layout.fillWidth: true
                    text: root.task?.mediaInfo?.title || root.task?.options?.url || Translation.tr("Unknown")
                    textFormat: Text.PlainText
                    font.pixelSize: Appearance.font.pixelSize.normal
                    font.weight: Font.Medium
                    color: Appearance.colors.colOnLayer0
                    elide: Text.ElideRight
                }

                StatusBadge {
                    badgeStatus: root.task?.status ?? "queued"
                }
            }

            // ─── Lista de procedencia ─────────────────────────────────────

            StyledText {
                Layout.fillWidth: true
                visible: !!root.task?.playlist
                text: visible ? `${root.task.playlist.title} · ${root.task.playlist.index}/${root.task.playlist.total}` : ""
                textFormat: Text.PlainText
                font.pixelSize: Appearance.font.pixelSize.small
                color: Appearance.colors.colPrimary
                elide: Text.ElideRight
            }

            // ─── Info de formato ──────────────────────────────────────────

            StyledText {
                text: root.formatInfo()
                font.pixelSize: Appearance.font.pixelSize.small
                color: Appearance.colors.colOnLayer0
                opacity: 0.6
                visible: text.length > 0
            }

            // ─── Barra de progreso ────────────────────────────────────────

            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                visible: root.task?.status === "running" || root.task?.status === "paused" || root.task?.status === "queued"

                Rectangle {
                    Layout.fillWidth: true
                    Layout.alignment: Qt.AlignVCenter
                    Layout.preferredHeight: 8
                    radius: 4
                    color: Appearance.colors.colLayer2

                    Rectangle {
                        property real phase: 0
                        height: parent.height
                        radius: parent.radius
                        color: root.task?.status === "paused" ? Appearance.colors.colTertiary : Appearance.colors.colPrimary
                        width: parent.width * (root.indeterminate ? 0.25 : root.percent / 100)
                        x: root.indeterminate ? phase * (parent.width - width) : 0

                        SequentialAnimation on phase {
                            running: root.indeterminate && root.visible
                            loops: Animation.Infinite
                            NumberAnimation { from: 0; to: 1; duration: 900; easing.type: Easing.InOutSine }
                            NumberAnimation { to: 0; duration: 900; easing.type: Easing.InOutSine }
                        }

                        Behavior on width {
                            NumberAnimation { duration: 120; easing.type: Easing.OutCubic }
                        }
                    }
                }

                StyledText {
                    Layout.alignment: Qt.AlignVCenter
                    text: root.indeterminate ? "…" : root.percent.toFixed(2) + "%"
                    font.pixelSize: Appearance.font.pixelSize.small
                    font.weight: Font.DemiBold
                    font.family: "monospace"
                    color: Appearance.colors.colPrimary
                }
            }

            // ─── Stats de velocidad ───────────────────────────────────────

            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                visible: root.task?.status === "running" || root.task?.status === "paused"

                StatItem {
                    statIcon: "speed"
                    label: root.task?.progress?.speedFormatted ?? ""
                }

                StatItem {
                    statIcon: "schedule"
                    label: root.task?.progress?.eta > 0 ? root.task.progress.etaFormatted : ""
                }

                StatItem {
                    statIcon: "storage"
                    Layout.fillWidth: true
                    label: root.task?.progress?.downloadedBytes ? root.task.progress.downloadedFormatted : ""
                    suffix: root.task?.progress?.totalBytes ? ` / ${root.task.progress.totalFormatted}` : ""
                }
            }

            // ─── Error ────────────────────────────────────────────────────

            StyledText {
                Layout.fillWidth: true
                text: root.task?.error ?? ""
                textFormat: Text.PlainText
                font.pixelSize: Appearance.font.pixelSize.small
                color: Appearance.colors.colError
                visible: root.task?.status === "failed" && (root.task?.error ?? "").length > 0
                wrapMode: Text.WordWrap
            }

            // ─── Botones de acción ────────────────────────────────────────

            RowLayout {
                Layout.alignment: Qt.AlignRight
                spacing: 4
                visible: root.task?.status !== "completed"

                ActionButton {
                    buttonIcon: "playlist_remove"
                    buttonIconColor: Appearance.colors.colError
                    visible: !!root.task?.playlist && root.task.status !== "failed"
                    tooltipText: Translation.tr("Cancel the whole playlist")
                    onClicked: root.cancelPlaylistClicked(root.task.playlist.id)
                }

                ActionButton {
                    buttonIcon: "play_arrow"
                    visible: root.task?.status === "paused"
                    tooltipText: Translation.tr("Resume")
                    onClicked: root.resumeClicked(root.task.id)
                }

                ActionButton {
                    buttonIcon: "pause"
                    visible: root.task?.status === "running"
                    tooltipText: Translation.tr("Pause")
                    onClicked: root.pauseClicked(root.task.id)
                }

                ActionButton {
                    buttonIcon: "close"
                    buttonIconColor: Appearance.colors.colError
                    tooltipText: root.task?.status === "running" || root.task?.status === "paused"
                        ? Translation.tr("Cancel")
                        : Translation.tr("Remove")
                    onClicked: {
                        if (root.task?.status === "running" || root.task?.status === "paused") {
                            root.cancelClicked(root.task.id);
                        } else {
                            root.removeClicked(root.task.id);
                        }
                    }
                }
            }
        }
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function formatInfo() {
        if (!root.task) return "";
        const opts = root.task.options;
        let parts = [];
        if (opts.extractAudio) parts.push("Audio");
        else parts.push("Video");
        parts.push(opts.format?.toUpperCase() ?? "");
        if (opts.quality && opts.quality !== "auto") parts.push(opts.quality);
        return parts.join(" · ");
    }

    /**
     * Etiqueta legible del estado ("Queued", "Running", ...).
     *
     * Antes el badge hacía `root.status.charAt(0)` sobre una propiedad que no
     * existía en la tarjeta: el estado nunca se pintaba y cada tarjeta dejaba
     * un `TypeError: Cannot read property 'charAt' of undefined` en el log.
     * Esto es especialmente visible con las tareas recuperadas tras un
     * reinicio, cuyo progreso aún no tiene campos formateados.
     */
    function statusLabel(value) {
        const text = String(value ?? "");
        if (text.length === 0) return "";
        return Translation.tr(text.charAt(0).toUpperCase() + text.slice(1));
    }

    // ─── Componentes internos ──────────────────────────────────────────────

    component StatusBadge: Rectangle {
        id: badge
        property string badgeStatus: "queued"
        implicitWidth: statusText.implicitWidth + 16
        implicitHeight: statusText.implicitHeight + 6
        radius: height / 2
        color: Appearance.colors.colSecondaryContainer

        StyledText {
            id: statusText
            anchors.centerIn: parent
            text: root.statusLabel(badge.badgeStatus)
            font.pixelSize: Appearance.font.pixelSize.smaller
            font.weight: Font.Medium
            color: Appearance.colors.colOnSecondaryContainer
        }
    }

    component StatItem: RowLayout {
        // Cada componente interno tiene que referenciar SUS propiedades: usar
        // `root.` apunta a la tarjeta (que no las tiene) y el texto queda vacío.
        id: statItemRoot
        property string statIcon: ""
        property string label: ""
        property string suffix: ""
        visible: label.length > 0
        spacing: 3

        MaterialSymbol {
            text: statItemRoot.statIcon
            iconSize: 12
            color: Appearance.colors.colOnLayer0
            opacity: 0.5
        }

        StyledText {
            Layout.fillWidth: true
            text: statItemRoot.label + statItemRoot.suffix
            elide: Text.ElideRight
            font.pixelSize: Appearance.font.pixelSize.smaller
            color: Appearance.colors.colOnLayer0
            opacity: 0.7
        }
    }

    component ActionButton: RippleButton {
        id: actionButtonRoot
        property string buttonIcon: ""
        property color buttonIconColor: Appearance.colors.colOnLayer0
        property string tooltipText: ""
        implicitWidth: 28
        implicitHeight: 28
        buttonRadius: height / 2
        buttonColor: "transparent"

        MaterialSymbol {
            anchors.centerIn: parent
            text: actionButtonRoot.buttonIcon
            iconSize: 18
            color: actionButtonRoot.buttonIconColor
        }

        StyledToolTip {
            text: actionButtonRoot.tooltipText
        }
    }
}
