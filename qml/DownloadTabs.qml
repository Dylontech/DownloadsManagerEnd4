pragma ComponentBehavior: Bound

import qs.services
import qs.modules.common
import qs.modules.common.widgets
import QtQuick
import QtQuick.Controls.Basic as Basic
import QtQuick.Layouts

// El TabBar reparte el ancho entre todas las pestañas, sin desplazamiento.
Basic.TabBar {
    id: root

    property bool compact: false
    property int activeCount: 0
    readonly property string activeLabel: Translation.tr("Queue")
    readonly property bool stacked: !compact || width < 310

    Layout.fillWidth: true
    spacing: 4
    background: null

    Repeater {
        model: root.compact ? [
            { icon: "download", label: Translation.tr("Download") },
            { icon: "downloading", label: root.activeLabel },
            { icon: "history", label: Translation.tr("History") }
        ] : [
            { icon: "downloading", label: root.activeLabel },
            { icon: "history", label: Translation.tr("History") },
            { icon: "favorite", label: Translation.tr("Favorites") },
            { icon: "settings", label: Translation.tr("Settings") },
            { icon: "receipt_long", label: Translation.tr("Logs") }
        ]

        delegate: Basic.TabButton {
            id: tab
            required property var modelData
            required property int index
            readonly property bool hasCount: index === (root.compact ? 1 : 0) && root.activeCount > 0
            readonly property color foreground: checked ? Appearance.colors.colOnSecondaryContainer : Appearance.colors.colOnSurfaceVariant
            text: modelData.label + (hasCount ? " " + root.activeCount : "")
            padding: 4
            implicitHeight: root.stacked ? 58 : 38

            HoverHandler { cursorShape: Qt.PointingHandCursor }
            background: Rectangle {
                radius: Appearance.rounding.small
                color: tab.checked ? Appearance.colors.colSecondaryContainer
                     : tab.hovered ? Appearance.colors.colLayer1Hover : "transparent"
                border.width: tab.visualFocus ? 1 : 0
                border.color: Appearance.colors.colPrimary
                Behavior on color { ColorAnimation { duration: 140 } }
            }

            contentItem: Item {
                GridLayout {
                    anchors.centerIn: parent
                    columns: root.stacked ? 1 : 2
                    rowSpacing: 2
                    columnSpacing: 4

                    MaterialSymbol {
                        Layout.alignment: Qt.AlignCenter
                        text: tab.modelData.icon
                        iconSize: root.stacked ? 21 : 18
                        fill: tab.checked ? 1 : 0
                        color: tab.foreground
                    }

                    StyledText {
                        id: tabLabel
                        Layout.alignment: Qt.AlignCenter
                        Layout.maximumWidth: Math.max(0, tab.availableWidth - (root.stacked ? 0 : 22))
                        text: tab.text
                        elide: Text.ElideRight
                        font.pixelSize: Appearance.font.pixelSize.small - 2
                        font.weight: tab.checked ? Font.DemiBold : Font.Normal
                        color: tab.foreground
                        StyledToolTip {
                            text: tab.text
                            extraVisibleCondition: tab.hovered && tabLabel.truncated
                        }
                    }
                }
            }
        }
    }
}
