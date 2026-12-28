// ============================================================================
// DownloadQueue — Cola de descargas con control de estado
// ============================================================================

import { EventEmitter } from "node:events";
import type { DownloadTask, DownloadProgress } from "../types/index.js";
import { TaskStatus } from "../types/index.js";
import { YtDlpAdapter } from "../adapters/YtDlpAdapter.js";

export interface QueueEvents {
  "task.added": [task: DownloadTask];
  "task.removed": [taskId: string];
  "task.status": [taskId: string, status: TaskStatus, previous: TaskStatus];
  "task.progress": [taskId: string, progress: DownloadProgress];
  "queue.drained": [];
  "queue.error": [taskId: string, error: string];
}

/**
 * Destino de persistencia de la cola.
 *
 * Se inyecta desde fuera para que el núcleo no dependa de SQLite (y siga
 * siendo testeable en memoria con un doble).
 */
export interface QueuePersistence {
  upsert(task: DownloadTask): void;
  remove(taskId: string): void;
}

/** Espera antes de cada reintento; el último valor se repite si hay más. */
const RETRY_DELAYS_MS = [5_000, 15_000, 45_000, 120_000];

/** Errores que no se arreglan esperando: se informan de inmediato. */
const PERMANENT_ERROR =
  /unsupported url|requested format is not available|video unavailable|private video|not a bot|file name too long|supported filetypes for thumbnail|ENOENT/i;

export function isPending(status: TaskStatus): boolean {
  return status === TaskStatus.Queued || status === TaskStatus.Running || status === TaskStatus.Paused;
}

export class DownloadQueue extends EventEmitter {
  private tasks: Map<string, DownloadTask> = new Map();
  private queueOrder: string[] = [];
  private activeTaskIds: Set<string> = new Set();
  /** Tareas en cola que esperan su próximo reintento. */
  private retryTimers: Map<string, NodeJS.Timeout> = new Map();
  private maxConcurrent: number;
  private ytDlpAdapter: YtDlpAdapter;
  private persistence?: QueuePersistence;

  constructor(
    ytDlpAdapter: YtDlpAdapter,
    maxConcurrent = 3,
    persistence?: QueuePersistence
  ) {
    super();
    this.ytDlpAdapter = ytDlpAdapter;
    this.maxConcurrent = maxConcurrent;
    this.persistence = persistence;
    this.setupAdapterListeners();
  }

  private releaseSlot(taskId: string): void {
    this.activeTaskIds.delete(taskId);
  }

  private setupAdapterListeners(): void {
    this.ytDlpAdapter.on("progress", ({ taskId, progress }) => {
      const task = this.tasks.get(taskId);
      if (task) {
        task.progress = progress;
        this.emit("task.progress", taskId, progress);
      }
    });

    this.ytDlpAdapter.on("completed", ({ taskId, filePath, fileSize }) => {
      this.releaseSlot(taskId);
      const task = this.tasks.get(taskId);
      // Pudo terminar justo mientras se cancelaba.
      if (task && task.status !== TaskStatus.Cancelled) {
        const previous = task.status;
        task.status = TaskStatus.Completed;
        task.completedAt = Date.now();
        task.filePath = filePath;
        task.fileSize = fileSize;
        task.progress = { ...task.progress, percent: 100 };
        this.persist(task);
        this.emit("task.status", taskId, TaskStatus.Completed, previous);
        this.processNext();
      }
    });

    this.ytDlpAdapter.on("error", ({ taskId, error, exitCode }) => {
      this.releaseSlot(taskId);
      const task = this.tasks.get(taskId);
      if (!task) return;

      // Descarga cancelada o eliminada a propósito: no reintentar,
      // de lo contrario se reiniciaría sola y dejaría el archivo a medias.
      if (task.status === TaskStatus.Cancelled) return;

      const previous = task.status;
      task.status = TaskStatus.Failed;
      task.error = error;
      task.retries++;

      // yt-dlp sale con código 2 cuando los argumentos no son válidos.
      const permanent = exitCode === 2 || PERMANENT_ERROR.test(error);

      // Reintentar si es posible
      if (!permanent && task.retries < task.maxRetries) {
        this.retryTask(task, previous);
      } else {
        this.ytDlpAdapter.cleanupTemp(task);
        this.persist(task);
        this.emit("task.status", taskId, TaskStatus.Failed, previous);
        this.emit("queue.error", taskId, error);
        this.processNext();
      }
    });
  }

  // ─── Gestión de Tareas ─────────────────────────────────────────────────

