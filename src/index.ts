// ============================================================================
// Media Download Center — Entry Point
// ============================================================================
//
// Inicializa todos los componentes, registra handlers IPC y
// comienza a escuchar en stdin/stdout via JSON-RPC.
//
// ============================================================================

import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { existsSync, mkdirSync } from "node:fs";
import process from "node:process";
import { JsonRpcServer } from "./ipc/JsonRpcServer.js";
import { StdioTransport } from "./ipc/StdioTransport.js";
import { SocketTransport, isSocketAlive, removeStaleSocket } from "./ipc/SocketTransport.js";
import type { ITransport } from "./ipc/Transport.js";
import { DownloadManager } from "./core/DownloadManager.js";
import { isPending } from "./core/DownloadQueue.js";
import { AppDatabase } from "./db/Database.js";
import { HistoryRepository } from "./db/HistoryRepository.js";
import { ConfigRepository } from "./db/ConfigRepository.js";
import { QueueRepository, type PersistedQueueRow } from "./db/QueueRepository.js";
import { HistoryService } from "./services/HistoryService.js";
import { ConfigService } from "./services/ConfigService.js";
import { createAllProviders } from "./providers/index.js";
import { notify } from "./utils/notify.js";
import { AudioFormat, ProviderCapability, TaskStatus, VideoFormat, type DownloadOptions, type DownloadTask, type HistoryEntry, type PlaylistEntry } from "./types/index.js";

// ─── Configuración Global ──────────────────────────────────────────────────

// MDC_DATA_DIR permite aislar la base de datos (smoke test, pruebas): un segundo
// backend sobre los datos reales vaciaría y relanzaría la cola del demonio.
const DATA_DIR =
  process.env.MDC_DATA_DIR || join(homedir(), ".local", "share", "media-download-center");
if (!existsSync(DATA_DIR)) {
  mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = join(DATA_DIR, "data.db");

// ─── Modo de ejecución ─────────────────────────────────────────────────────
//
//   (por defecto)     → stdio: hijo de QuickShell. Retrocompatible.
//   --daemon          → demonio independiente escuchando en un socket Unix.
//   --socket <ruta>   → demonio en una ruta concreta (implica --daemon).
//
// En modo daemon la UI puede abrirse y cerrarse cuanto quiera: el proceso y
// las descargas en curso sobreviven.

const USAGE = `
Media Download Center — backend JSON-RPC

Uso:
  node dist/index.js [opciones]

Opciones:
  --daemon            Arranca como demonio en un socket Unix.
  --socket <ruta>     Ruta del socket (implica --daemon).
  --stdio             Modo clásico por stdin/stderr (por defecto).
  -h, --help          Muestra esta ayuda.

Variables:
  XDG_RUNTIME_DIR     Directorio del socket por defecto.
  MDC_DATA_DIR        Directorio de la base de datos.
`;

interface RunMode {
  daemon: boolean;
  socketPath: string;
}

function defaultSocketPath(): string {
  const runtimeDir =
    process.env.XDG_RUNTIME_DIR ?? join("/run/user", String(process.getuid?.() ?? 0));
  return join(runtimeDir, "media-download-center.sock");
}

function parseArgs(argv: string[]): RunMode {
  let daemon = false;
  let socketPath = "";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === "--daemon") {
      daemon = true;
    } else if (arg === "--stdio") {
      daemon = false;
    } else if (arg === "--socket") {
      socketPath = argv[++i] ?? "";
      daemon = true;
    } else if (arg.startsWith("--socket=")) {
      socketPath = arg.slice("--socket=".length);
      daemon = true;
    } else if (arg === "-h" || arg === "--help") {
      console.log(USAGE);
      process.exit(0);
    } else {
      console.warn(`[MediaDownloadCenter] Argumento desconocido: ${arg}`);
    }
  }

  if (!socketPath) {
    socketPath = defaultSocketPath();
  }

  return { daemon, socketPath };
}

