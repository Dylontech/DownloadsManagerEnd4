pragma ComponentBehavior: Bound

// ============================================================================
// MediaActiveList — Manejador de descargas activas (compartido)
// ============================================================================
// Lo usan la pestaña "Descargas" del sidebar y el panel flotante, así que ambos
// muestran SIEMPRE la misma cola (hay un solo demonio detrás).
//
// Es autónomo a propósito: pide la lista al demonio y se mantiene al día con
// las notificaciones `download.progress` / `download.status`. Como el demonio
// sobrevive a la UI, al montarse o al reconectarse basta con volver a pedir el
// estado: no hay nada que conservar en QML.
// ============================================================================

import qs.services
import QtQuick

import qs.modules.ii.mediaDownloader

Item {
    id: root

    property var activeTasks: ({})
    property var activeTaskIds: []
    // Las fallidas se muestran con su motivo, pero no cuentan como activas.
    readonly property int count: root.activeTaskIds.filter(id => root.activeTasks[id]?.status !== "failed").length
    property bool loaded: false

    property string emptyHint: ""

    Component.onCompleted: root.refresh()

    /** Vuelve a pedir la lista de descargas al demonio. */
    function refresh() {
        if (!MediaDownloaderIPC.backendReady) return;

        MediaDownloaderIPC.listDownloads()
            .then((tasks) => {
                const map = {};
                for (const t of tasks) {
                    // Lo completado va al historial. Lo fallido se queda aquí
                    // hasta que el usuario lo quite: si no, no vería el motivo.
                    if (["running", "paused", "queued", "failed"].includes(t.status)) {
                        map[t.id] = t;
                    }
                }
                root.activeTasks = map;
                root.activeTaskIds = Object.keys(map);
                root.loaded = true;
            })
            .catch(() => {});
    }

    function updateTask(taskId, changes) {
        const task = root.activeTasks[taskId];
        if (!task) return;
        // La tarjeta está enlazada a la tarea, no al mapa. Si recibe el mismo
        // objeto, Qt no vuelve a evaluar el porcentaje, la velocidad o el estado.
        const map = Object.assign({}, root.activeTasks);
        map[taskId] = Object.assign({}, task, changes);
        root.activeTasks = map;
    }

    function dropTask(taskId) {
        const map = Object.assign({}, root.activeTasks);
        delete map[taskId];
        root.activeTasks = map;
        root.activeTaskIds = Object.keys(map);
    }

    function updateStatus(taskId, status) {
        const task = root.activeTasks[taskId];

        if (status === "completed" || status === "cancelled") {
            // Se deja pasar el ciclo actual para que la tarjeta pueda pintar su
            // estado final antes de desaparecer.
            Qt.callLater(() => root.dropTask(taskId));
            return;
        }

        if (task) {
            root.updateTask(taskId, { status });
        } else {
            // La otra ventana pudo iniciar esta descarga.
            if (!refreshTimer.running) refreshTimer.start();
        }
    }

    // Una lista encola muchas descargas de golpe: basta con pedir la cola una vez.
    Timer {
        id: refreshTimer
        interval: 100
        onTriggered: root.refresh()
    }

    Connections {
        target: MediaDownloaderIPC

        function onBackendReadyChanged() {
            // Se cumple también en cada reconexión, que es justo cuando hay que
            // reponer la vista.
            if (MediaDownloaderIPC.backendReady) root.refresh();
        }

        function onDownloadProgress(taskId, progress) {
            root.updateTask(taskId, { progress });
        }

        function onDownloadFailed(taskId, error) {
            root.updateTask(taskId, { error });
        }

        function onDownloadStatus(taskId, status) {
            root.updateStatus(taskId, status);
        }

        function onDownloadRemoved(taskId) {
            // Pudo quitarse desde la otra ventana.
            root.dropTask(taskId);
        }

        function onQueueDrained() {
            root.refresh();
        }
    }

    ListView {
        anchors.fill: parent
        spacing: 6
        clip: true

        model: root.activeTaskIds
        delegate: DownloadProgressCard {
            required property string modelData
            width: ListView.view.width
            task: root.activeTasks[modelData]

            onCancelClicked: (taskId) => { MediaDownloaderIPC.cancelDownload(taskId); }
            onCancelPlaylistClicked: (playlistId) => { MediaDownloaderIPC.cancelPlaylist(playlistId); }
            onPauseClicked: (taskId) => { MediaDownloaderIPC.pauseDownload(taskId); }
            onResumeClicked: (taskId) => { MediaDownloaderIPC.resumeDownload(taskId); }
            onRemoveClicked: taskId => MediaDownloaderIPC.removeDownload(taskId).then(() => root.refresh())
        }
    }

    DownloadEmptyState {
        anchors.fill: parent
        visible: root.activeTaskIds.length === 0
        icon: "downloading"
        title: Translation.tr("No active downloads")
        hint: root.emptyHint
    }
}
