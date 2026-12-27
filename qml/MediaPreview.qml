pragma ComponentBehavior: Bound

// ============================================================================
// MediaPreview — Vista previa del media detectado
// ============================================================================

import qs.services
import qs.modules.common
import qs.modules.common.widgets
import QtQuick
import QtQuick.Layouts

Item {
    id: root

    property var mediaInfo: null
    property bool compact: false
    property bool loading: false
    property bool hasInfo: mediaInfo !== null

    implicitHeight: visible ? previewColumn.implicitHeight + (root.compact ? 8 : 24) : 0
    visible: mediaInfo !== null || loading

    Behavior on implicitHeight {
        NumberAnimation { duration: 250; easing.type: Easing.OutCubic }
    }

    Rectangle {
        anchors.fill: parent
        radius: Appearance.rounding.normal
        color: Appearance.colors.colLayer1

        ColumnLayout {
            id: previewColumn
            anchors.fill: parent
            anchors.margins: root.compact ? 4 : 12
            spacing: root.compact ? 4 : 10

            // Thumbnail + Info row
            RowLayout {
                Layout.fillWidth: true
                spacing: 12

                // Thumbnail
                Rectangle {
                    id: thumbnailContainer
                    Layout.preferredWidth: root.compact || root.width < 360 ? 88 : 120
                    Layout.preferredHeight: Math.round(Layout.preferredWidth * 9 / 16)
                    radius: Appearance.rounding.small
                    color: Appearance.colors.colLayer2
                    clip: true

                    StyledImage {
                        id: thumbnail
                        anchors.fill: parent
                        source: root.mediaInfo?.thumbnail ?? ""
                        fillMode: Image.PreserveAspectCrop
                        visible: status === Image.Ready

                        asynchronous: true
                        cache: true
                    }

                    // Placeholder mientras carga
                    MaterialSymbol {
                        anchors.centerIn: parent
                        text: "image"
                        iconSize: 28
                        color: Appearance.colors.colOnLayer0
                        opacity: thumbnail.visible ? 0 : 0.4

                        Behavior on opacity { NumberAnimation { duration: 200 } }
                    }

                    // Duración badge
                    Rectangle {
                        anchors.right: parent.right
                        anchors.bottom: parent.bottom
                        anchors.margins: 4
                        radius: 4
                        color: Qt.rgba(0, 0, 0, 0.7)
                        width: durationText.implicitWidth + 10
                        height: durationText.implicitHeight + 4
                        visible: (root.mediaInfo?.duration ?? 0) > 0

                        StyledText {
                            id: durationText
                            anchors.centerIn: parent
                            anchors.margins: 4
                            text: root.formatDuration(root.mediaInfo?.duration ?? 0)
                            font.pixelSize: 11
                            color: "#FFF"
                        }
                    }
                }

                // Title + Author
                ColumnLayout {
                    Layout.fillWidth: true
                    Layout.alignment: Qt.AlignVCenter
                    spacing: 4

                    StyledText {
                        Layout.fillWidth: true
                        text: root.mediaInfo?.title ?? Translation.tr("Loading...")
                        textFormat: Text.PlainText
                        font.pixelSize: root.compact ? Appearance.font.pixelSize.small : Appearance.font.pixelSize.normal
                        font.weight: Font.Medium
                        color: Appearance.colors.colOnLayer0
                        elide: Text.ElideRight
                        maximumLineCount: root.compact ? 1 : 2
                        wrapMode: Text.WrapAtWordBoundaryOrAnywhere
                    }

                    StyledText {
                        Layout.fillWidth: true
                        text: root.mediaInfo?.author ?? ""
                        textFormat: Text.PlainText
                        font.pixelSize: root.compact ? Appearance.font.pixelSize.smaller : Appearance.font.pixelSize.small
                        color: Appearance.colors.colOnLayer0
                        opacity: 0.7
                        elide: Text.ElideRight
                        visible: text.length > 0
                    }
                }
            }

            // Provider + Quality tags row
            Flow {
                Layout.fillWidth: true
                spacing: 6
                visible: root.hasInfo

                Repeater {
                    readonly property int formatCount: root.mediaInfo?.formats?.length ?? 0
                    model: [
                        { label: root.mediaInfo?.provider ?? "", icon: root.getProviderIcon() },
                        { label: formatCount === 1 ? Translation.tr("1 format")
                            : formatCount ? Translation.tr("%1 formats").arg(formatCount) : "" },
                        { label: root.bestResolution() },
                        { label: !root.mediaInfo?.isPlaylist ? ""
                            : root.mediaInfo.playlistCount ? Translation.tr("Playlist: %1 items").arg(root.mediaInfo.playlistCount)
                            : Translation.tr("Playlist") }
                    ]

                    delegate: Rectangle {
                        id: tag
                        required property var modelData
                        readonly property string icon: modelData.icon ?? ""
                        visible: modelData.label.length > 0
                        implicitWidth: tagRow.implicitWidth + 16
                        implicitHeight: tagRow.implicitHeight + 6
                        radius: height / 2
                        color: icon ? Appearance.colors.colSecondaryContainer : Appearance.colors.colLayer2

                        Row {
                            id: tagRow
                            anchors.centerIn: parent
                            spacing: 4
                            MaterialSymbol {
                                anchors.verticalCenter: parent.verticalCenter
                                visible: !!tag.icon
                                text: tag.icon
                                iconSize: 15
                                color: Appearance.colors.colOnSecondaryContainer
                            }
                            StyledText {
                                anchors.verticalCenter: parent.verticalCenter
                                text: tag.modelData.label
                                font.pixelSize: Appearance.font.pixelSize.smaller
                                color: tag.icon ? Appearance.colors.colOnSecondaryContainer : Appearance.colors.colOnSurfaceVariant
                            }
                        }
                    }
                }
            }
        }
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function formatDuration(seconds) {
        if (!seconds || seconds <= 0) return "";
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        const s = Math.floor(seconds % 60);
        if (h > 0) return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
        return `${m}:${s.toString().padStart(2, "0")}`;
    }

    function bestResolution() {
        if (!root.mediaInfo?.formats) return "";
        let best = 0;
        for (const f of root.mediaInfo.formats) {
            if (f.height && f.height > best) best = f.height;
        }
        return best > 0 ? `${best}p` : "";
    }

    function getProviderIcon() {
        const icons = {
            "youtube": "play_circle",
            "twitch": "live_tv",
            "tiktok": "music_video",
            "instagram": "camera_alt",
            "twitter": "alternate_email",
            "vimeo": "videocam",
            "soundcloud": "audiotrack",
            "bandcamp": "music_note",
        };
        return icons[root.mediaInfo?.provider?.toLowerCase() ?? ""] ?? "link";
    }
}
