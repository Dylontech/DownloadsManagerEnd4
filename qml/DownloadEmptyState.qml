import qs.modules.common
import qs.modules.common.widgets
import QtQuick
import QtQuick.Layouts

Item {
    id: root
    required property string icon
    required property string title
    property string hint: ""

    clip: true

    ColumnLayout {
        anchors.centerIn: parent
        width: Math.max(0, Math.min(360, parent.width - 12))
        spacing: 8

        Rectangle {
            Layout.alignment: Qt.AlignHCenter
            Layout.preferredWidth: root.height >= 260 ? 76 : 56
            Layout.preferredHeight: Layout.preferredWidth
            Layout.bottomMargin: 4
            visible: root.height >= 144
            radius: height / 2
            color: Appearance.colors.colPrimaryContainer

            MaterialSymbol {
                anchors.centerIn: parent
                text: root.icon
                iconSize: parent.height * 0.52
                color: Appearance.colors.colOnPrimaryContainer
            }
        }

        StyledText {
            Layout.fillWidth: true
            horizontalAlignment: Text.AlignHCenter
            text: root.title
            font.pixelSize: Appearance.font.pixelSize.normal
            font.weight: Font.DemiBold
            color: Appearance.colors.colOnLayer0
            wrapMode: Text.WordWrap
        }

        StyledText {
            Layout.fillWidth: true
            horizontalAlignment: Text.AlignHCenter
            visible: root.hint.length > 0 && root.height >= 100
            text: root.hint
            font.pixelSize: Appearance.font.pixelSize.smaller
            color: Appearance.colors.colOnSurfaceVariant
            wrapMode: Text.WordWrap
        }
    }
}
