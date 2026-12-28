// ============================================================================
// YtDlpAdapter — Capa de abstracción sobre yt-dlp
// ============================================================================

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  MediaInfo,
  FormatInfo,
  SubtitleInfo,
  DownloadOptions,
  DownloadTask,
  DownloadProgress,
  InfoOptions,
  PlaylistEntry,
} from "../types/index.js";
import { validateUrl } from "../utils/UrlValidator.js";

// ─── Eventos de Progreso ───────────────────────────────────────────────────

export interface ProgressEvent {
  taskId: string;
  progress: DownloadProgress;
}

export interface CompletionEvent {
  taskId: string;
  filePath: string;
  fileSize: number;
}

export interface ErrorEvent {
  taskId: string;
  error: string;
  exitCode: number | null;
}

/**
 * Cookies para yt-dlp. Algunos servicios (YouTube, Instagram, Vimeo) exigen
 * sesión iniciada y responden con "Sign in to confirm you're not a bot".
 */
export interface CookieOptions {
  /** Navegador del que importar las cookies: firefox, chrome, chromium, brave, edge, opera, vivaldi */
  fromBrowser?: string;
  /** Ruta a un archivo cookies.txt (formato Netscape). Tiene prioridad sobre el navegador */
  file?: string;
}

// ─── Constantes ────────────────────────────────────────────────────────────

const YT_DLP_BIN = "yt-dlp";
const DEFAULT_TIMEOUT = 45_000; // 45s para info extraction (el cliente espera 75s)
const DOWNLOAD_TIMEOUT = 0; // Sin timeout para descargas largas
const SOCKET_TIMEOUT = 15; // yt-dlp: aborta conexiones que se quedan colgadas

// Marcador literal de las líneas de progreso (ver --progress-template)
const PROGRESS_PREFIX = "progress:";
const FILEPATH_PREFIX = "filepath:";

/** Intervalo mínimo entre avisos de progreso de una misma tarea. */
const PROGRESS_INTERVAL_MS = 250;

/** Elementos que se muestran de una lista. Los mix de YouTube son infinitos. */
const PLAYLIST_LIMIT = 500;
const MIX_LIMIT = 50;

/** Sufijo de los extractores de yt-dlp que devuelven listas (YoutubeTab, SoundcloudSet…). */
const LIST_EXTRACTOR = /(tab|playlist|album|set|user)$/i;

/** yt-dlp los incluye en la lista, pero no se pueden descargar. */
const UNAVAILABLE_TITLE = /^\[(private|deleted) video\]$/i;

/**
 * Carpeta para una lista a partir de su título, que es texto ajeno: no puede
 * salir de la carpeta de descargas. yt-dlp expande `$VAR` en las rutas.
 */
export function playlistFolderName(title: string): string {
  let name = "";
  const clean = title
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[/\\]/g, "-")
    .replace(/\$/g, "＄")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+/, "");
  // El límite del sistema de ficheros es en bytes, no en caracteres.
  for (const char of clean) {
    if (Buffer.byteLength(name + char) > 150) break;
    name += char;
  }
  return name.replace(/[.\s]+$/, "") || "Playlist";
}

/** Título legible desde la URL, para servicios que no lo dan en la lista. */
function titleFromUrl(url: string): string {
  try {
    const slug = new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? "";
    return decodeURIComponent(slug).replace(/[-_]+/g, " ").trim() || url;
  } catch {
    return url;
  }
}

/**
 * Nombre de archivo por defecto. El id evita que dos vídeos con el mismo título
 * se confundan (yt-dlp daría el segundo por descargado) y la altura distingue
 * calidades. Se recorta en bytes: el límite del sistema de ficheros es 255.
 */
const TITLE_TEMPLATE = "%(title).140B [%(id).40B]";

/**
 * El formato va en el nombre cuando hay conversión: si ya existiera un archivo
 * llamado como el origen (p. ej. el vídeo, al pedir su audio), yt-dlp lo
 * convertiría y BORRARÍA el original del usuario.
 */
