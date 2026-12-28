// ============================================================================
// DownloadManager — Orquestador principal del sistema
// ============================================================================

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { ProviderManager } from "./ProviderManager.js";
import { DownloadQueue, type QueuePersistence } from "./DownloadQueue.js";
import { YtDlpAdapter, playlistFolderName } from "../adapters/YtDlpAdapter.js";
import type {
  MediaInfo,
  DownloadTask,
  DownloadOptions,
  FormatInfo,
  HistoryEntry,
  InfoOptions,
  PlaylistEntry,
  SubtitleInfo,
} from "../types/index.js";
import { TaskStatus } from "../types/index.js";
import { validateUrl } from "../utils/UrlValidator.js";

/** Validez del análisis de un enlace para reutilizarlo al descargar. */
const INFO_CACHE_MS = 10 * 60_000;
const INFO_CACHE_MAX = 50;

/**
 * DownloadManager es la fachada principal del backend.
 * Orquesta: ProviderManager + DownloadQueue + YtDlpAdapter.
 * Es el punto de entrada para todos los RPC handlers.
 */
export class DownloadManager {
  readonly providerManager: ProviderManager;
  readonly downloadQueue: DownloadQueue;
  readonly ytDlpAdapter: YtDlpAdapter;
  private infoCache: Map<string, { info: MediaInfo; at: number }> = new Map();

  constructor(persistence?: QueuePersistence) {
    this.ytDlpAdapter = new YtDlpAdapter();
    this.providerManager = new ProviderManager();
    this.downloadQueue = new DownloadQueue(this.ytDlpAdapter, 3, persistence);
  }

  // ─── Información de Media ──────────────────────────────────────────────

  /**
   * Obtiene información detallada de un media desde su URL.
   * Detecta automáticamente el provider.
   */
  async getMediaInfo(url: string, options: InfoOptions = {}): Promise<MediaInfo> {
    if (!validateUrl(url)) {
      throw new Error("URL inválida o no segura");
    }
    const info = await this.providerManager.getMediaInfo(url, options);
    // La lista no debe pasar por la información del vídeo del mismo enlace.
    const key = options.playlist ? `playlist:${url}` : url;
    this.infoCache.delete(key);
    this.infoCache.set(key, { info, at: Date.now() });
    if (this.infoCache.size > INFO_CACHE_MAX) {
      this.infoCache.delete(this.infoCache.keys().next().value!);
    }
    return info;
  }

  /**
   * Obtiene los formatos disponibles para una URL.
   */
  async getFormats(url: string): Promise<FormatInfo[]> {
    if (!validateUrl(url)) throw new Error("URL inválida");
    return this.ytDlpAdapter.getFormats(url);
  }

  /**
   * Obtiene los subtítulos disponibles para una URL.
   */
  async getSubtitles(url: string): Promise<SubtitleInfo[]> {
    if (!validateUrl(url)) throw new Error("URL inválida");
    return this.ytDlpAdapter.getSubtitles(url);
  }

  // ─── Descargas ─────────────────────────────────────────────────────────

  /**
   * Inicia una descarga. Detecta provider, extrae info y encola.
   */
  async startDownload(options: DownloadOptions): Promise<DownloadTask> {
    // Validar URL
    if (!validateUrl(options.url)) {
      throw new Error("URL inválida o no segura");
    }

    // Detectar provider
    const provider = this.providerManager.detectProvider(options.url);
    if (!provider) {
      throw new Error(`No se encontró un provider para: ${options.url}`);
    }

    // Extraer información del media
    let mediaInfo: MediaInfo | undefined;
    try {
      // La UI acaba de analizar el enlace: repetirlo retrasa el inicio y
      // multiplica las peticiones que disparan los bloqueos anti-bot.
      const cached = this.infoCache.get(options.url);
      mediaInfo = cached && Date.now() - cached.at < INFO_CACHE_MS
        ? cached.info
        : await this.getMediaInfo(options.url);
    } catch (err) {
      // Si falla la extracción, continuamos sin info (descarga a ciegas)
      console.warn("[DownloadManager] Could not extract media info:", err);
    }

    const task = this.createTask(options, mediaInfo);
    this.downloadQueue.enqueue(task);
    return task;
  }

  /**
   * Encola los elementos elegidos de una lista, una tarea por cada uno, dentro
   * de una carpeta con el nombre de la lista. No se analiza cada enlace: sería
   * lento y dispararía los bloqueos anti-bot.
   */
  startPlaylist(
    options: DownloadOptions,
    title: string,
    items: PlaylistEntry[],
    total: number
  ): { playlistId: string; taskIds: string[] } {
    if (items.length === 0) throw new Error("No se ha elegido ningún elemento de la lista");

    const id = randomUUID();
    const highest = items.reduce((max, item) => Math.max(max, item.index), total);
    const digits = Math.max(2, String(highest).length);
    const outputPath = join(options.outputPath, playlistFolderName(title));

    // Todas antes de encolar: un enlace no válido no debe dejar media lista.
    const tasks = items.map((item) => {
      if (!validateUrl(item.url)) throw new Error("URL inválida o no segura");
      const provider = this.detectProvider(item.url);
      if (!provider) throw new Error(`No se encontró un provider para: ${item.url}`);

      const task = this.createTask(
        {
          ...options,
          url: item.url,
          outputPath,
          filename: undefined,
          filenamePrefix: `${String(item.index).padStart(digits, "0")} - `,
        },
        {
          url: item.url,
          provider: provider.name,
          title: item.title,
          author: "",
          duration: item.duration,
          thumbnail: item.thumbnail,
          webpageUrl: item.url,
          formats: [],
          subtitles: [],
        }
      );
      task.playlist = { id, title, index: item.index, total: highest };
      return task;
    });

    for (const task of tasks) this.downloadQueue.enqueue(task);
    return { playlistId: id, taskIds: tasks.map((task) => task.id) };
  }

