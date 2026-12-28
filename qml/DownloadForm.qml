// Flujo de enlace, vista previa y descarga compartido por ambas ventanas.
import qs.services
import qs.modules.common
import qs.modules.common.widgets
import qs.modules.ii.mediaDownloader
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

ColumnLayout {
    id: root

    property bool compact: false
    property var mediaInfo: null
    property string lastError: ""
    property bool analyzing: false
    property bool starting: false
    property int revision: 0
    readonly property bool busy: analyzing || starting
    readonly property bool idle: !busy && !mediaInfo && !lastError
    readonly property var entries: mediaInfo?.entries ?? []
    readonly property bool choosing: entries.length > 0
    // Un vídeo abierto desde una lista: se ofrece verla entera.
    readonly property bool insideList: !!mediaInfo && !mediaInfo.isPlaylist
        && /youtu\.?be/i.test(urlInput.url) && /[?&]list=[\w-]+/.test(urlInput.url)
    readonly property bool hasInput: urlInput.url.trim().length > 0
    signal downloadStarted()

    spacing: 10

    UrlInput {
        id: urlInput
        Layout.fillWidth: true
        detecting: root.busy
        analyzed: !!root.mediaInfo
        enabled: !root.starting

        onUrlChanged: {
            // No mostrar resultados de un análisis anterior tras editar el campo.
            root.revision++;
            root.analyzing = false;
            root.lastError = "";
            root.mediaInfo = null;
        }
        onSubmit: url => root.mediaInfo ? root.startDownload() : root.analyzeUrl(url)
    }

    RowLayout {
        Layout.alignment: Qt.AlignHCenter
        spacing: 8
        visible: root.busy

        MaterialLoadingIndicator {
            implicitSize: 24
            loading: root.busy
        }
        StyledText {
            text: root.starting ? Translation.tr("Starting download...") : Translation.tr("Analyzing link...")
            color: Appearance.colors.colOnSurfaceVariant
        }
    }

    Rectangle {
        Layout.fillWidth: true
        implicitHeight: Math.max(24, Math.min(errorContent.implicitHeight, root.compact ? 84 : 120)) + 20
        radius: Appearance.rounding.small
        color: Appearance.colors.colErrorContainer
        visible: root.lastError.trim().length > 0

        RowLayout {
            anchors.fill: parent
            anchors.margins: 10
            spacing: 8

            MaterialSymbol {
                Layout.alignment: Qt.AlignTop
                text: "error"
                iconSize: 20
                color: Appearance.colors.colOnErrorContainer
            }

            Flickable {
                id: errorScroll
                Layout.fillWidth: true
                Layout.fillHeight: true
                contentHeight: errorContent.implicitHeight
                onVisibleChanged: contentY = 0
                boundsBehavior: Flickable.StopAtBounds
                clip: true
                ScrollBar.vertical: StyledScrollBar {}

                StyledText {
                    id: errorContent
                    width: Math.max(0, errorScroll.width - 8)
                    text: root.lastError + (/not a bot|cookies|sign in/i.test(root.lastError)
                        ? "\n" + Translation.tr("Open Settings in the download center to import browser cookies.") : "")
                    textFormat: Text.PlainText
                    color: Appearance.colors.colOnErrorContainer
                    font.pixelSize: Appearance.font.pixelSize.smaller
                    wrapMode: Text.Wrap
                }
            }

            RippleButton {
                Layout.alignment: Qt.AlignTop
                Layout.preferredHeight: 24
                Layout.preferredWidth: 24
                buttonRadius: 12
                Accessible.name: Translation.tr("Close")
                onClicked: root.lastError = ""
                MaterialSymbol {
                    anchors.centerIn: parent
                    text: "close"
                    iconSize: 18
                    color: Appearance.colors.colOnErrorContainer
                }
            }
        }
    }

    // Solo se desplazan los detalles: la acción principal queda al alcance.
    Flickable {
        id: mediaScroll
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.preferredHeight: mediaForm.implicitHeight
        Layout.maximumHeight: Math.min(mediaForm.implicitHeight, root.compact ? 210 : 260)
        // Al elegir de una lista, lo que se encoge es la lista.
        Layout.minimumHeight: root.choosing ? Layout.maximumHeight : 0
        visible: !!root.mediaInfo
        contentHeight: mediaForm.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        interactive: contentHeight > height
        onVisibleChanged: contentY = 0

        ScrollBar.vertical: StyledScrollBar {}

        ColumnLayout {
            id: mediaForm
            width: mediaScroll.width
            spacing: 8

            MediaPreview {
                Layout.fillWidth: true
                compact: root.compact || root.choosing
                visible: !!root.mediaInfo && !(root.compact && root.choosing)
                mediaInfo: root.mediaInfo
            }

            FormatSelector {
                id: formatSelector
                Layout.fillWidth: true
                formats: root.mediaInfo?.formats ?? []
                singleRow: root.compact && root.choosing
                enabled: !root.starting
            }
        }
    }

    PlaylistSelector {
        id: selector
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.preferredHeight: implicitHeight
        Layout.maximumHeight: implicitHeight
        visible: root.choosing
        enabled: !root.starting
        entries: root.entries
        truncated: root.mediaInfo?.entriesTruncated ?? false
    }

    RippleButton {
        Layout.fillWidth: true
        Layout.preferredHeight: 32
        buttonRadius: Appearance.rounding.normal
        visible: root.insideList
        enabled: !root.busy
        Accessible.name: Translation.tr("See the whole playlist")
        onClicked: root.analyzeUrl(urlInput.cleanUrl(urlInput.url), true)

        RowLayout {
            anchors.centerIn: parent
            spacing: 6

            MaterialSymbol {
                text: "playlist_play"
                iconSize: 19
                color: Appearance.colors.colPrimary
            }

            StyledText {
                text: Translation.tr("See the whole playlist")
                color: Appearance.colors.colPrimary
            }
        }
    }

    RippleButton {
        Layout.fillWidth: true
        Layout.preferredHeight: 40
        buttonRadius: Appearance.rounding.normal
        buttonColor: hovered ? Appearance.colors.colPrimaryHover : Appearance.colors.colPrimary
        enabled: !root.busy && (!root.choosing || selector.selectedCount > 0)
        visible: !!root.mediaInfo
        Accessible.name: Translation.tr("Download")
        onClicked: root.startDownload()

        RowLayout {
            anchors.centerIn: parent
            spacing: 6

            MaterialSymbol {
                text: "download"
                iconSize: 19
                color: Appearance.colors.colOnPrimary
            }

            StyledText {
                text: root.choosing ? Translation.tr("Download selected (%1)").arg(selector.selectedCount)
                    : Translation.tr("Download")
                font.weight: Font.DemiBold
                color: Appearance.colors.colOnPrimary
            }
        }
    }

    function analyzeUrl(url, playlist = false) {
        if (!MediaDownloaderIPC.backendReady) {
            root.lastError = Translation.tr("Backend not ready. Please wait...");
            return;
        }

        root.lastError = "";
        root.analyzing = true;
        const revision = root.revision;
        MediaDownloaderIPC.getMediaInfo(url, playlist)
            .then(info => {
                if (revision !== root.revision) return;
                root.analyzing = false;
                if (info) root.mediaInfo = info;
                else root.lastError = Translation.tr("The link returned no information");
            })
            .catch(err => {
                if (revision !== root.revision) return;
                root.analyzing = false;
                root.lastError = err.message?.trim() || Translation.tr("Failed to analyze URL");
            });
    }

    function startDownload() {
        if (!root.mediaInfo || root.busy || (root.choosing && selector.selectedCount === 0)) return;

        const params = {
            url: urlInput.cleanUrl(urlInput.url),
            format: formatSelector.selectedFormat,
            quality: formatSelector.selectedQuality,
            extractAudio: formatSelector.extractAudio,
            embedThumbnail: true,
            embedMetadata: true,
        };
        if (!params.extractAudio && params.quality === "custom" && formatSelector.customFormat.length > 0) {
            params.customFormat = formatSelector.customFormat;
        }

        root.lastError = "";
        root.starting = true;
        const request = root.choosing
            ? MediaDownloaderIPC.startPlaylist(Object.assign(params, {
                title: root.mediaInfo.title,
                total: root.mediaInfo.playlistCount ?? root.entries.length,
                items: selector.selectedEntries,
            }))
            : MediaDownloaderIPC.startDownload(params);
        request
            .then(() => {
                root.starting = false;
                urlInput.clear();
                root.downloadStarted();
            })
            .catch(err => {
                root.starting = false;
                root.lastError = err.message?.trim() || Translation.tr("Failed to start download");
            });
    }
}
