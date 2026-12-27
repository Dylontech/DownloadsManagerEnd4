import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { YtDlpAdapter } from "../src/adapters/YtDlpAdapter.js";
import { DownloadQueue } from "../src/core/DownloadQueue.js";
import { AppDatabase } from "../src/db/Database.js";
import { HistoryRepository } from "../src/db/HistoryRepository.js";
import { createAllProviders } from "../src/providers/index.js";
import { HistoryService } from "../src/services/HistoryService.js";
import { TaskStatus, type DownloadTask } from "../src/types/index.js";
import { validateUrl } from "../src/utils/UrlValidator.js";

/** Doble del adaptador: registra las llamadas y no lanza procesos. */
class FakeAdapter extends EventEmitter {
  started: string[] = [];
  cancelled: string[] = [];
  cleaned: string[] = [];
  running = new Set<string>();
  startDownload(t: DownloadTask) { this.started.push(t.id); this.running.add(t.id); }
  cancelDownload(id: string) { this.cancelled.push(id); return this.running.delete(id); }
  cleanupTemp(t: DownloadTask) { this.cleaned.push(t.id); }
  pauseDownload() { return true; }
  resumeDownload() { return true; }
  killAll() {}
  fail(taskId: string, error: string, exitCode = 1) {
    this.running.delete(taskId);
    this.emit("error", { taskId, error, exitCode });
  }
}

const options = (extra = {}) => ({
  url: "https://youtu.be/x", format: "mp4", quality: "auto", outputPath: "/tmp/x", extractAudio: false,
  downloadSubtitles: false, subtitleLanguages: ["es"], downloadThumbnail: false,
  embedThumbnail: true, embedMetadata: true, ...extra,
}) as DownloadTask["options"];

const task = (id: string, opts = {}) => ({
  id, options: options(opts), status: TaskStatus.Queued, progress: {}, retries: 0, maxRetries: 5, createdAt: 1,
}) as unknown as DownloadTask;

const setup = (max = 1) => {
  const adapter = new FakeAdapter();
  return { adapter, queue: new DownloadQueue(adapter as unknown as YtDlpAdapter, max) };
};

test("el reintento espera y no bloquea la cola", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { adapter, queue } = setup();
  queue.enqueue(task("a"));
  queue.enqueue(task("b"));
  adapter.fail("a", "sin red");
  assert.deepEqual(adapter.started, ["a", "b"]);
  adapter.emit("completed", { taskId: "b", filePath: "", fileSize: 0 });
  t.mock.timers.tick(4_999);
  assert.equal(adapter.started.length, 2);
  t.mock.timers.tick(1);
  assert.deepEqual(adapter.started, ["a", "b", "a"]);
});

test("un error permanente falla sin reintentar y limpia lo descargado", () => {
  const { adapter, queue } = setup();
  queue.enqueue(task("a"));
  adapter.fail("a", "Private video");
  assert.equal(queue.getTask("a")?.status, TaskStatus.Failed);
  assert.deepEqual(adapter.cleaned, ["a"]);
});

test("cancelar durante la espera no revive la descarga", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { adapter, queue } = setup();
  queue.enqueue(task("a"));
  adapter.fail("a", "sin red");
  assert.ok(queue.cancel("a"));
  t.mock.timers.tick(200_000);
  assert.deepEqual(adapter.started, ["a"]);
  assert.deepEqual(adapter.cleaned, ["a"]);
});

test("una descarga en pausa cede su hueco y se puede cancelar", () => {
  const { adapter, queue } = setup();
  queue.enqueue(task("a"));
  queue.enqueue(task("b"));
  assert.ok(queue.pause("a"));
  assert.equal(queue.getTask("b")?.status, TaskStatus.Running);
  assert.ok(queue.cancel("a"));
  assert.deepEqual(adapter.cancelled, ["a"]);
});

test("reanudar no lanza más descargas de las permitidas", () => {
  const { adapter, queue } = setup();
  for (const id of ["a", "b", "c"]) queue.enqueue(task(id));
  queue.pause("a");
  queue.resume("a");
  adapter.emit("completed", { taskId: "b", filePath: "", fileSize: 0 });
  assert.deepEqual(adapter.started, ["a", "b"]);
  adapter.emit("completed", { taskId: "a", filePath: "", fileSize: 0 });
  assert.deepEqual(adapter.started, ["a", "b", "c"]);
});

