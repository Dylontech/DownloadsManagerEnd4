// ============================================================================
// UrlInput — Campo de entrada de URL con detección automática de provider
// ============================================================================

import qs.services
import qs.modules.common
import qs.modules.common.widgets
import QtQuick
import QtQuick.Controls.Basic as Basic
import QtQuick.Layouts

Rectangle {
    id: root

    property alias url: urlField.text
    property bool detecting: false
    property bool analyzed: false
    property string detectedProvider: ""
    property string detectedProviderIcon: "link"

    signal submit(string url)
    signal providerDetected(string provider)

    implicitHeight: 50
    radius: Appearance.rounding.normal
    color: Appearance.colors.colLayer2
    border.width: urlField.activeFocus ? 2 : 1
    border.color: urlField.activeFocus ? Appearance.colors.colPrimary : Appearance.colors.colOutlineVariant

    function clear() {
        urlField.clear();
    }

    function pasteFromClipboard() {
        urlField.forceActiveFocus();
        urlField.selectAll();
        urlField.paste();
        urlField.text = root.cleanUrl(urlField.text);
    }

    function cleanUrl(raw) {
        return String(raw ?? "").replace(/\s+/g, "");
    }

    function submitCurrent() {
        const link = root.cleanUrl(urlField.text);
        if (!root.detecting && link.length > 0) root.submit(link);
    }

    RowLayout {
        anchors.fill: parent
        anchors.leftMargin: 14
        anchors.rightMargin: 7
        spacing: 6

        MaterialSymbol {
            text: root.detectedProviderIcon
            iconSize: 21
            color: root.detectedProvider ? Appearance.colors.colPrimary : Appearance.colors.colOnSurfaceVariant
            Accessible.name: root.detectedProvider
        }

        Basic.TextField {
            id: urlField
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.fillHeight: true
            background: null
            padding: 2
            clip: true
            font.family: Appearance.font.family.main
            font.pixelSize: Appearance.font.pixelSize.small
            color: Appearance.colors.colOnLayer0
            selectionColor: Appearance.colors.colSecondaryContainer
            selectedTextColor: Appearance.colors.colOnSecondaryContainer
            placeholderText: Translation.tr("Paste a link")
            placeholderTextColor: Appearance.colors.colOnSurfaceVariant
            Accessible.name: placeholderText
            onTextChanged: root.detectProviderFromUrl(text)
            onAccepted: root.submitCurrent()
            Keys.onReturnPressed: event => { if (!event.isAutoRepeat) root.submitCurrent(); }
            Keys.onEnterPressed: event => { if (!event.isAutoRepeat) root.submitCurrent(); }
            Keys.onEscapePressed: root.clear()
        }

        RippleButton {
            Layout.preferredWidth: 34
            Layout.preferredHeight: 34
            buttonRadius: height / 2
            Accessible.name: Translation.tr("Paste from clipboard")
            onClicked: root.pasteFromClipboard()

            MaterialSymbol {
                anchors.centerIn: parent
                text: "content_paste"
                iconSize: 19
                color: Appearance.colors.colOnSurfaceVariant
            }
            StyledToolTip { text: parent.Accessible.name }
        }

        RippleButton {
            id: submitButton
            Layout.preferredWidth: 36
            Layout.preferredHeight: 36
            buttonRadius: height / 2
            enabled: !root.detecting && urlField.text.trim().length > 0
            buttonColor: enabled ? (hovered ? Appearance.colors.colPrimaryHover : Appearance.colors.colPrimary)
                                 : Appearance.colors.colLayer1Active
            opacity: 1
            Accessible.name: root.analyzed ? Translation.tr("Download") : Translation.tr("Analyze link")
            onClicked: root.submitCurrent()

            MaterialSymbol {
                anchors.centerIn: parent
                text: root.analyzed ? "download" : "arrow_forward"
                iconSize: 21
                color: submitButton.enabled ? Appearance.colors.colOnPrimary : Appearance.colors.colOnSurfaceVariant
            }
            StyledToolTip { text: parent.Accessible.name }
        }
    }

    function detectProviderFromUrl(url) {
        // Solo cuenta el dominio: un parámetro o "netflix.com" no son X.
        const host = root.cleanUrl(url).replace(/^https?:\/\//i, "").split(/[\/:?#]/, 1)[0];
        const providers = [
            { pattern: /(^|\.)(youtube\.com|youtu\.be)$/i, name: "YouTube", icon: "play_circle" },
            { pattern: /(^|\.)(twitch\.tv)$/i, name: "Twitch", icon: "live_tv" },
            { pattern: /(^|\.)(tiktok\.com)$/i, name: "TikTok", icon: "music_video" },
            { pattern: /(^|\.)(instagram\.com)$/i, name: "Instagram", icon: "camera_alt" },
            { pattern: /(^|\.)(twitter\.com|x\.com)$/i, name: "Twitter / X", icon: "alternate_email" },
            { pattern: /(^|\.)(vimeo\.com)$/i, name: "Vimeo", icon: "videocam" },
            { pattern: /(^|\.)(soundcloud\.com)$/i, name: "SoundCloud", icon: "audiotrack" },
            { pattern: /(^|\.)(bandcamp\.com)$/i, name: "Bandcamp", icon: "music_note" },
        ];

        for (const p of providers) {
            if (p.pattern.test(host)) {
                root.detectedProvider = p.name;
                root.detectedProviderIcon = p.icon;
                root.providerDetected(p.name);
                return;
            }
        }

        root.detectedProvider = "";
        root.detectedProviderIcon = "link";
    }
}
