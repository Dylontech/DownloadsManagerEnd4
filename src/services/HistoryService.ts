// ============================================================================
// HistoryService — Lógica de negocio para el historial
// ============================================================================

import { existsSync } from "node:fs";
import { HistoryRepository } from "../db/HistoryRepository.js";
import type { HistoryEntry, DownloadOptions, DownloadTask } from "../types/index.js";

export class HistoryService {
  constructor(private historyRepo: HistoryRepository) {}

  /**
   * Registra una descarga completada en el historial. Si el archivo ya tenía
   * una entrada (o se volvió a descargar desde ella), se actualiza esa.
   */
  recordDownload(task: DownloadTask): number {
    const entry: Omit<HistoryEntry, "id"> = {
      task_id: task.id,
      url: task.options.url,
      provider: task.options.provider || task.mediaInfo?.provider || "unknown",
      title: task.mediaInfo?.title || "Unknown",
      author: task.mediaInfo?.author || "Unknown",
      format: task.options.format,
      quality: task.options.quality,
      filePath: task.filePath || "",
      fileSize: task.fileSize || task.progress.totalBytes || 0,
      duration: task.mediaInfo?.duration || 0,
      thumbnail: task.mediaInfo?.thumbnail || "",
      status: task.status,
      error: task.error,
      isFavorite: false,
      createdAt: task.createdAt,
      completedAt: task.completedAt,
      playlistTitle: task.playlist?.title,
    };
    const options = JSON.stringify(task.options);

    const existing = task.historyId !== undefined && this.historyRepo.getById(task.historyId)
      ? task.historyId
      : entry.filePath ? this.historyRepo.findByPath(entry.filePath) : undefined;
    if (existing === undefined) return this.historyRepo.insert(entry, options);
    this.historyRepo.replace(existing, entry, options);
    return existing;
  }

  /**
   * Entrada y opciones con las que se descargó. Las entradas antiguas no las
   * guardaban: `options` es undefined.
   */
  getForRedownload(id: number): { entry: HistoryEntry; options?: DownloadOptions } | undefined {
    const found = this.historyRepo.getById(id);
    if (!found) return undefined;
    const { optionsJson, ...entry } = found;
    return { entry, options: optionsJson ? JSON.parse(optionsJson) : undefined };
  }

  /**
   * Lista el historial reciente.
   */
  listRecent(limit = 50, offset = 0): HistoryEntry[] {
    return this.withFileState(this.historyRepo.listAll(limit, offset));
  }

  /**
   * Lista favoritos.
   */
  listFavorites(limit = 50, offset = 0): HistoryEntry[] {
    return this.withFileState(this.historyRepo.listFavorites(limit, offset));
  }

  /**
   * Busca en el historial.
   */
  search(query: string, limit = 50): HistoryEntry[] {
    return this.withFileState(this.historyRepo.search(query, limit));
  }

  /**
   * Marca/desmarca favorito.
   */
  toggleFavorite(id: number): boolean {
    return this.historyRepo.toggleFavorite(id);
  }

  /**
   * Elimina una entrada del historial.
   */
  deleteEntry(id: number): boolean {
    return this.historyRepo.delete(id);
  }

  /**
   * Limpia todo el historial.
   */
  clearAll(): number {
    return this.historyRepo.clearAll();
  }

  /**
   * Conteo total.
   */
  count(): number {
    return this.historyRepo.count();
  }

  /** Indica en cada entrada si su archivo sigue en el disco. */
  private withFileState(entries: HistoryEntry[]): HistoryEntry[] {
    return entries.map((entry) => ({ ...entry, fileExists: existsSync(entry.filePath) }));
  }
}
