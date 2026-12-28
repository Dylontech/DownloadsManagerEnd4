pragma ComponentBehavior: Bound

// ============================================================================
// MediaHistoryList — Historial y favoritos (compartido)
// ============================================================================
// `mode` decide qué se muestra:
//
//   "history"   → todas las descargas completadas, con buscador
//   "favorites" → solo las marcadas como favoritas
//
// Es autónomo: consulta al demonio y se refresca tras cada operación. El
// histórico vive en SQLite, así que no se pierde al cerrar la barra lateral, al
// recargar QuickShell ni al reiniciar la sesión.
//
// Pulsar una fila abre el archivo con la aplicación preferida (o la del
// sistema); "Abrir con" permite elegir otra. Se lanza desde aquí y no desde el
// demonio: systemd cerraría el reproductor al reiniciar el servicio.
// ============================================================================

import qs.services
import qs.modules.common
import qs.modules.common.widgets
import QtQuick
import QtQuick.Layouts
import Quickshell
import Quickshell.Io
import Quickshell.Widgets

import qs.modules.ii.mediaDownloader

Item {
    id: root

    property string mode: "history"
    property var entries: []
    property string searchText: ""

    readonly property bool isFavorites: root.mode === "favorites"
    readonly property int count: root.entries.length

    /** Listas desplegadas, por carpeta. */
    property var expanded: ({})

    /**
     * Filas a pintar: entradas sueltas y una cabecera por lista, con sus
     * elementos detrás si está desplegada. Al buscar o en favoritos interesa el
     * archivo concreto, así que no se agrupa.
     */
    readonly property var rows: {
        if (root.isFavorites || root.query) return root.entries.map(entry => ({ entry }));

        const folderOf = entry => entry.filePath.slice(0, entry.filePath.lastIndexOf("/"));
        const groups = {};
        const rows = [];
        for (const entry of root.entries) {
            if (!entry.playlistTitle) {
                rows.push({ entry });
                continue;
            }
            const folder = folderOf(entry);
            if (!groups[folder]) {
                groups[folder] = { title: entry.playlistTitle, folder, items: [] };
                rows.push({ group: groups[folder] });
            }
            groups[folder].items.push(entry);
        }

        // El motor de QML no tiene flatMap.
        const visibleRows = [];
        for (const row of rows) {
            if (!row.group) {
                visibleRows.push(row);
                continue;
            }
            const { title, folder, items } = row.group;
            const missing = items.filter(entry => entry.fileExists === false).length;
            visibleRows.push({ group: { title, folder, count: items.length, missing } });
            if (!root.expanded[folder]) continue;
            // Los archivos van numerados: por ruta quedan en el orden de la lista.
            items.sort((a, b) => a.filePath < b.filePath ? -1 : 1);
            for (const entry of items) visibleRows.push({ entry, nested: true });
        }
        return visibleRows;
    }

    /** Umbral por debajo del cual se lista todo en lugar de buscar. */
    readonly property int minSearchLength: 3
    readonly property string query: root.searchText.trim().length >= root.minSearchLength ? root.searchText.trim() : ""
    onQueryChanged: {
        root.limit = root.pageSize;
        historyView.positionViewAtBeginning();
        root.refresh();
    }

    /** Entradas que se piden; «Mostrar más» lo amplía. */
    readonly property int pageSize: 500
    property int limit: root.pageSize
    readonly property bool hasMore: root.entries.length >= root.limit

    function showMore() {
        root.limit += root.pageSize;
        root.refresh();
    }

    Component.onCompleted: root.refresh()

    /** Vuelve a pedir los datos al demonio. */
    function refresh() {
        if (!MediaDownloaderIPC.backendReady) return;

        if (root.isFavorites) {
            MediaDownloaderIPC.listFavorites(root.limit)
                .then((entries) => root.setEntries(entries))
                .catch(() => {});
            return;
        }

        const requestedQuery = root.query;
        const request = requestedQuery
            ? MediaDownloaderIPC.searchHistory(requestedQuery, root.limit)
            : MediaDownloaderIPC.listHistory(root.limit);

        request
            .then((entries) => {
                if (requestedQuery === root.query) root.setEntries(entries);
            })
            .catch(() => {});
    }

    /** Cambiar el modelo devuelve la lista al principio. */
    function keepPosition(change) {
        const position = historyView.contentY;
        change();
        historyView.forceLayout();
        historyView.contentY = Math.min(position, Math.max(0, historyView.contentHeight - historyView.height));
    }

    /** Reasignar un modelo idéntico haría perder la posición de la lista. */
    function setEntries(entries) {
        if (JSON.stringify(entries) === JSON.stringify(root.entries)) return;
        root.keepPosition(() => { root.entries = entries; });
    }

    // ─── Apertura de archivos ─────────────────────────────────────────────

    /**
     * Gestores de archivos instalados. No se usa la aplicación del sistema: si
     * no hay ninguna configurada, `gio open` puede abrir la carpeta en una
     * terminal (kitty se registra para ello).
     */
    readonly property var fileManagers: DesktopEntries.applications.values
        .filter((app) => app.categories.includes("FileManager"))

    /** Una carpeta se abre y se elige como una entrada más del historial. */
    function folderEntry(group) {
        return { title: group.title, filePath: group.folder, isFolder: true };
    }

    /** Abre con el gestor recordado; sin él, pregunta si hay varios. */
    function openFolder(group) {
        const entry = root.folderEntry(group);
        const open = (appId) => {
            if (appId && DesktopEntries.byId(appId)) root.launch(entry, appId);
            else if (root.fileManagers.length > 1) appPicker.show(entry);
            else root.launch(entry, root.fileManagers[0]?.id ?? "");
        };
        MediaDownloaderIPC.getConfig("file_manager")
            .then((config) => open(config?.file_manager ?? ""))
            .catch(() => open(""));
    }

    /** Clave de configuración con la aplicación preferida (vídeo, audio y carpetas van aparte). */
    function playerKey(entry) {
        if (entry.isFolder) return "file_manager";
        const isAudio = ["mp3", "flac", "aac", "opus", "ogg", "wav"].includes(entry.format);
        return isAudio ? "audio_player" : "video_player";
    }

    /** `appId` vacío o ya desinstalado → aplicación predeterminada del sistema. */
    function launch(entry, appId) {
        const command = appId && DesktopEntries.byId(appId) ? ["gtk-launch", appId] : ["gio", "open"];
        Quickshell.execDetached([...command, entry.filePath]);
    }

    function openEntry(entry) {
        const key = root.playerKey(entry);
        MediaDownloaderIPC.getConfig(key)
            .then((config) => root.launch(entry, config?.[key] ?? ""))
            .catch(() => root.launch(entry, ""));
    }

    // Los archivos se borran por fuera de la app: mientras la lista esté a la
    // vista se vuelve a comprobar qué sigue en el disco.
    Timer {
        interval: 5000
        repeat: true
        triggeredOnStart: true
        running: root.visible && MediaDownloaderIPC.backendReady
        onTriggered: root.refresh()
    }

    function toggleGroup(folder) {
        root.keepPosition(() => {
            root.expanded = Object.assign({}, root.expanded, { [folder]: !root.expanded[folder] });
        });
    }

    function redownload(entryId) {
        MediaDownloaderIPC.redownload(entryId)
            .then(() => root.refresh())
            .catch(err => MediaDownloaderIPC.addLog(err.message, "error"));
    }

    function deleteEntry(entryId) {
        MediaDownloaderIPC.deleteHistory(entryId)
            .then(() => root.refresh())
            .catch(() => {});
    }

    function toggleFavorite(entryId) {
        // En favoritos, desmarcar saca la fila de la lista: refrescar es
        // suficiente para ambos modos.
        MediaDownloaderIPC.toggleFavorite(entryId)
            .then(() => root.refresh())
            .catch(() => {});
    }

    Connections {
        target: MediaDownloaderIPC

        function onBackendReadyChanged() {
            if (MediaDownloaderIPC.backendReady) root.refresh();
        }

        function onDownloadCompleted() {
            // Una descarga recién terminada debe aparecer sin cambiar de vista.
            root.refresh();
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 6
        visible: !appPicker.visible

        MaterialTextField {
            Layout.fillWidth: true
            visible: !root.isFavorites
            placeholderText: Translation.tr("Search history...")
            onTextChanged: root.searchText = text
        }

        ListView {
            id: historyView
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 4
            clip: true

            model: root.rows
            delegate: Loader {
                id: rowLoader
                required property var modelData
                width: ListView.view.width
                height: 50
                sourceComponent: modelData.group ? groupComponent : entryComponent

                Component {
                    id: groupComponent
                    HistoryGroupRow {
                        group: rowLoader.modelData.group
                        expanded: root.expanded[group.folder] === true
                        onToggled: root.toggleGroup(group.folder)
                        canChooseApp: root.fileManagers.length > 1
                        onOpenFolder: root.openFolder(group)
                        onOpenFolderWith: appPicker.show(root.folderEntry(group))
                    }
                }

                Component {
                    id: entryComponent
                    Item {
                        HistoryItem {
                            anchors.fill: parent
                            anchors.leftMargin: rowLoader.modelData.nested ? 16 : 0
                            entry: rowLoader.modelData.entry
                            handleDelete: function(entryId) { root.deleteEntry(entryId); }
                            handleFavorite: function(entryId) { root.toggleFavorite(entryId); }
                            handleOpen: function(entry) { root.openEntry(entry); }
                            handleOpenWith: function(entry) { appPicker.show(entry); }
                            handleRedownload: function(entryId) { root.redownload(entryId); }
                        }
                    }
                }
            }

            DownloadEmptyState {
                anchors.fill: parent
                icon: root.isFavorites ? "favorite" : root.query ? "search_off" : "history"
                title: root.isFavorites
                    ? Translation.tr("No favorites yet")
                    : root.query ? Translation.tr("No results") : Translation.tr("No history yet")
                hint: root.isFavorites ? Translation.tr("Star a download in History to see it here.") : ""
                visible: parent.count === 0
            }
        }

        RippleButton {
            Layout.fillWidth: true
            Layout.preferredHeight: 32
            buttonRadius: Appearance.rounding.small
            visible: root.hasMore
            Accessible.name: Translation.tr("Show more")
            onClicked: root.showMore()

            StyledText {
                anchors.centerIn: parent
                text: Translation.tr("Show more")
                color: Appearance.colors.colPrimary
            }
        }
    }

    // ─── Selector de aplicación («Abrir con») ─────────────────────────────

    ColumnLayout {
        id: appPicker
        anchors.fill: parent
        spacing: 6
        visible: entry !== null

        property var entry: null
        readonly property bool isFolder: appPicker.entry?.isFolder === true
        property var appIds: []
        // Depende de `applications` para recalcularse cuando QuickShell termina
        // de cargar las entradas .desktop: hasta entonces byId() da null.
        readonly property var apps: DesktopEntries.applications.values.length === 0 ? []
            : (appPicker.isFolder ? root.fileManagers.map((app) => app.id) : appPicker.appIds)
            .map((id) => ({ id, app: DesktopEntries.byId(id) }))
            .filter(({ app }) => app)
            .map(({ id, app }) => ({ id, name: app.name, icon: app.icon }))
        property string preferredApp: ""

        function show(entry) {
            appPicker.appIds = [];
            appPicker.preferredApp = "";
            rememberSwitch.checked = false;
            appPicker.entry = entry;

            appsProcess.running = false;
            if (!entry.isFolder) {
                appsProcess.command = ["sh", "-c",
                    'gio mime "$(gio info -a standard::content-type "$1" | sed -n "s/.*content-type: //p")"',
                    "sh", entry.filePath];
                appsProcess.running = true;
            }

            const key = root.playerKey(entry);
            MediaDownloaderIPC.getConfig(key)
                .then((config) => { appPicker.preferredApp = config?.[key] ?? ""; })
                .catch(() => {});
        }

        function choose(appId) {
            if (rememberSwitch.checked) {
                MediaDownloaderIPC.setConfig(root.playerKey(appPicker.entry), appId).catch(() => {});
            }
            root.launch(appPicker.entry, appId);
            appPicker.entry = null;
        }

        Process {
            id: appsProcess
            stdout: StdioCollector {
                onStreamFinished: {
                    // `gio mime` lista las aplicaciones con tabulador, repetidas
                    // entre "registradas" y "recomendadas".
                    const ids = text.split("\n")
                        .filter((line) => line.startsWith("\t") && line.endsWith(".desktop"))
                        .map((line) => line.trim().slice(0, -".desktop".length));
                    appPicker.appIds = [...new Set(ids)];
                }
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: 8

            StyledText {
                Layout.fillWidth: true
                text: Translation.tr("Open with")
                font.pixelSize: Appearance.font.pixelSize.normal
                font.weight: Font.Medium
                color: Appearance.colors.colOnLayer0
            }

            RippleButton {
                Layout.preferredWidth: 28
                Layout.preferredHeight: 28
                buttonRadius: height / 2
                buttonColor: "transparent"

                MaterialSymbol {
                    anchors.centerIn: parent
                    text: "close"
                    iconSize: 16
                    color: Appearance.colors.colOnLayer0
                    opacity: 0.6
                }

                onClicked: appPicker.entry = null
            }
        }

        StyledText {
            Layout.fillWidth: true
            text: appPicker.entry?.title ?? ""
            textFormat: Text.PlainText
            font.pixelSize: Appearance.font.pixelSize.smaller
            color: Appearance.colors.colOnLayer0
            opacity: 0.6
            elide: Text.ElideRight
        }

        ListView {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 4
            clip: true

            model: appPicker.isFolder ? appPicker.apps
                : [{ id: "", name: Translation.tr("System default"), icon: "" }, ...appPicker.apps]
            delegate: RippleButton {
                id: appButton
                required property var modelData
                width: ListView.view.width
                implicitHeight: 40
                buttonRadius: Appearance.rounding.small
                onClicked: appPicker.choose(appButton.modelData.id)

                contentItem: RowLayout {
                    spacing: 10

                    IconImage {
                        visible: appButton.modelData.id !== ""
                        implicitSize: 24
                        source: visible ? Quickshell.iconPath(appButton.modelData.icon, "application-x-executable") : ""
                    }

                    MaterialSymbol {
                        visible: appButton.modelData.id === ""
                        text: "settings"
                        iconSize: 24
                        color: Appearance.colors.colOnLayer0
                    }

                    StyledText {
                        Layout.fillWidth: true
                        text: appButton.modelData.name
                        textFormat: Text.PlainText
                        font.pixelSize: Appearance.font.pixelSize.small
                        color: Appearance.colors.colOnLayer0
                        elide: Text.ElideRight
                    }

                    MaterialSymbol {
                        visible: appButton.modelData.id === appPicker.preferredApp
                        text: "check"
                        iconSize: 18
                        color: Appearance.colors.colPrimary
                    }
                }
            }
        }

        ConfigSwitch {
            id: rememberSwitch
            Layout.fillWidth: true
            text: Translation.tr("Always use this app")
        }
    }

    // ─── Componente interno: fila del historial ───────────────────────────
    // (movido desde MediaDownloaderPanel para que lo compartan ambas vistas)

    component HistoryItem: Rectangle {
        id: historyItemRoot
        property var entry: null
        property var handleDelete: null
        property var handleFavorite: null
        property var handleOpen: null
        property var handleOpenWith: null
        property var handleRedownload: null
        readonly property bool redownloading: historyItemRoot.entry?.redownloading === true
        readonly property bool missing: historyItemRoot.entry?.fileExists === false

        height: 50
        radius: Appearance.rounding.small
        color: openArea.containsMouse ? Appearance.colors.colLayer2Hover : Appearance.colors.colLayer2

        // Declarada antes que la fila para que los botones queden por encima.
        MouseArea {
            id: openArea
            anchors.fill: parent
            enabled: !historyItemRoot.missing
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: {
                if (historyItemRoot.handleOpen && historyItemRoot.entry) {
                    historyItemRoot.handleOpen(historyItemRoot.entry);
                }
            }
        }

        RowLayout {
            anchors.fill: parent
            anchors.margins: 8
            spacing: 8

            StyledImage {
                Layout.preferredWidth: 36
                Layout.preferredHeight: 36
                source: historyItemRoot.entry?.thumbnail ?? ""
                fillMode: Image.PreserveAspectCrop
                visible: (historyItemRoot.entry?.thumbnail ?? "").length > 0
                opacity: historyItemRoot.missing ? 0.4 : 1
            }

            ColumnLayout {
                Layout.fillWidth: true
                spacing: 2

                StyledText {
                    Layout.fillWidth: true
                    text: historyItemRoot.entry?.title ?? "Unknown"
                    textFormat: Text.PlainText
                    font.pixelSize: Appearance.font.pixelSize.small
                    font.weight: Font.Medium
                    color: Appearance.colors.colOnLayer0
                    opacity: historyItemRoot.missing ? 0.5 : 1
                    elide: Text.ElideRight
                }

                StyledText {
                    Layout.fillWidth: true
                    visible: historyItemRoot.missing
                    text: historyItemRoot.redownloading ? Translation.tr("Downloading again...") : Translation.tr("No longer on disk")
                    font.pixelSize: 10
                    color: historyItemRoot.redownloading ? Appearance.colors.colPrimary : Appearance.colors.colError
                    elide: Text.ElideRight
                }

                StyledText {
                    visible: !historyItemRoot.missing
                    text: `${historyItemRoot.entry?.provider ?? ""} · ${historyItemRoot.entry?.format?.toUpperCase() ?? ""}${historyItemRoot.entry?.quality ? " · " + historyItemRoot.entry.quality : ""}`
                    font.pixelSize: 10
                    color: Appearance.colors.colOnLayer0
                    opacity: 0.5
                }
            }

            RippleButton {
                visible: historyItemRoot.missing && !historyItemRoot.redownloading
                Layout.preferredWidth: 28
                Layout.preferredHeight: 28
                buttonRadius: height / 2
                buttonColor: "transparent"

                MaterialSymbol {
                    anchors.centerIn: parent
                    text: "download"
                    iconSize: 16
                    color: Appearance.colors.colPrimary
                }

                onClicked: {
                    if (historyItemRoot.handleRedownload && historyItemRoot.entry) {
                        historyItemRoot.handleRedownload(historyItemRoot.entry.id);
                    }
                }

                StyledToolTip {
                    text: Translation.tr("Download again")
                }
            }

            RippleButton {
                visible: !historyItemRoot.missing
                Layout.preferredWidth: 28
                Layout.preferredHeight: 28
                buttonRadius: height / 2
                buttonColor: "transparent"

                MaterialSymbol {
                    anchors.centerIn: parent
                    text: "open_in_new"
                    iconSize: 16
                    color: Appearance.colors.colOnLayer0
                    opacity: 0.6
                }

                onClicked: {
                    if (historyItemRoot.handleOpenWith && historyItemRoot.entry) {
                        historyItemRoot.handleOpenWith(historyItemRoot.entry);
                    }
                }

                StyledToolTip {
                    text: Translation.tr("Open with")
                }
            }

            RippleButton {
                Layout.preferredWidth: 28
                Layout.preferredHeight: 28
                buttonRadius: height / 2
                buttonColor: "transparent"

                MaterialSymbol {
                    anchors.centerIn: parent
                    text: historyItemRoot.entry?.isFavorite ? "star" : "star_border"
                    iconSize: 16
                    color: historyItemRoot.entry?.isFavorite ? "#FFC107" : Appearance.colors.colOnLayer0
                }

                onClicked: {
                    if (historyItemRoot.handleFavorite && historyItemRoot.entry) {
                        historyItemRoot.handleFavorite(historyItemRoot.entry.id);
                    }
                }
            }

            RippleButton {
                Layout.preferredWidth: 28
                Layout.preferredHeight: 28
                buttonRadius: height / 2
                buttonColor: "transparent"

                MaterialSymbol {
                    anchors.centerIn: parent
                    text: "delete"
                    iconSize: 16
                    color: Appearance.colors.colOnLayer0
                    opacity: 0.6
                }

                onClicked: {
                    if (historyItemRoot.handleDelete && historyItemRoot.entry) {
                        historyItemRoot.handleDelete(historyItemRoot.entry.id);
                    }
                }
            }
        }
    }
}