  /** Vuelve a descargar una entrada del historial, sin analizar el enlace otra vez. */
  redownload(entry: HistoryEntry, options: DownloadOptions): DownloadTask {
    const running = this.redownloading().get(entry.id);
    if (running) return running;
    if (!validateUrl(options.url)) throw new Error("URL inválida o no segura");

    const task = this.createTask(options, {
      url: entry.url,
      provider: entry.provider,
      title: entry.title,
      author: entry.author,
      duration: entry.duration,
      thumbnail: entry.thumbnail ?? "",
      webpageUrl: entry.url,
      formats: [],
      subtitles: [],
    });
    task.historyId = entry.id;
    this.downloadQueue.enqueue(task);
    return task;
  }

  /** Entradas del historial que se están volviendo a descargar. */
  redownloading(): Map<number, DownloadTask> {
    const pending = [TaskStatus.Queued, TaskStatus.Running, TaskStatus.Paused];
    return new Map(
      this.listTasks()
        .filter((task) => task.historyId !== undefined && pending.includes(task.status))
        .map((task) => [task.historyId!, task])
    );
  }

  /** Cancela lo que quede por descargar de una lista. */
  cancelPlaylist(playlistId: string): number {
    const tasks = this.listTasks().filter((task) => task.playlist?.id === playlistId);
    // Primero las que esperan: si no, cada hueco libre arrancaría la siguiente.
    const waiting = tasks.filter((task) => task.status === TaskStatus.Queued);
    const rest = tasks.filter((task) => task.status !== TaskStatus.Queued);
    return [...waiting, ...rest].filter((task) => this.cancelDownload(task.id)).length;
  }

  /** Recuento de una lista; `pending` a cero indica que ha terminado. */
  playlistSummary(playlistId: string): { pending: number; completed: number; failed: number } {
    const statuses = this.listTasks()
      .filter((task) => task.playlist?.id === playlistId)
      .map((task) => task.status);
    const completed = statuses.filter((s) => s === TaskStatus.Completed).length;
    const failed = statuses.filter((s) => s === TaskStatus.Failed).length;
    const cancelled = statuses.filter((s) => s === TaskStatus.Cancelled).length;
    return { pending: statuses.length - completed - failed - cancelled, completed, failed };
  }

  private createTask(options: DownloadOptions, mediaInfo?: MediaInfo): DownloadTask {
    return {
      id: randomUUID(),
      options,
      mediaInfo,
      status: TaskStatus.Queued,
      progress: {
        percent: 0,
        speed: 0,
        eta: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        speedFormatted: "",
        etaFormatted: "",
        downloadedFormatted: "",
        totalFormatted: "",
      },
      retries: 0,
      maxRetries: 5,
      createdAt: Date.now(),
    };
  }

  /**
   * Pausa una descarga activa.
   */
  pauseDownload(taskId: string): boolean {
    return this.downloadQueue.pause(taskId);
  }

  /**
   * Reanuda una descarga pausada.
   */
  resumeDownload(taskId: string): boolean {
    return this.downloadQueue.resume(taskId);
  }

  /**
   * Cancela una descarga (activa o en cola).
   */
  cancelDownload(taskId: string): boolean {
    return this.downloadQueue.cancel(taskId);
  }

  /**
   * Elimina una tarea de la cola.
   */
  removeDownload(taskId: string): boolean {
    return this.downloadQueue.remove(taskId);
  }

  // ─── Consultas ─────────────────────────────────────────────────────────

  /**
   * Obtiene una tarea por ID.
   */
  getTask(taskId: string): DownloadTask | undefined {
    return this.downloadQueue.getTask(taskId);
  }

  /**
   * Lista todas las tareas (opcionalmente filtradas por estado).
   */
  listTasks(status?: TaskStatus): DownloadTask[] {
    return this.downloadQueue.listTasks(status);
  }

  /**
   * Lista providers disponibles.
   */
  listProviders() {
    return this.providerManager.listProviders();
  }

  /**
   * Detecta y retorna el proveedor para una URL (sin extraer info).
   */
  detectProvider(url: string) {
    return this.providerManager.detectProvider(url)?.info ?? null;
  }

  // ─── Estado del Sistema ────────────────────────────────────────────────

  /**
   * Obtiene el estado completo del sistema.
   */
  getSystemStatus() {
    return {
      activeDownloads: this.downloadQueue.listActive().length,
      queuedDownloads: this.downloadQueue.listQueued().length,
      totalDownloads: this.downloadQueue.size,
      maxConcurrent: (this.downloadQueue as any).maxConcurrent,
      providersCount: this.providerManager.count,
      ytDlpActive: this.ytDlpAdapter.activeCount,
    };
  }

  /**
   * Limpia descargas completadas/fallidas/canceladas de la cola.
   */
  clearCompleted(): number {
    return this.downloadQueue.clearCompleted();
  }

  // ─── Limpieza ──────────────────────────────────────────────────────────

  /**
   * Detiene todo y libera recursos.
   */
  destroy(): void {
    this.downloadQueue.destroy();
  }
}