// ─── Inicialización ────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const mode = parseArgs(process.argv.slice(2));

  // ── Cerrojo de instancia única (solo en modo daemon) ──
  if (mode.daemon) {
    if (await isSocketAlive(mode.socketPath)) {
      console.error(
        `[MediaDownloadCenter] Ya hay un daemon activo en ${mode.socketPath}; esta instancia termina`
      );
      process.exit(0);
    }
    // Socket huérfano de un proceso muerto: no debe impedir el arranque.
    removeStaleSocket(mode.socketPath);
  }

  if (!mode.daemon) {
    // Forzar stdout sin buffer para IPC con QuickShell
    (process.stdout as any)._handle?.setBlocking(true);
  }

  // ── Capa de persistencia ──
  const db = new AppDatabase(DB_PATH);
  const historyRepo = new HistoryRepository(db);
  const configRepo = new ConfigRepository(db);
  const historyService = new HistoryService(historyRepo);
  const configService = new ConfigService(configRepo);
  const queueRepo = new QueueRepository(db);

  // ── Motor de descargas ──
  // La cola persiste sus tareas para poder reanudarlas tras un reinicio.
  const downloadManager = new DownloadManager(queueRepo);

  // ── Registrar providers ──
  const providers = createAllProviders(downloadManager.ytDlpAdapter);
  downloadManager.providerManager.registerAll(providers);

  // ── Verificar yt-dlp ──
  const ytDlpAvailable = await downloadManager.ytDlpAdapter.checkAvailability();
  if (!ytDlpAvailable) {
    console.error("[MediaDownloadCenter] yt-dlp is not installed or not in PATH");
    console.error("[MediaDownloadCenter] Install it with: sudo pacman -S yt-dlp");
    process.exit(1);
  }

  // Las cookies permiten descargar de servicios con verificación anti-bot
  const applyCookieConfig = (): void => {
    const cfg = configService.getAll();
    downloadManager.ytDlpAdapter.setCookieOptions({
      fromBrowser: cfg.cookiesFromBrowser,
      file: cfg.cookiesFile,
    });
  };
  applyCookieConfig();

  // El ajuste de concurrencia estaba en la config pero nunca se aplicaba:
  // la cola corría siempre con 3. Ahora se respeta al arrancar y al cambiar.
  const applyConcurrency = (): void => {
    const cfg = configService.getAll();
    const max = Number(cfg.maxConcurrentDownloads) || 3;
    downloadManager.downloadQueue.setMaxConcurrent(max);
  };
  applyConcurrency();

  // ── Recuperar la cola de un arranque anterior ──
  // Se re-encolan las descargas que quedaron a medias, de modo que continúen
  // aunque no haya ninguna UI abierta. Se invoca al final, con los listeners ya
  // registrados: si no, una que terminara enseguida no llegaría al historial.
  const recoverQueue = (): number => {
    let rows: PersistedQueueRow[] = [];
    try {
      rows = queueRepo.listAll();
    } catch (err) {
      console.error("[MediaDownloadCenter] No se pudo leer la cola persistente:", err);
      return 0;
    }

    if (rows.length === 0) return 0;

    const tasks: DownloadTask[] = [];
    for (const row of rows) {
      try {
        const task = JSON.parse(row.task_json) as DownloadTask;
        if (task?.id && task.options?.url) {
          tasks.push(task);
        }
      } catch {
        console.warn(`[MediaDownloadCenter] Tarea persistida ilegible; se descarta (${row.id})`);
      }
    }

    // Las filas terminales o ilegibles no deben sobrevivir al arranque: a
    // partir de aquí la cola se re-persiste desde cero.
    queueRepo.clear();

    const restored = downloadManager.downloadQueue.restore(tasks);
    if (restored > 0) {
      console.log(`[MediaDownloadCenter] Cola recuperada: ${restored} descarga(s) en curso`);
    }
    return restored;
  };
  const [ytDlpVersion, hasMutagen] = await Promise.all([
    downloadManager.ytDlpAdapter.getVersion(),
    downloadManager.ytDlpAdapter.detectMutagen(),
  ]);
  if (!hasMutagen) {
    console.warn("[MediaDownloadCenter] Sin mutagen: FLAC/OPUS/OGG se guardarán sin miniatura (sudo pacman -S python-mutagen)");
  }
  console.log(`[MediaDownloadCenter] yt-dlp version: ${ytDlpVersion}`);
  console.log(`[MediaDownloadCenter] Providers loaded: ${providers.length}`);
  console.log(`[MediaDownloadCenter] Data directory: ${DATA_DIR}`);

  // ── Servidor IPC ──
  // El transporte decide si somos un hijo de QuickShell (stdio) o un daemon
  // independiente al que la UI se conecta por socket Unix.
  const transport: ITransport = mode.daemon
    ? new SocketTransport(mode.socketPath)
    : new StdioTransport();

  const server = new JsonRpcServer(transport, {
    // En modo daemon, cerrar la barra lateral o el panel NO debe terminar el
    // proceso: eso es exactamente lo que interrumpía las descargas.
    exitOnClientDisconnect: !mode.daemon,
  });

  // ==========================================================================
  // REGISTRO DE HANDLERS JSON-RPC
  // ==========================================================================

  // ─── Sistema ─────────────────────────────────────────────────────────────

  server.on("ping", () => ({
    status: "ok",
    timestamp: Date.now(),
    ytDlpVersion,
    uptime: process.uptime(),
  }), "Health check");

  // ─── Providers ───────────────────────────────────────────────────────────

  server.on("providers.list", () => {
    return downloadManager.listProviders();
  }, "List all registered providers");

  server.on("providers.detect", (params: { url: string }) => {
    const { url } = params as { url: string };
    const provider = downloadManager.detectProvider(url);
    return provider ?? { error: "No provider found" };
  }, "Detect provider for URL");

  // ─── Media Info ──────────────────────────────────────────────────────────

  server.on("media.info", async (params: { url: string; playlist?: boolean }) => {
    return downloadManager.getMediaInfo(params.url, { playlist: params.playlist === true });
  }, "Get media information from URL");

  server.on("media.formats", async (params: { url: string }) => {
    const { url } = params as { url: string };
    return downloadManager.getFormats(url);
  }, "Get available formats for URL");

  server.on("media.subtitles", async (params: { url: string }) => {
    const { url } = params as { url: string };
    return downloadManager.getSubtitles(url);
  }, "Get available subtitles for URL");

  // ─── Descargas ───────────────────────────────────────────────────────────

  interface DownloadParams {
    url: string;
    format?: string;
    quality?: string;
    extractAudio?: boolean;
    outputPath?: string;
    filename?: string;
    downloadSubtitles?: boolean;
    subtitleLanguages?: string[];
    downloadThumbnail?: boolean;
    embedThumbnail?: boolean;
    embedMetadata?: boolean;
    speedLimit?: number;
    concurrentConnections?: number;
    customFormat?: string;
    audioQuality?: string;
  }

  /** Completa la petición de la UI con la configuración del usuario. */
  const resolveOptions = (p: DownloadParams): DownloadOptions => {
    const config = configService.getAll();

    // SoundCloud y Bandcamp no tienen vídeo: filtrar por altura o pedir un
    // contenedor de vídeo haría fallar la descarga.
    const provider = downloadManager.detectProvider(p.url);
    const audioOnly = !!provider && !provider.capabilities.includes(ProviderCapability.Video);
    const extractAudio = audioOnly || (p.extractAudio ?? false);
    const allowed: string[] = Object.values(extractAudio ? AudioFormat : VideoFormat);
    const format = p.format && allowed.includes(p.format)
      ? p.format
      : extractAudio ? config.defaultAudioFormat : config.defaultVideoFormat;

    return {
      url: p.url,
      format: format as VideoFormat | AudioFormat,
      quality: (p.quality as any) || config.defaultQuality,
      extractAudio,
      outputPath: p.outputPath?.replace(/^~(?=\/|$)/, homedir()) || configService.getDownloadPath(),
      filename: p.filename?.replace(/^\/+/, ""),
      downloadSubtitles: p.downloadSubtitles ?? config.autoDownloadSubtitles,
      subtitleLanguages: p.subtitleLanguages || config.defaultSubtitleLanguages,
      downloadThumbnail: p.downloadThumbnail ?? config.autoDownloadThumbnail,
      embedThumbnail: p.embedThumbnail ?? config.autoEmbedThumbnail,
      embedMetadata: p.embedMetadata ?? config.autoEmbedMetadata,
      speedLimit: p.speedLimit || config.speedLimit,
      concurrentConnections: p.concurrentConnections || config.maxConnections,
      customFormat: p.customFormat,
      audioQuality: p.audioQuality,
    };
  };

  server.on("download.start", async (params: DownloadParams) => {
    const task = await downloadManager.startDownload(resolveOptions(params));

    return {
      taskId: task.id,
      status: task.status,
      mediaInfo: task.mediaInfo
        ? {
            title: task.mediaInfo.title,
            author: task.mediaInfo.author,
            duration: task.mediaInfo.duration,
            thumbnail: task.mediaInfo.thumbnail,
          }
        : null,
    };
  }, "Start a download");

  // Los elementos elegidos de una lista, cada uno como una descarga propia.
  server.on("download.startPlaylist", (params: DownloadParams & {
    title: string;
    total?: number;
    items: PlaylistEntry[];
  }) => {
    const { playlistId, taskIds } = downloadManager.startPlaylist(
      resolveOptions(params), params.title || "", params.items ?? [], params.total ?? 0
    );
    return { playlistId, count: taskIds.length };
  }, "Start the chosen items of a playlist");

  server.on("download.cancelPlaylist", (params: { playlistId: string }) => {
    return { cancelled: downloadManager.cancelPlaylist(params.playlistId) };
  }, "Cancel what remains of a playlist");

  server.on("download.pause", (params: { taskId: string }) => {
    const { taskId } = params as { taskId: string };
    return { success: downloadManager.pauseDownload(taskId) };
  }, "Pause a download");

  server.on("download.resume", (params: { taskId: string }) => {
    const { taskId } = params as { taskId: string };
    return { success: downloadManager.resumeDownload(taskId) };
  }, "Resume a paused download");

  /** Descartar lo último que quedaba de una lista también la da por terminada. */
  const dropTask = (taskId: string, drop: (id: string) => boolean): boolean => {
    const task = downloadManager.getTask(taskId);
    const wasPending = !!task && isPending(task.status);
    const dropped = drop(taskId);
    if (dropped && wasPending && task.playlist && configService.getAll().enableNotifications) {
      notifyPlaylistDone(task.playlist);
    }
    return dropped;
  };

  server.on("download.cancel", (params: { taskId: string }) => {
    return { success: dropTask(params.taskId, (id) => downloadManager.cancelDownload(id)) };
  }, "Cancel a download");

  server.on("download.remove", (params: { taskId: string }) => {
    return { success: dropTask(params.taskId, (id) => downloadManager.removeDownload(id)) };
  }, "Remove a task from queue");

  server.on("download.list", (params?: { status?: string }) => {
    const p = params as { status?: string } | undefined;
    const status = p?.status ? (p.status as TaskStatus) : undefined;
    const tasks = downloadManager.listTasks(status);
    return tasks.map((t) => ({
      id: t.id,
      status: t.status,
      progress: t.progress,
      options: {
        url: t.options.url,
        format: t.options.format,
        quality: t.options.quality,
        extractAudio: t.options.extractAudio,
      },
      mediaInfo: t.mediaInfo
        ? {
            title: t.mediaInfo.title,
            author: t.mediaInfo.author,
            duration: t.mediaInfo.duration,
            thumbnail: t.mediaInfo.thumbnail,
          }
        : null,
      playlist: t.playlist,
      createdAt: t.createdAt,
      error: t.error,
      retries: t.retries,
    }));
  }, "List download tasks");

  server.on("download.get", (params: { taskId: string }) => {
    const { taskId } = params as { taskId: string };
    const task = downloadManager.getTask(taskId);
    if (!task) return null;
    return {
      id: task.id,
      status: task.status,
      progress: task.progress,
      options: task.options,
      mediaInfo: task.mediaInfo,
      createdAt: task.createdAt,
      completedAt: task.completedAt,
      filePath: task.filePath,
      fileSize: task.fileSize,
      error: task.error,
      retries: task.retries,
    };
  }, "Get a specific download task");

  // ─── Progreso (suscripción vía notificaciones) ──────────────────────────

  downloadManager.downloadQueue.on("task.progress", (taskId, progress) => {
    server.sendNotification("download.progress", { taskId, progress });
  });

  // De una lista se avisa una sola vez, al terminar, y no por cada elemento.
  const notifyPlaylistDone = ({ id, title }: NonNullable<DownloadTask["playlist"]>): void => {
    const { pending, completed, failed } = downloadManager.playlistSummary(id);
    if (pending > 0 || completed + failed === 0) return;
    const body = failed > 0
      ? `${title}\n${completed} descargados, ${failed} fallidos`
      : `${title}\n${completed} descargados`;
    notify("Lista terminada", body, failed > 0 ? "critical" : "normal");
  };

  downloadManager.downloadQueue.on("task.status", (taskId, status, previous) => {
    server.sendNotification("download.status", { taskId, status, previous });

    // Si completó, registrar en historial
    if (status === TaskStatus.Completed) {
      const task = downloadManager.getTask(taskId);
      if (task) {
        try {
          historyService.recordDownload(task);
        } catch (err) {
          console.error("[MediaDownloadCenter] Error recording history:", err);
        }
        if (configService.getAll().enableNotifications) {
          if (task.playlist) notifyPlaylistDone(task.playlist);
          else notify("Descarga completada", task.mediaInfo?.title || task.options.url);
        }
        server.sendNotification("download.completed", {
          taskId,
          title: task.mediaInfo?.title || "",
          filePath: task.filePath,
        });
      }
    }

    if (status === TaskStatus.Failed) {
      const task = downloadManager.getTask(taskId);
      if (task && configService.getAll().enableNotifications) {
        if (task.playlist) notifyPlaylistDone(task.playlist);
        else notify("Descarga fallida", `${task.mediaInfo?.title || task.options.url}\n${task.error ?? ""}`, "critical");
      }
      server.sendNotification("download.failed", {
        taskId,
        error: task?.error || "Unknown error",
      });
    }
  });

  downloadManager.downloadQueue.on("task.removed", (taskId) => {
    server.sendNotification("download.removed", { taskId });
  });

  downloadManager.downloadQueue.on("queue.drained", () => {
    server.sendNotification("queue.drained");
  });

  // ─── Historial ───────────────────────────────────────────────────────────

  const withQueueState = (entries: HistoryEntry[]): HistoryEntry[] => {
    const active = downloadManager.redownloading();
    return entries.map((entry) => ({ ...entry, redownloading: active.has(entry.id) }));
  };

  server.on("history.redownload", (params: { id: number }) => {
    const found = historyService.getForRedownload(params.id);
    if (!found) throw new Error("La entrada ya no está en el historial");
    const { entry } = found;
    const options = found.options ?? resolveOptions({
      url: entry.url,
      format: entry.format,
      quality: entry.quality,
      extractAudio: (Object.values(AudioFormat) as string[]).includes(entry.format),
      outputPath: entry.filePath ? dirname(entry.filePath) : undefined,
    });
    return { taskId: downloadManager.redownload(entry, options).id };
  }, "Download a history entry again");

  server.on("history.list", (params?: { limit?: number; offset?: number }) => {
    const p = params as { limit?: number; offset?: number } | undefined;
    return withQueueState(historyService.listRecent(p?.limit ?? 50, p?.offset ?? 0));
  }, "List download history");

  server.on("history.favorites", (params?: { limit?: number; offset?: number }) => {
    const p = params as { limit?: number; offset?: number } | undefined;
    return withQueueState(historyService.listFavorites(p?.limit ?? 50, p?.offset ?? 0));
  }, "List favorite downloads");

  server.on("history.search", (params: { query: string; limit?: number }) => {
    return withQueueState(historyService.search(params.query, params.limit ?? 50));
  }, "Search history");

  server.on("history.toggleFavorite", (params: { id: number }) => {
    const { id } = params as { id: number };
    return { success: historyService.toggleFavorite(id) };
  }, "Toggle favorite status");

  server.on("history.delete", (params: { id: number }) => {
    const { id } = params as { id: number };
    return { success: historyService.deleteEntry(id) };
  }, "Delete history entry");

  server.on("history.clear", () => {
    return { deleted: historyService.clearAll() };
  }, "Clear all history");

  server.on("history.count", () => {
    return { count: historyService.count() };
  }, "Get history count");

  // ─── Configuración ───────────────────────────────────────────────────────

  server.on("config.get", (params?: { key?: string }) => {
    const p = params as { key?: string } | undefined;
    if (p?.key) {
      return { [p.key]: configService.get(p.key) };
    }
    return configService.getAll();
  }, "Get configuration");

  server.on("config.set", (params: { key: string; value: string } | Record<string, string>) => {
    const p = params as Record<string, string>;
    if ("key" in p && "value" in p) {
      configService.set(p.key, p.value);
    } else {
      configService.setMany(p);
    }
    applyCookieConfig();
    applyConcurrency();
    return { success: true };
  }, "Set configuration");

  server.on("config.reset", () => {
    configService.resetToDefaults();
    applyCookieConfig();
    applyConcurrency();
    return { success: true };
  }, "Reset configuration to defaults");

  // ─── Estado del Sistema ──────────────────────────────────────────────────

  server.on("system.status", () => {
    return {
      ...downloadManager.getSystemStatus(),
      historyCount: historyService.count(),
      dataDir: DATA_DIR,
    };
  }, "Get system status");

  server.on("system.clearCompleted", () => {
    return { removed: downloadManager.clearCompleted() };
  }, "Clear completed downloads from queue");

  // ─── Iniciar ─────────────────────────────────────────────────────────────

  if (!mode.daemon) {
    // Debug: escribir también a stderr para verificar pipes
    console.error("[MediaDownloadCenter] stderr: server starting");
    process.stderr.write("STDERR_READY_TEST\n");
  }

  console.log(
    mode.daemon
      ? `[MediaDownloadCenter] Daemon escuchando en ${mode.socketPath}`
      : "[MediaDownloadCenter] Starting IPC server (modo stdio)..."
  );
  recoverQueue();
  server.start();

  if (!mode.daemon) {
    // En stdio la UI comprueba con este latido que el proceso sigue vivo. En
    // modo daemon es innecesario (el socket ya lo demuestra) y ensuciaría el
    // journal.
    setInterval(() => {
      process.stderr.write("HEARTBEAT\n");
    }, 5000);
  }

  // Manejar cierre graceful: aquí SÍ se cancelan las descargas en curso, a
  // diferencia de la simple desconexión de un cliente en modo daemon.
  const shutdown = (): void => {
    console.log("[MediaDownloadCenter] Shutting down...");
    server.shutdown();
    downloadManager.destroy();
    db.close();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.on("SIGHUP", shutdown);
}

main().catch((err) => {
  console.error("[MediaDownloadCenter] Fatal error:", err);
  process.exit(1);
});