test("argumentos de formato", () => {
  const y = new YtDlpAdapter();
  const args = (o: object) => y.buildCommonArgs(options(o)).join(" ");
  assert.match(args({ extractAudio: true, format: "ogg" }), /--audio-format vorbis/);
  assert.doesNotMatch(args({ extractAudio: true, format: "wav" }), /embed-thumbnail/);
  assert.match(args({ extractAudio: true, format: "mp3" }), /embed-thumbnail/);
  assert.doesNotMatch(args({ format: "webm" }), /embed-thumbnail/);
  assert.match(args({ format: "mkv" }), /--remux-video mkv/);
  assert.match(args({ quality: "720p" }), /height<=720/);
  assert.match(args({ quality: "custom" }), /-f bestvideo/);
  assert.match(args({ quality: "custom", customFormat: "137" }), /-f 137 /);
});

test("cada formato usa un nombre base distinto", () => {
  const y = new YtDlpAdapter();
  const name = (o: object) => y.buildCommonArgs(options(o))[1];
  const names = [
    ...["mp4", "mkv", "webm", "avi", "mov"].map((format) => name({ format })),
    ...["mp3", "aac", "opus"].map((format) => name({ format, extractAudio: true })),
    name({ customFormat: "137" }),
  ];
  assert.equal(new Set(names).size, names.length);
});

test("cleanupTemp borra solo la carpeta de la tarea", () => {
  const dir = mkdtempSync(join(tmpdir(), "mdc-test-"));
  mkdirSync(join(dir, ".mdc-tmp-a"));
  mkdirSync(join(dir, ".mdc-tmp-b"));
  new YtDlpAdapter().cleanupTemp(task("a", { outputPath: dir }));
  assert.ok(!existsSync(join(dir, ".mdc-tmp-a")));
  assert.ok(existsSync(join(dir, ".mdc-tmp-b")));
  rmSync(dir, { recursive: true });
});

test("detección de enlaces de YouTube", () => {
  const providers = createAllProviders(new YtDlpAdapter());
  for (const path of ["live/abc", "watch?v=abc", "watch?app=desktop&v=abc", "shorts/abc", "playlist?list=x"]) {
    const url = `https://www.youtube.com/${path}`;
    assert.equal(providers.find((p) => p.match(url))?.info.name, "youtube", url);
  }
});

test("se rechazan direcciones locales y privadas", () => {
  for (const host of ["localhost", "127.0.0.2", "10.1.1.1", "172.20.0.1", "169.254.169.254", "0.0.0.0",
    "[::1]", "[fe80::1]", "[fd00::1]", "[::ffff:127.0.0.1]", "2130706433"]) {
    assert.equal(validateUrl(`http://${host}/`), false, host);
  }
  for (const host of ["youtube.com", "8.8.8.8", "172.32.0.1", "[2606:4700::1111]"]) {
    assert.equal(validateUrl(`https://${host}/`), true, host);
  }
});

test("un fallo al persistir no detiene la cola", (t) => {
  t.mock.method(console, "error", () => {});
  const adapter = new FakeAdapter();
  const broken = () => { throw new Error("disk full"); };
  const queue = new DownloadQueue(adapter as unknown as YtDlpAdapter, 1, { upsert: broken, remove: broken });
  queue.enqueue(task("a"));
  queue.enqueue(task("b"));
  adapter.emit("completed", { taskId: "a", filePath: "", fileSize: 0 });
  assert.deepEqual(adapter.started, ["a", "b"]);
});

test("el historial detecta los archivos que ya no están en el disco", () => {
  const dir = mkdtempSync(join(tmpdir(), "mdc-test-"));
  const db = new AppDatabase(join(dir, "data.db"));
  const history = new HistoryService(new HistoryRepository(db));
  const filePath = join(dir, "vídeo ＂raro＂ 100%.mp4");
  writeFileSync(filePath, "x");
  history.recordDownload({ ...task("a"), status: TaskStatus.Completed, filePath });
  const [{ id }] = history.listRecent();
  history.toggleFavorite(id);
  const states = () => [history.listRecent(), history.listFavorites(), history.search("youtu")]
    .map((entries) => entries[0].fileExists);

  assert.deepEqual(states(), [true, true, true]);
  rmSync(filePath);
  assert.deepEqual(states(), [false, false, false]);
  writeFileSync(filePath, "x");
  assert.deepEqual(states(), [true, true, true]);

  db.close();
  rmSync(dir, { recursive: true });
});