  enqueue(task: DownloadTask): string {
    this.tasks.set(task.id, task);
    this.queueOrder.push(task.id);
    this.emit("task.added", task);
    this.emit("task.status", task.id, TaskStatus.Queued, TaskStatus.Queued);
    this.persist(task);
    this.processNext();
    return task.id;
  }

  remove(taskId: string): boolean {
    const task = this.tasks.get(taskId);
    if (!task) return false;

    this.stopTask(task);
    this.tasks.delete(taskId);
    this.queueOrder = this.queueOrder.filter((id) => id !== taskId);
    this.persistence?.remove(taskId);
    this.emit("task.removed", taskId);
    this.processNext();
    return true;
  }

  pause(taskId: string): boolean {
    const task = this.tasks.get(taskId);
    if (!task || task.status !== TaskStatus.Running) return false;

    const paused = this.ytDlpAdapter.pauseDownload(taskId);
    if (paused) {
      const prev = task.status;
      task.status = TaskStatus.Paused;
      this.persist(task);
      this.emit("task.status", taskId, TaskStatus.Paused, prev);
      // En pausa no ocupa hueco: que avance la siguiente.
      this.releaseSlot(taskId);
      this.processNext();
    }
    return paused;
  }

  resume(taskId: string): boolean {
    const task = this.tasks.get(taskId);
    if (!task || task.status !== TaskStatus.Paused) return false;

    const prev = task.status;
    const resumed = this.ytDlpAdapter.resumeDownload(taskId);
    if (!resumed) {
      // Pausada antes de reiniciar el demonio: no hay proceso que continuar,
      // así que vuelve a la cola y yt-dlp sigue desde el .part.
      task.status = TaskStatus.Queued;
      this.persist(task);
      this.emit("task.status", taskId, TaskStatus.Queued, prev);
      this.processNext();
    } else {
      // Reanudar es inmediato aunque supere el límite por un momento: no se
      // lanzará otra hasta que quede un hueco libre.
      this.activeTaskIds.add(taskId);
      task.status = TaskStatus.Running;
      this.persist(task);
      this.emit("task.status", taskId, TaskStatus.Running, prev);
    }
    return true;
  }

  cancel(taskId: string): boolean {
    const task = this.tasks.get(taskId);
    if (!task) return false;
    if (
      task.status === TaskStatus.Completed ||
      task.status === TaskStatus.Failed ||
      task.status === TaskStatus.Cancelled
    ) {
      return false;
    }

    this.stopTask(task);
    const prev = task.status;
    task.status = TaskStatus.Cancelled;
    this.persist(task);
    this.emit("task.status", taskId, TaskStatus.Cancelled, prev);
    this.processNext();
    return true;
  }

  // ─── Consultas ─────────────────────────────────────────────────────────

  getTask(taskId: string): DownloadTask | undefined {
    return this.tasks.get(taskId);
  }

  listTasks(status?: TaskStatus): DownloadTask[] {
    const all = this.queueOrder
      .map((id) => this.tasks.get(id)!)
      .filter(Boolean);

    if (status) {
      return all.filter((t) => t.status === status);
    }
    return all;
  }

  listActive(): DownloadTask[] {
    return this.listTasks(TaskStatus.Running);
  }

  listQueued(): DownloadTask[] {
    return this.listTasks(TaskStatus.Queued);
  }

  clearCompleted(): number {
    let count = 0;
    for (const [id, task] of this.tasks) {
      if (task.status === TaskStatus.Completed || task.status === TaskStatus.Cancelled || task.status === TaskStatus.Failed) {
        this.tasks.delete(id);
        this.queueOrder = this.queueOrder.filter((qId) => qId !== id);
        count++;
      }
    }
    return count;
  }

  get size(): number {
    return this.tasks.size;
  }

  get activeCount(): number {
    return this.activeTaskIds.size;
  }

  setMaxConcurrent(max: number): void {
    this.maxConcurrent = max;
    this.processNext();
  }

  // ─── Persistencia y recuperación ─────────────────────────────────────────

  /**
   * Refleja el estado de una tarea en el almacén persistente.
   *
   * Los estados terminales BORRAN la fila: una tarea terminada pertenece al
   * historial, no a la cola recuperable.
   */
  private persist(task: DownloadTask): void {
    if (!this.persistence) return;

    // Un fallo de disco no debe interrumpir la cola ni tumbar el demonio.
    try {
      if (
        task.status === TaskStatus.Completed ||
        task.status === TaskStatus.Cancelled ||
        task.status === TaskStatus.Failed
      ) {
        this.persistence.remove(task.id);
        return;
      }
      this.persistence.upsert(task);
    } catch (err) {
      console.error("[DownloadQueue] No se pudo persistir la tarea:", err);
    }
  }

