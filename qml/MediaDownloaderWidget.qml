// Vista compacta del grupo de widgets de la barra lateral.
import qs.services
import qs.modules.ii.mediaDownloader
import QtQuick
import QtQuick.Layouts

Item {
    id: root

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: 6
        spacing: 10

        DownloadTabs {
            id: tabs
            compact: true
            activeCount: activeList.count
        }

        DownloadForm {
            id: form
            Layout.fillWidth: true
            Layout.fillHeight: !!mediaInfo
            compact: true
            visible: tabs.currentIndex === 0
            onDownloadStarted: {
                tabs.currentIndex = 1;
                activeList.refresh();
            }
        }

        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: form.visible && !form.mediaInfo

            DownloadEmptyState {
                anchors.fill: parent
                visible: form.idle
                icon: "cloud_download"
                title: Translation.tr("Ready to download")
                hint: "YouTube · Twitch · TikTok · Instagram\nX · Vimeo · SoundCloud · Bandcamp"
            }
        }

        MediaActiveList {
            id: activeList
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: tabs.currentIndex === 1
        }

        MediaHistoryList {
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: tabs.currentIndex === 2
        }
    }
}
