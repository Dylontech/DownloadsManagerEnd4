pragma ComponentBehavior: Bound

// ============================================================================
// PlaylistSelector — Casillas para elegir qué elementos de una lista descargar
// ============================================================================

import qs.services
import qs.modules.common
import qs.modules.common.widgets
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

Rectangle {
    id: root

    property var entries: []
    property bool truncated: false

    // Se guardan los desmarcados: al llegar una lista nueva, todo está marcado.
    property var excluded: ({})
    onEntriesChanged: root.excluded = {}

    readonly property var selectedEntries: root.entries.filter(entry => !root.excluded[entry.index])
    readonly property int selectedCount: root.selectedEntries.length
    readonly property bool allSelected: root.selectedCount === root.entries.length

    function toggle(index) {
        root.excluded = Object.assign({}, root.excluded, { [index]: !root.excluded[index] });
    }

    function toggleAll() {
        const excluded = {};
        if (root.allSelected) {
            for (const entry of root.entries) excluded[entry.index] = true;
        }
        root.excluded = excluded;
    }

    function formatDuration(seconds) {
        if (!(seconds > 0)) return "";
        const pad = value => String(value).padStart(2, "0");
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor(seconds % 3600 / 60);
        return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}` : `${minutes}:${pad(seconds % 60)}`;
    }

    implicitHeight: content.implicitHeight + 12
    radius: Appearance.rounding.normal
    color: Appearance.colors.colLayer1

    ColumnLayout {
        id: content
        anchors.fill: parent
        anchors.margins: 6
        spacing: 4

        RippleButton {
            Layout.fillWidth: true
            implicitHeight: 30
            buttonRadius: Appearance.rounding.small
            Accessible.name: Translation.tr("Select all")
            onClicked: root.toggleAll()

            contentItem: RowLayout {
                spacing: 8

                MaterialSymbol {
                    text: root.allSelected ? "check_box"
                        : root.selectedCount > 0 ? "indeterminate_check_box" : "check_box_outline_blank"
                    iconSize: 20
                    color: root.selectedCount > 0 ? Appearance.colors.colPrimary : Appearance.colors.colOnSurfaceVariant
                }

                StyledText {
                    Layout.fillWidth: true
                    text: Translation.tr("%1 of %2 selected").arg(root.selectedCount).arg(root.entries.length)
                    font.pixelSize: Appearance.font.pixelSize.small
                    font.weight: Font.Medium
                    color: Appearance.colors.colOnLayer1
                    elide: Text.ElideRight
                }
            }
        }

        StyledText {
            Layout.fillWidth: true
            Layout.leftMargin: 6
            visible: root.truncated
            text: Translation.tr("Long list: only the first %1 are shown").arg(root.entries.length)
            font.pixelSize: Appearance.font.pixelSize.smaller
            color: Appearance.colors.colOnSurfaceVariant
            wrapMode: Text.Wrap
        }

        ListView {
            id: list
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 60
            // Altura fija por fila: la lista reserva solo lo que ocupa.
            implicitHeight: Math.min(root.entries.length * 30, 240)
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: StyledScrollBar {}

            model: root.entries
            delegate: RippleButton {
                id: row
                required property var modelData
                readonly property bool selected: !root.excluded[modelData.index]

                width: ListView.view.width
                implicitHeight: 30
                buttonRadius: Appearance.rounding.small
                Accessible.name: modelData.title
                onClicked: root.toggle(modelData.index)

                contentItem: RowLayout {
                    spacing: 8

                    MaterialSymbol {
                        text: row.selected ? "check_box" : "check_box_outline_blank"
                        iconSize: 20
                        color: row.selected ? Appearance.colors.colPrimary : Appearance.colors.colOnSurfaceVariant
                    }

                    StyledText {
                        Layout.fillWidth: true
                        text: `${row.modelData.index}. ${row.modelData.title}`
                        textFormat: Text.PlainText
                        font.pixelSize: Appearance.font.pixelSize.smaller
                        color: Appearance.colors.colOnLayer1
                        opacity: row.selected ? 1 : 0.6
                        elide: Text.ElideRight
                    }

                    StyledText {
                        Layout.rightMargin: 8
                        visible: text.length > 0
                        text: root.formatDuration(row.modelData.duration)
                        font.pixelSize: Appearance.font.pixelSize.smaller
                        color: Appearance.colors.colOnSurfaceVariant
                    }
                }
            }
        }
    }
}