function defaultTemplate(options: DownloadOptions): string {
  if (options.extractAudio) return `${TITLE_TEMPLATE} ${options.format}.%(ext)s`;
  const custom = options.customFormat ? " %(format_id).20B" : "";
  const container = options.format === "mp4" ? "" : ` ${options.format}`;
  return `${TITLE_TEMPLATE}%(height& {}p|)s${custom}${container}.%(ext)s`;
}

// ─── Adapter ───────────────────────────────────────────────────────────────

export class YtDlpAdapter extends EventEmitter {
  private activeProcesses: Map<string, ChildProcess> = new Map();
  /** Tareas canceladas: su carpeta temporal se borra al morir el proceso. */
  private discarded: Set<string> = new Set();
  private cookies: CookieOptions = {};
  private hasMutagen = true;

  // ─── Cookies ───────────────────────────────────────────────────────────

  /**
   * Configura las cookies usadas por todas las invocaciones de yt-dlp.
   * Vacío = sin cookies (comportamiento por defecto).
   */
  setCookieOptions(options: CookieOptions): void {
    this.cookies = {
      fromBrowser: options.fromBrowser?.trim() || undefined,
      file: options.file?.trim() || undefined,
    };
  }

  private cookieArgs(): string[] {
    if (this.cookies.file) return ["--cookies", this.cookies.file];
    if (this.cookies.fromBrowser) return ["--cookies-from-browser", this.cookies.fromBrowser];
    return [];
  }

  // ─── Extraer Información ───────────────────────────────────────────────

  /**
   * Extrae información completa de un media usando yt-dlp -J.
   */
  async extractInfo(url: string, options: InfoOptions = {}): Promise<MediaInfo> {
    if (!validateUrl(url)) {
      throw new Error(`Invalid or unsafe URL: ${url}`);
    }

    const limit = /[?&]list=RD/.test(url) ? MIX_LIMIT : PLAYLIST_LIMIT;
    const args = [
      "--no-warnings",
      "--no-progress",
      "--socket-timeout", String(SOCKET_TIMEOUT),
      // -J da un único JSON también con listas (--dump-json da uno por vídeo).
      "-J",
      "--flat-playlist",
      options.playlist ? "--yes-playlist" : "--no-playlist",
      "--playlist-items", `1:${limit}`,
      "--skip-download",
      ...this.cookieArgs(),
      url,
    ];

    const result = await this.execYtDlp(args, DEFAULT_TIMEOUT);
    const data = this.parseJsonOutput(result);

    return this.mapToMediaInfo(data, url, limit);
  }

  // ─── Iniciar Descarga ──────────────────────────────────────────────────