  /**
   * Re-encola tareas recuperadas de un arranque anterior.
   *
   * Se insertan directamente en la cola en lugar de pasar por
   * `DownloadManager.startDownload` para no volver a analizar la URL con
   * `yt-dlp -J` (lento y dependiente de la red): los `options` ya persistidos
   * bastan para reconstruir el comando. Como yt-dlp continúa los `.part`
   * existentes, la descarga sigue donde se quedó.
   */
  restore(tasks: DownloadTask[]): number {
    let restored = 0;

    for (const task of tasks) {
      if (!task?.id || this.tasks.has(task.id)) continue;

      const previous = task.status;

      // Lo que el usuario dejó en pausa sigue en pausa.
      const paused = previous === TaskStatus.Paused;
      task.status = paused ? TaskStatus.Paused : TaskStatus.Queued;
      task.retries = 0;
      task.error = undefined;
      task.startedAt = undefined;
      task.completedAt = undefined;
      // Se conserva la forma del progreso persistido (por si el tipo cambia),
      // pero se pone a cero: los datos de la ejecución anterior ya no valen.
      // En pausa se mantiene: es lo que verá el usuario hasta reanudarla.
      if (!paused) {
        task.progress = {
          ...task.progress,
          percent: 0,
          speed: 0,
          downloadedBytes: 0,
          totalBytes: 0,
        };
      }

      this.tasks.set(task.id, task);
      this.queueOrder.push(task.id);
      this.emit("task.added", task);
      this.emit("task.status", task.id, task.status, previous);
      this.persist(task);
      restored++;
    }

    if (restored > 0) {
      this.processNext();
    }

    return restored;
  }

  // ─── Procesamiento Interno ─────────────────────────────────────────────

  private processNext(): void {
    while (this.activeTaskIds.size < this.maxConcurrent) {
      const nextTask = this.findNextQueued();
      if (!nextTask) {
        // Lo terminado sigue en memoria: solo cuenta lo que queda por hacer.
        const pending = [...this.tasks.values()].some((task) => isPending(task.status));
        if (!pending) {
          this.emit("queue.drained");
        }
        return;
      }

      this.activeTaskIds.add(nextTask.id);
      const prev = nextTask.status;
      nextTask.status = TaskStatus.Running;
      nextTask.startedAt = Date.now();
      this.persist(nextTask);
      this.emit("task.status", nextTask.id, TaskStatus.Running, prev);

      this.ytDlpAdapter.startDownload(nextTask);
    }
  }

  private findNextQueued(): DownloadTask | undefined {
    for (const id of this.queueOrder) {
      const task = this.tasks.get(id);
      if (task?.status === TaskStatus.Queued && !this.retryTimers.has(id)) {
        return task;
      }
    }
    return undefined;
  }

  private retryTask(task: DownloadTask, previous: TaskStatus): void {
    task.status = TaskStatus.Queued;
    task.error = undefined;
    this.persist(task);

    // Reintentar al instante agotaba todos los intentos en milisegundos: un
    // corte de red (o arrancar sin conexión) perdía la descarga.
    const delay = RETRY_DELAYS_MS[Math.min(task.retries, RETRY_DELAYS_MS.length) - 1];
    this.retryTimers.set(
      task.id,
      setTimeout(() => {
        this.retryTimers.delete(task.id);
        this.processNext();
      }, delay)
    );

    this.emit("task.status", task.id, TaskStatus.Queued, previous);
    // La espera no ocupa hueco: que avance el resto de la cola.
    this.processNext();
  }

  /** Detiene lo que haya en marcha para la tarea y descarta lo descargado. */
  private stopTask(task: DownloadTask): void {
    this.clearRetry(task.id);
    this.releaseSlot(task.id);
    // Si hay proceso, el adaptador limpia cuando termina de morir.
    if (!this.ytDlpAdapter.cancelDownload(task.id)) {
      this.ytDlpAdapter.cleanupTemp(task);
    }
  }

  private clearRetry(taskId: string): void {
    clearTimeout(this.retryTimers.get(taskId));
    this.retryTimers.delete(taskId);
  }

  // ─── Limpieza ──────────────────────────────────────────────────────────

  destroy(): void {
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    this.ytDlpAdapter.removeAllListeners();
    this.ytDlpAdapter.killAll();
    this.tasks.clear();
    this.queueOrder = [];
    this.activeTaskIds.clear();
    this.removeAllListeners();
  }
}
