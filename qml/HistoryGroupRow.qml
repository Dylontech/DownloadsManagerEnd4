// ============================================================================
// HistoryGroupRow — Cabecera plegable de una lista dentro del historial
// ============================================================================

import qs.services
import qs.modules.common
import qs.modules.common.widgets
import QtQuick
import QtQuick.Layouts

Rectangle {
    id: root

    /** { title, folder, count, missing } */
    property var group: null
    property bool expanded: false
    /** Hay varios gestores de archivos entre los que elegir. */
    property bool canChooseApp: false
    // Sin archivos, la carpeta puede no existir ya.
    readonly property bool hasFolder: (root.group?.missing ?? 0) < (root.group?.count ?? 0)

    signal toggled()
    signal openFolder()
    signal openFolderWith()

    implicitHeight: 50
    radius: Appearance.rounding.small
    color: toggleArea.containsMouse ? Appearance.colors.colLayer2Hover : Appearance.colors.colLayer2

    // Declarada antes que la fila para que el botón quede por encima.
    MouseArea {
        id: toggleArea
        anchors.fill: parent
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor
        onClicked: root.toggled()
    }

    RowLayout {
        anchors.fill: parent
        anchors.margins: 8
        spacing: 8

        MaterialSymbol {
            Layout.preferredWidth: 36
            horizontalAlignment: Text.AlignHCenter
            text: "playlist_play"
            iconSize: 24
            color: Appearance.colors.colPrimary
        }

        ColumnLayout {
            Layout.fillWidth: true
            spacing: 2

            StyledText {
                Layout.fillWidth: true
                text: root.group?.title ?? ""
                textFormat: Text.PlainText
                font.pixelSize: Appearance.font.pixelSize.small
                font.weight: Font.Medium
                color: Appearance.colors.colOnLayer0
                elide: Text.ElideRight
            }

            StyledText {
                Layout.fillWidth: true
                text: Translation.tr("Playlist: %1 items").arg(root.group?.count ?? 0)
                    + (root.group?.missing > 0 ? " · " + Translation.tr("%1 no longer on disk").arg(root.group.missing) : "")
                font.pixelSize: 10
                color: root.group?.missing > 0 ? Appearance.colors.colError : Appearance.colors.colOnLayer0
                opacity: root.group?.missing > 0 ? 1 : 0.5
                elide: Text.ElideRight
            }
        }

        RippleButton {
            visible: root.hasFolder
            Layout.preferredWidth: 28
            Layout.preferredHeight: 28
            buttonRadius: height / 2
            buttonColor: "transparent"
            onClicked: root.openFolder()

            MaterialSymbol {
                anchors.centerIn: parent
                text: "folder_open"
                iconSize: 16
                color: Appearance.colors.colOnLayer0
                opacity: 0.6
            }

            StyledToolTip {
                text: Translation.tr("Open folder")
            }
        }

        RippleButton {
            visible: root.hasFolder && root.canChooseApp
            Layout.preferredWidth: 28
            Layout.preferredHeight: 28
            buttonRadius: height / 2
            buttonColor: "transparent"
            onClicked: root.openFolderWith()

            MaterialSymbol {
                anchors.centerIn: parent
                text: "open_in_new"
                iconSize: 16
                color: Appearance.colors.colOnLayer0
                opacity: 0.6
            }

            StyledToolTip {
                text: Translation.tr("Open with")
            }
        }

        MaterialSymbol {
            text: root.expanded ? "expand_less" : "expand_more"
            iconSize: 20
            color: Appearance.colors.colOnLayer0
        }
    }
}