  /**
   * Inicia una descarga y emite eventos de progreso.
   * Retorna el ID del proceso para poder cancelarlo/pausarlo.
   */
  startDownload(task: DownloadTask): string {
    const { options } = task;
    // Fija por tarea: así los reintentos y el reinicio del demonio continúan el
    // .part, y al cancelar se borra sin rastrear la carpeta del usuario.
    const tempDirectory = this.tempDirectory(task);

    // Argumentos base
    const args: string[] = [
      "--no-warnings",
      "--newline",
      // Reanudar el .part existente si lo hay. Es lo que permite continuar una
      // descarga interrumpida (por ejemplo tras reiniciar el demonio) en vez
      // de empezarla de cero. yt-dlp ya lo hace por defecto; queda explícito.
      "--continue",
      // --print implica --quiet y en modo silencioso yt-dlp no imprime el
      // progreso: sin --progress la UI nunca recibe actualizaciones.
      "--progress",
      "--progress-template",
      // El prefijo antes del primer ":" es el TIPO de plantilla (no se imprime).
      // Por eso el literal "progress:" va dentro de la plantilla: es lo único
      // que permite distinguir el progreso del resto de líneas de stdout.
      // Solo _percent es calculado por yt-dlp; las métricas crudas no llevan "_".
      "download:progress:%(progress._percent)s|%(progress.speed)s|%(progress.eta)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s",
      "--print",
      "after_move:filepath:%(filepath)s",
      "--no-playlist",
      // yt-dlp ignora --paths si -o es absoluto: -o lleva solo el nombre.
      "--paths",
      `home:${resolve(options.outputPath)}`,
      "--paths",
      `temp:${tempDirectory}`,
      ...this.cookieArgs(),
      ...this.buildCommonArgs(options),
      options.url,
    ];

    const process = spawn(YT_DLP_BIN, args, {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: DOWNLOAD_TIMEOUT,
    });

    const taskId = task.id;
    this.activeProcesses.set(taskId, process);

    let stderrBuffer = "";
    let pendingLine = "";
    let filePath = "";
    let lastProgressAt = 0;

    // setEncoding evita romper caracteres UTF-8 partidos entre fragmentos.
    process.stdout?.setEncoding("utf8");
    process.stdout?.on("data", (text: string) => {

      // Los fragmentos no respetan los saltos de línea: solo procesar
      // líneas completas y guardar el resto para el siguiente fragmento.
      const lines = (pendingLine + text).split("\n");
      pendingLine = lines.pop() ?? "";

      for (const line of lines) {
        if (line.startsWith(FILEPATH_PREFIX)) {
          filePath = line.slice(FILEPATH_PREFIX.length).trim();
          continue;
        }
        if (line.startsWith(PROGRESS_PREFIX)) {
          const now = Date.now();
          if (now - lastProgressAt < PROGRESS_INTERVAL_MS) continue;
          lastProgressAt = now;
          const progress = this.parseProgressLine(line.slice(PROGRESS_PREFIX.length));
          if (progress) {
            this.emit("progress", { taskId, progress } as ProgressEvent);
          }
        }
      }
    });

    process.stderr?.on("data", (chunk: Buffer) => {
      stderrBuffer += chunk.toString();
    });

    // Si yt-dlp no llega a arrancar, Node emite "error" y después "close":
    // solo debe contar el primero o se gastarían dos reintentos.
    let spawnFailed = false;

    process.on("close", (exitCode) => {
      if (spawnFailed) return;
      this.activeProcesses.delete(taskId);
      // Si falló, se conserva: el reintento continúa el .part.
      if (this.discarded.delete(taskId) || exitCode === 0) {
        this.cleanupTemp(task);
      }

      // Última línea sin salto final
      if (pendingLine.startsWith(FILEPATH_PREFIX)) {
        filePath = pendingLine.slice(FILEPATH_PREFIX.length).trim();
      }

      if (exitCode === 0) {
        this.emit("completed", {
          taskId,
          filePath,
          fileSize: this.readFileSize(filePath),
        } as CompletionEvent);
      } else {
        const errorMsg = this.parseError(stderrBuffer, exitCode);
        this.emit("error", { taskId, error: errorMsg, exitCode } as ErrorEvent);
      }
    });

    process.on("error", (err) => {
      // También llega aquí un kill() fallido, con el proceso aún vivo.
      if (process.pid !== undefined) return;
      spawnFailed = true;
      this.activeProcesses.delete(taskId);
      this.discarded.delete(taskId);
      this.emit("error", { taskId, error: err.message, exitCode: null } as ErrorEvent);
    });

    return taskId;
  }

  // ─── Cancelar Descarga ─────────────────────────────────────────────────

  cancelDownload(taskId: string): boolean {
    const process = this.activeProcesses.get(taskId);
    if (!process) return false;

    this.discarded.add(taskId);
    // Un proceso detenido con SIGSTOP (pausa) no procesa SIGTERM:
    // hay que reanudarlo primero o quedaría vivo escribiendo el .part.
    process.kill("SIGCONT");
    process.kill("SIGTERM");
    setTimeout(() => {
      if (this.activeProcesses.has(taskId)) {
        process.kill("SIGKILL");
      }
    }, 3000);

    return true;
  }

  // ─── Pausar/Reanudar (via SIGSTOP/SIGCONT) ────────────────────────────

  pauseDownload(taskId: string): boolean {
    const process = this.activeProcesses.get(taskId);
    if (!process || !process.pid) return false;
    process.kill("SIGSTOP");
    return true;
  }

