// ============================================================================
// HistoryRepository — CRUD para historial de descargas
// ============================================================================

import type { AppDatabase } from "./Database.js";
import type { HistoryEntry } from "../types/index.js";
import { TaskStatus } from "../types/index.js";

const COLUMNS = `id, task_id as taskId, url, provider, title, author, format, quality, file_path as filePath, file_size as fileSize, duration, thumbnail, status, error, is_favorite as isFavorite, created_at as createdAt, completed_at as completedAt, playlist_title as playlistTitle`;

export class HistoryRepository {
  constructor(private db: AppDatabase) {}

  /**
   * Inserta una entrada en el historial.
   */
  insert(entry: Omit<HistoryEntry, "id">, optionsJson: string | null = null): number {
    const result = this.db.execute(
      `INSERT INTO history (task_id, url, provider, title, author, format, quality, file_path, file_size, duration, thumbnail, status, error, is_favorite, created_at, completed_at, playlist_title, options_json)
       VALUES (@taskId, @url, @provider, @title, @author, @format, @quality, @filePath, @fileSize, @duration, @thumbnail, @status, @error, @isFavorite, @createdAt, @completedAt, @playlistTitle, @optionsJson)`,
      {
        taskId: entry.task_id || entry.url,
        url: entry.url,
        provider: entry.provider,
        title: entry.title,
        author: entry.author,
        format: entry.format,
        quality: entry.quality,
        filePath: entry.filePath || "",
        fileSize: entry.fileSize || 0,
        duration: entry.duration || 0,
        thumbnail: entry.thumbnail || "",
        status: entry.status || TaskStatus.Completed,
        error: null,
        isFavorite: entry.isFavorite ? 1 : 0,
        createdAt: entry.createdAt || Date.now(),
        completedAt: entry.completedAt || null,
        playlistTitle: entry.playlistTitle ?? null,
        optionsJson,
      }
    );
    return Number(result.lastInsertRowid);
  }

  /**
   * Refleja una nueva descarga sobre una entrada existente. Conserva el favorito
   * y, si la descarga no viene de una lista, la lista de origen.
   */
  replace(id: number, entry: Omit<HistoryEntry, "id">, optionsJson: string | null = null): void {
    this.db.execute(
      `UPDATE history SET task_id = @taskId, url = @url, format = @format, quality = @quality,
         file_path = @filePath, file_size = @fileSize, created_at = @createdAt, completed_at = @completedAt,
         playlist_title = COALESCE(@playlistTitle, playlist_title), options_json = @optionsJson
       WHERE id = @id`,
      {
        id,
        taskId: entry.task_id,
        url: entry.url,
        format: entry.format,
        quality: entry.quality,
        filePath: entry.filePath,
        fileSize: entry.fileSize,
        createdAt: entry.createdAt,
        completedAt: entry.completedAt ?? null,
        playlistTitle: entry.playlistTitle ?? null,
        optionsJson,
      }
    );
  }

  /** Una entrada con las opciones de su descarga, si se guardaron. */
  getById(id: number): (HistoryEntry & { optionsJson: string | null }) | undefined {
    return this.db.queryOne(`SELECT ${COLUMNS}, options_json as optionsJson FROM history WHERE id = @id`, { id });
  }

  findByPath(filePath: string): number | undefined {
    return this.db.queryOne<{ id: number }>(
      "SELECT id FROM history WHERE file_path = @filePath ORDER BY created_at DESC LIMIT 1",
      { filePath }
    )?.id;
  }

  /**
   * Lista todo el historial, ordenado por fecha descendente.
   */
  listAll(limit = 50, offset = 0): HistoryEntry[] {
    return this.db.queryAll<HistoryEntry>(
      `SELECT ${COLUMNS}
       FROM history
       ORDER BY created_at DESC
       LIMIT @limit OFFSET @offset`,
      { limit, offset }
    );
  }

  /**
   * Lista los favoritos.
   */
  listFavorites(limit = 50, offset = 0): HistoryEntry[] {
    return this.db.queryAll<HistoryEntry>(
      `SELECT ${COLUMNS}
       FROM history
       WHERE is_favorite = 1
       ORDER BY created_at DESC
       LIMIT @limit OFFSET @offset`,
      { limit, offset }
    );
  }

  /**
   * Busca en el historial por título o URL.
   */
  search(query: string, limit = 50): HistoryEntry[] {
    return this.db.queryAll<HistoryEntry>(
      `SELECT ${COLUMNS}
       FROM history
       WHERE title LIKE @query ESCAPE '\\' OR url LIKE @query ESCAPE '\\'
       ORDER BY created_at DESC
       LIMIT @limit`,
      // % y _ son comodines de LIKE: se buscan como texto.
      { query: `%${query.replace(/[\\%_]/g, "\\$&")}%`, limit }
    );
  }

  /**
   * Marca/desmarca una entrada como favorita.
   */
  toggleFavorite(id: number): boolean {
    const entry = this.db.queryOne<{ is_favorite: number }>(
      "SELECT is_favorite FROM history WHERE id = @id",
      { id }
    );
    if (!entry) return false;

    this.db.execute(
      "UPDATE history SET is_favorite = @val WHERE id = @id",
      { id, val: entry.is_favorite ? 0 : 1 }
    );
    return true;
  }

  /**
   * Actualiza el estado de una entrada.
   */
  updateStatus(taskId: string, status: TaskStatus, error?: string): void {
    this.db.execute(
      "UPDATE history SET status = @status, error = @error WHERE task_id = @taskId",
      { taskId, status, error: error || null }
    );
  }

  /**
   * Elimina una entrada del historial.
   */
  delete(id: number): boolean {
    const result = this.db.execute("DELETE FROM history WHERE id = @id", { id });
    return result.changes > 0;
  }

  /**
   * Limpia todo el historial.
   */
  clearAll(): number {
    const result = this.db.execute("DELETE FROM history");
    return result.changes;
  }

  /**
   * Obtiene el conteo total del historial.
   */
  count(): number {
    const result = this.db.queryOne<{ count: number }>("SELECT COUNT(*) as count FROM history");
    return result?.count ?? 0;
  }
}