  resumeDownload(taskId: string): boolean {
    const process = this.activeProcesses.get(taskId);
    if (!process || !process.pid) return false;
    process.kill("SIGCONT");
    return true;
  }

  // ─── Obtener Formatos Disponibles ──────────────────────────────────────

  async getFormats(url: string): Promise<FormatInfo[]> {
    if (!validateUrl(url)) throw new Error("Invalid URL");

    const args = [
      "--no-warnings",
      "--no-progress",
      "--socket-timeout", String(SOCKET_TIMEOUT),
      "-J",
      "--no-playlist",
      "--skip-download",
      ...this.cookieArgs(),
      url,
    ];

    const result = await this.execYtDlp(args, DEFAULT_TIMEOUT);
    const data = this.parseJsonOutput(result);
    return (data.formats ?? []).map((f: any) => this.mapFormat(f));
  }

  // ─── Obtener Subtítulos ────────────────────────────────────────────────

  async getSubtitles(url: string): Promise<SubtitleInfo[]> {
    if (!validateUrl(url)) throw new Error("Invalid URL");

    const args = [
      "--no-warnings",
      "--no-progress",
      "--socket-timeout", String(SOCKET_TIMEOUT),
      "--list-subs",
      "--skip-download",
      "--no-download",
      ...this.cookieArgs(),
      url,
    ];

    try {
      const result = await this.execYtDlp(args, DEFAULT_TIMEOUT);
      return this.parseSubtitlesOutput(result);
    } catch {
      return [];
    }
  }

  // ─── Verificar Disponibilidad ──────────────────────────────────────────

  async checkAvailability(): Promise<boolean> {
    try {
      await this.execYtDlp(["--version"], 5000);
      return true;
    } catch {
      return false;
    }
  }

  async getVersion(): Promise<string> {
    try {
      return (await this.execYtDlp(["--version"], 5000)).trim();
    } catch {
      return "unknown";
    }
  }

  /**
   * Comprueba si yt-dlp dispone de mutagen, necesario para incrustar miniaturas
   * en FLAC/OPUS/OGG. Sin él, la descarga entera acabaría en error.
   */
  async detectMutagen(): Promise<boolean> {
    this.hasMutagen = await new Promise<boolean>((done) => {
      // Sin URL termina con error de uso, tras listar sus librerías en stderr.
      execFile(YT_DLP_BIN, ["-v"], { timeout: 10_000 }, (_err, _stdout, stderr) =>
        done(/^\[debug\] Optional libraries:.*\bmutagen\b/m.test(stderr))
      );
    });
    return this.hasMutagen;
  }

  // ─── Limpieza ──────────────────────────────────────────────────────────

  killAll(): void {
    const taskIds = [...this.activeProcesses.keys()];
    for (const id of taskIds) {
      const process = this.activeProcesses.get(id);
      if (!process) continue;

      // Reanudar antes de terminar: los procesos en pausa (SIGSTOP)
      // ignorarían SIGTERM y quedarían huérfanos.
      process.kill("SIGCONT");
      process.kill("SIGTERM");
      setTimeout(() => {
        if (this.activeProcesses.has(id)) {
          process.kill("SIGKILL");
        }
      }, 2000);
    }
  }

  get activeCount(): number {
    return this.activeProcesses.size;
  }

  // ─── Métodos Privados ──────────────────────────────────────────────────

  private tempDirectory(task: DownloadTask): string {
    return join(resolve(task.options.outputPath), `.mdc-tmp-${task.id}`);
  }

  /** Borra los archivos a medias de una tarea que ya no va a continuar. */
  cleanupTemp(task: DownloadTask): void {
    const tempDirectory = this.tempDirectory(task);
    try {
      rmSync(tempDirectory, { recursive: true, force: true });
    } catch (err) {
      console.error(`[YtDlpAdapter] No se pudo limpiar ${tempDirectory}:`, err);
    }
  }

  private execYtDlp(args: string[], timeout: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      const process = spawn(YT_DLP_BIN, args, {
        stdio: ["ignore", "pipe", "pipe"],
        timeout,
      });

      let stdout = "";
      let stderr = "";

      process.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });

      process.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });

      process.on("close", (exitCode, signal) => {
        if (exitCode === 0) {
          resolve(stdout);
          return;
        }
        // El timeout de spawn mata el proceso con SIGTERM: sin esto el
        // usuario vería un críptico "Exit code: null".
        if (signal === "SIGTERM" && Date.now() - startedAt >= timeout - 100) {
          reject(new Error(`yt-dlp no respondió en ${Math.round(timeout / 1000)}s (tiempo de espera agotado)`));
          return;
        }
        reject(new Error(this.parseError(stderr, exitCode)));
      });

      process.on("error", (err) => {
        reject(new Error(`Failed to spawn yt-dlp: ${err.message}`));
      });
    });
  }

  /**
   * Parsea el JSON de yt-dlp con un mensaje entendible cuando no hay salida.
   */
  private parseJsonOutput(raw: string): any {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new Error("yt-dlp no devolvió información del enlace (¿no disponible, privado o bloqueado por el servicio?)");
    }

    const jsonStart = trimmed.indexOf("{");
    if (jsonStart < 0) {
      throw new Error("Respuesta inesperada de yt-dlp al analizar el enlace");
    }

    try {
      return JSON.parse(trimmed.slice(jsonStart));
    } catch {
      throw new Error("Respuesta inesperada de yt-dlp al analizar el enlace");
    }
  }

  /**
   * Tamaño real del archivo descargado.
   *
   * Antes se emitía siempre `fileSize: 0` con el comentario "se actualizará
   * después", pero nadie lo actualizaba y el historial acababa usando el
   * total estimado del progreso. Con un path válido, este es el dato exacto.
   */
  private readFileSize(filePath: string): number {
    if (!filePath) return 0;
    try {
      return statSync(filePath).size;
    } catch {
      return 0;
    }
  }

  buildCommonArgs(options: DownloadOptions): string[] {
    const args: string[] = [];
    const { format } = options;

    args.push("-o", options.filename || (options.filenamePrefix ?? "") + defaultTemplate(options));

    if (options.extractAudio) {
      // yt-dlp llama "vorbis" al audio de los .ogg
      args.push("-x", "--audio-format", format === "ogg" ? "vorbis" : format);
      if (options.audioQuality) args.push("--audio-quality", options.audioQuality);
    } else {
      args.push("-f", options.customFormat || this.resolveFormat(options.quality, format));
      args.push(...this.containerArgs(format));
    }

    if (options.downloadSubtitles) {
      args.push("--write-subs", "--sub-langs", (options.subtitleLanguages ?? ["en"]).join(","));
      if (options.embedMetadata && !options.extractAudio && format !== "avi") args.push("--embed-subs");
    }
    if (options.downloadThumbnail) args.push("--write-thumbnail");
    if (options.embedThumbnail && this.canEmbedThumbnail(options)) args.push("--embed-thumbnail");
    if (options.embedMetadata) args.push("--embed-metadata");
    if (options.speedLimit && options.speedLimit > 0) args.push("--limit-rate", `${options.speedLimit}K`);
    if (options.concurrentConnections && options.concurrentConnections > 1) {
      args.push("--concurrent-fragments", String(options.concurrentConnections));
    }

    return args;
  }

  /** Pedir una miniatura en un formato que no la admite hace fallar la descarga. */
  private canEmbedThumbnail(options: DownloadOptions): boolean {
    if (!options.extractAudio) return !["webm", "avi"].includes(options.format);
    if (options.format === "wav") return false;
    return this.hasMutagen || !["flac", "opus", "ogg"].includes(options.format);
  }

  /**
   * Contenedor final. MP4/MKV/MOV solo cambian el envoltorio; WebM y AVI no
   * admiten cualquier códec, así que se recodifica si el origen no encaja.
   */
  private containerArgs(format: string): string[] {
    switch (format) {
      case "webm":
        return ["--merge-output-format", "webm/mkv", "--recode-video", "webm"];
      case "avi":
        return ["--merge-output-format", "mkv", "--recode-video", "avi"];
      case "mkv":
      case "mov":
        return ["--merge-output-format", format, "--remux-video", format];
      default:
        return ["--merge-output-format", "mp4", "--remux-video", "mp4"];
    }
  }

  private resolveFormat(quality: string, format: string): string {
    // "auto" y "custom" sin formato escrito no limitan la altura.
    const height = /^(\d+)p$/.exec(quality)?.[1];
    const h = height ? `[height<=${height}]` : "";
    const any = `bestvideo${h}+bestaudio/best${h}`;

    if (format === "mkv") return any;
    if (format === "webm") {
      return `bestvideo${h}[ext=webm]+bestaudio[ext=webm]/best${h}[ext=webm]/${any}`;
    }
    return `bestvideo${h}[ext=mp4]+bestaudio[ext=m4a]/best${h}[ext=mp4]/${any}`;
  }

  private parseProgressLine(line: string): DownloadProgress | null {
    const fields = line.split("|");
    if (fields.length !== 6) return null;
    // yt-dlp usa NA cuando todavía no conoce la velocidad, el total o la ETA.
    const [reported, speed, eta, downloadedBytes, total, estimate] = fields.map(
      value => Number(value) || 0
    );
    const totalBytes = total || estimate;
    const percent = reported || (totalBytes ? 100 * downloadedBytes / totalBytes : 0);
    return {
      percent: Math.min(100, Math.max(0, percent)),
      speed,
      eta,
      downloadedBytes,
      totalBytes,
      speedFormatted: speed ? `${this.formatBytes(speed)}/s` : "",
      etaFormatted: this.formatEta(eta),
      downloadedFormatted: this.formatBytes(downloadedBytes),
      totalFormatted: this.formatBytes(totalBytes),
    };
  }

  private parseSubtitlesOutput(output: string): SubtitleInfo[] {
    const subtitles: SubtitleInfo[] = [];
    const lines = output.split("\n");
    let parsingSubtitles = false;

    for (const line of lines) {
      if (line.includes("Available subtitles")) {
        parsingSubtitles = true;
        continue;
      }
      if (parsingSubtitles && line.trim() && line.includes("---")) {
        parsingSubtitles = false;
        continue;
      }
      if (parsingSubtitles && line.trim()) {
        const match = line.trim().match(/^(\w+)\s+(vtt|srt|ass|txt)/);
        if (match) {
          subtitles.push({
            language: match[1],
            extension: match[2],
            isAutoGenerated: match[1].endsWith("-orig") || false,
          });
        }
      }
    }

    return subtitles;
  }

  /**
   * Elementos descargables de una lista. `undefined` si no tienen URL propia
   * (publicaciones con varios vídeos): solo se pueden bajar en bloque.
   */
  private mapEntries(flat: any[]): PlaylistEntry[] | undefined {
    const entries = flat
      .map((e, i): PlaylistEntry => ({
        index: i + 1,
        url: e._type === "url" || e._type === "url_transparent" ? e.url ?? "" : "",
        title: e.title || titleFromUrl(e.url ?? ""),
        duration: Math.round(e.duration ?? 0),
        thumbnail: e.thumbnail || e.thumbnails?.at(-1)?.url || "",
      }))
      // Una lista dentro de otra no es un elemento descargable como archivo.
      .filter((entry, i) => !LIST_EXTRACTOR.test(flat[i].ie_key ?? "") && !UNAVAILABLE_TITLE.test(entry.title));

    const usable = entries.length > 0 && entries.every((entry) => validateUrl(entry.url));
    return usable ? entries : undefined;
  }

  mapToMediaInfo(data: any, url: string, limit = PLAYLIST_LIMIT): MediaInfo {
    if (data._type === "playlist") {
      // Un canal es una lista de listas (Vídeos, Shorts, Directos).
      const flatten = (list: any[]): any[] =>
        list.flatMap((e) => (e?._type === "playlist" ? flatten(e.entries ?? []) : e ? [e] : []));
      const all = flatten(data.entries ?? []);
      const nested = all.length !== (data.entries ?? []).length;
      const flat = all.slice(0, limit);
      const first = flat[0];
      if (!first) throw new Error("La lista está vacía o no es accesible");
      // Una publicación con un solo vídeo llega envuelta como lista.
      if (data.playlist_count === 1 && first.formats) return this.mapToMediaInfo(first, url);
      return {
        url,
        provider: (data.extractor_key ?? "").toLowerCase().replace(LIST_EXTRACTOR, "") || "unknown",
        title: data.title || first.title || "Unknown Title",
        author: data.uploader || data.channel || first.uploader || "",
        duration: 0,
        thumbnail: first.thumbnail || first.thumbnails?.at(-1)?.url || data.thumbnails?.at(-1)?.url || "",
        webpageUrl: data.webpage_url || url,
        isPlaylist: true,
        // En un canal cuenta las pestañas, no los vídeos.
        playlistCount: (nested ? undefined : data.playlist_count) ?? undefined,
        entries: this.mapEntries(flat),
        entriesTruncated: flat.length === limit && (nested || data.playlist_count !== limit),
        formats: [],
        subtitles: [],
      };
    }

    return {
      url,
      provider: data.extractor_key?.toLowerCase() || "unknown",
      title: data.title || "Unknown Title",
      author: data.uploader || data.creator || data.channel || "Unknown",
      duration: data.duration || 0,
      thumbnail: data.thumbnail || "",
      webpageUrl: data.webpage_url || url,
      description: data.description,
      uploadDate: data.upload_date,
      viewCount: data.view_count,
      likeCount: data.like_count,
      isLive: data.is_live || false,
      formats: (data.formats ?? []).map((f: any) => this.mapFormat(f)),
      subtitles: this.mapSubtitles(data.subtitles ?? {}),
      chapters: data.chapters?.map((c: any) => ({
        title: c.title,
        startTime: c.start_time,
        endTime: c.end_time,
      })),
    };
  }

  private mapFormat(f: any): FormatInfo {
    return {
      formatId: f.format_id || "unknown",
      extension: f.ext || "unknown",
      resolution: f.resolution,
      width: f.width,
      height: f.height,
      filesize: f.filesize || 0,
      filesizeApprox: f.filesize_approx || 0,
      bitrate: f.bitrate || 0,
      audioBitrate: f.abr,
      videoBitrate: f.vbr,
      hasVideo: f.vcodec !== "none" && !!f.vcodec,
      hasAudio: f.acodec !== "none" && !!f.acodec,
      fps: f.fps,
      codec: f.vcodec,
      audioCodec: f.acodec,
      formatNote: f.format_note,
    };
  }

  private mapSubtitles(subtitles: Record<string, any[]>): SubtitleInfo[] {
    const result: SubtitleInfo[] = [];
    for (const [lang, subs] of Object.entries(subtitles)) {
      if (Array.isArray(subs) && subs.length > 0) {
        result.push({
          language: lang,
          extension: subs[0].ext || "vtt",
          isAutoGenerated: lang.includes("-orig"),
          url: subs[0].url,
        });
      }
    }
    return result;
  }

  private parseError(stderr: string, exitCode: number | null): string {
    const lines = stderr
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);

    // yt-dlp imprime el motivo real en la línea "ERROR: ..."; el resto
    // (avisos, trazas) solo añade ruido al mensaje que ve el usuario.
    const errorLine = lines.find((l) => l.includes("ERROR:"));
    if (errorLine) {
      return errorLine.replace(/^ERROR:\s*/, "");
    }

    return lines[lines.length - 1] ?? `Exit code: ${exitCode}`;
  }

  private formatEta(seconds: number): string {
    if (seconds <= 0) return "—";
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    if (h > 0) return `${h}h ${m}m ${s}s`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  }

  private formatBytes(bytes: number): string {
    if (bytes === 0) return "—";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex++;
    }
    return `${value.toFixed(1)} ${units[unitIndex]}`;
  }
}
