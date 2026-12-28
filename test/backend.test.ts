import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { YtDlpAdapter, playlistFolderName } from "../src/adapters/YtDlpAdapter.js";
import { DownloadManager } from "../src/core/DownloadManager.js";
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
  resumeDownload(id: string) { return this.running.has(id); }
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

test("los enlaces se detectan por dominio", () => {
  const providers = createAllProviders(new YtDlpAdapter());
  const detect = (url: string) => providers.find((p) => p.match(url))?.info.name;
  for (const [url, name] of [
    ["https://www.youtube.com/c/Nombre", "youtube"], ["https://www.youtube.com/@ñandu", "youtube"],
    ["https://www.youtube.com/playlist?app=desktop&list=x", "youtube"], ["https://music.youtube.com/watch?v=a", "youtube"],
    ["https://vm.tiktok.com/a", "tiktok"], ["https://clips.twitch.tv/a", "twitch"], ["https://a.bandcamp.com/", "bandcamp"],
    ["https://X.com/a/status/1", "twitter"], ["https://netflix.com/a/status/1", undefined],
    ["https://example.org/?u=youtube.com/watch?v=a", undefined], ["https://youtube.com.example.org/watch?v=a", undefined],
    ["youtube", undefined],
  ] as const) assert.equal(detect(url), name, url);
});

test("una descarga en pausa sigue en pausa tras reiniciar y se puede reanudar", () => {
  const { adapter, queue } = setup();
  const paused = { ...task("a"), status: TaskStatus.Paused, progress: { percent: 40 } } as DownloadTask;
  queue.restore([paused, { ...task("b"), status: TaskStatus.Running }]);
  assert.deepEqual(adapter.started, ["b"]);
  assert.equal(queue.getTask("a")?.status, TaskStatus.Paused);
  assert.equal(queue.getTask("a")?.progress.percent, 40);
  assert.ok(queue.resume("a"));
  assert.equal(queue.getTask("a")?.status, TaskStatus.Queued);
  adapter.emit("completed", { taskId: "b", filePath: "", fileSize: 0 });
  assert.deepEqual(adapter.started, ["b", "a"]);
});

test("queue.drained avisa cuando no queda nada pendiente", () => {
  const { adapter, queue } = setup();
  let drained = 0;
  queue.on("queue.drained", () => drained++);
  queue.enqueue(task("a"));
  queue.enqueue(task("b"));
  queue.pause("a");
  adapter.emit("completed", { taskId: "b", filePath: "", fileSize: 0 });
  assert.equal(drained, 0);
  queue.resume("a");
  adapter.emit("completed", { taskId: "a", filePath: "", fileSize: 0 });
  assert.equal(drained, 1);
});

test("pausar y cancelar alcanzan a los procesos hijos de yt-dlp", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mdc-test-"));
  const pidFile = join(dir, "pid");
  // Doble de yt-dlp que lanza un hijo, como hace con ffmpeg.
  writeFileSync(join(dir, "yt-dlp"), `#!/bin/sh\nsleep 30 >/dev/null 2>&1 &\necho $! > "${pidFile}.tmp"; mv "${pidFile}.tmp" "${pidFile}"\nwait\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${dir}:${path}`;
  const adapter = new YtDlpAdapter();
  adapter.on("error", () => {});
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(ok());
  };
  try {
    adapter.startDownload(task("a", { outputPath: dir }));
    await until(() => existsSync(pidFile));
    const pid = readFileSync(pidFile, "utf8").trim();
    const state = () => {
      try { return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1][0]; } catch { return "gone"; }
    };
    assert.ok(adapter.pauseDownload("a"));
    await until(() => state() === "T");
    assert.ok(adapter.resumeDownload("a"));
    await until(() => state() === "S");
    assert.ok(adapter.cancelDownload("a"));
    await until(() => ["gone", "Z"].includes(state()));
  } finally {
    adapter.killAll();
    process.env.PATH = path;
    rmSync(dir, { recursive: true });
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

const video = (n: number, extra = {}) =>
  ({ _type: "url", ie_key: "Youtube", url: `https://www.youtube.com/watch?v=v${n}`, title: `V${n}`, duration: 10.4, ...extra });
const list = (entries: object[], extra = {}) =>
  new YtDlpAdapter().mapToMediaInfo({ _type: "playlist", extractor_key: "YoutubeTab", title: "L", entries, ...extra }, "https://x.com/");

test("los elementos de una lista conservan su posición", () => {
  const info = list([video(1), video(2, { title: "[Private video]" }), video(3)], { playlist_count: 3 });
  assert.equal(info.provider, "youtube");
  assert.equal(info.playlistCount, 3);
  assert.deepEqual(info.entries?.map((e) => [e.index, e.title, e.duration]), [[1, "V1", 10], [3, "V3", 10]]);
});

test("un canal se aplana y una lista larga se recorta", () => {
  const tab = (...entries: object[]) => ({ _type: "playlist", entries });
  const channel = list([tab(video(1), video(2)), tab(video(3))], { playlist_count: 2 });
  assert.deepEqual(channel.entries?.map((e) => e.index), [1, 2, 3]);
  assert.equal(channel.playlistCount, undefined);
  assert.equal(channel.entriesTruncated, false);
  const many = Array.from({ length: 500 }, (_, i) => video(i));
  assert.equal(list(many, { playlist_count: 500 }).entriesTruncated, false);
  assert.equal(list(many, { playlist_count: 900 }).entriesTruncated, true);
});

test("listas sin títulos, sin enlaces propios o con otras listas dentro", () => {
  const set = list([{ _type: "url_transparent", ie_key: "Soundcloud", url: "https://soundcloud.com/a/world-on-fire" }]);
  assert.equal(set.entries?.[0].title, "world on fire");
  const post = list([{ id: "a", formats: [{}] }, { id: "b", formats: [{}] }], { playlist_count: 2 });
  assert.equal(post.isPlaylist, true);
  assert.equal(post.entries, undefined);
  assert.equal(list([video(1, { ie_key: "YoutubeTab" })]).entries, undefined);
});

test("la carpeta de una lista no sale de la de descargas", () => {
  assert.equal(playlistFolderName("Mi lista 🎵"), "Mi lista 🎵");
  assert.equal(playlistFolderName("../../etc"), "-..-etc");
  assert.equal(playlistFolderName("a/b\nc $HOME."), "a-b c ＄HOME");
  for (const empty of ["", "..", " . "]) assert.equal(playlistFolderName(empty), "Playlist");
  const long = playlistFolderName("🎵".repeat(200));
  assert.ok(Buffer.byteLength(long) <= 150);
  assert.ok(!long.includes("\ufffd"));
});

const setupPlaylist = () => {
  const manager = new DownloadManager();
  const adapter = new FakeAdapter();
  manager.providerManager.registerAll(createAllProviders(new YtDlpAdapter()));
  Object.assign(manager, { downloadQueue: new DownloadQueue(adapter as unknown as YtDlpAdapter, 2) });
  const items = (...positions: number[]) => positions.map((index) =>
    ({ index, url: `https://youtu.be/v${index}`, title: `V${index}`, duration: 0, thumbnail: "" }));
  return { manager, adapter, items };
};

test("cada elemento de la lista es una tarea numerada en su carpeta", () => {
  const { manager, items } = setupPlaylist();
  manager.startPlaylist(options(), "A/B", items(2, 5), 12);
  const tasks = manager.listTasks();
  assert.deepEqual(tasks.map((t) => t.options.filenamePrefix), ["02 - ", "05 - "]);
  assert.ok(tasks.every((t) => t.options.outputPath === "/tmp/x/A-B"));
  assert.match(new YtDlpAdapter().buildCommonArgs(tasks[0].options)[1], /^02 - %\(title\)/);
  manager.startPlaylist(options(), "C", items(7), 120);
  assert.equal(manager.listTasks()[2].options.filenamePrefix, "007 - ");
  const bad = [...items(1), { ...items(2)[0], url: "http://127.0.0.1/" }];
  assert.throws(() => manager.startPlaylist(options(), "D", bad, 2));
  assert.equal(manager.listTasks().length, 3);
});

test("un elemento fallido no afecta al resto de la lista", () => {
  const { manager, adapter, items } = setupPlaylist();
  const { playlistId, taskIds: [a, b, c] } = manager.startPlaylist(options(), "L", items(1, 2, 3), 3);
  adapter.fail(a, "Private video");
  adapter.emit("completed", { taskId: b, filePath: "", fileSize: 0 });
  assert.deepEqual(manager.playlistSummary(playlistId), { pending: 1, completed: 1, failed: 1 });
  adapter.emit("completed", { taskId: c, filePath: "", fileSize: 0 });
  assert.deepEqual(manager.playlistSummary(playlistId), { pending: 0, completed: 2, failed: 1 });
});

test("cancelar una lista no arranca las que esperan ni toca otras", () => {
  const { manager, adapter, items } = setupPlaylist();
  const first = manager.startPlaylist(options(), "L", items(1, 2, 3, 4), 4);
  const other = manager.startPlaylist(options(), "M", items(1), 1);
  assert.equal(manager.cancelPlaylist(first.playlistId), 4);
  assert.deepEqual(adapter.started, [...first.taskIds.slice(0, 2), other.taskIds[0]]);
  assert.equal(manager.getTask(other.taskIds[0])?.status, TaskStatus.Running);
});

const setupHistory = () => {
  const dir = mkdtempSync(join(tmpdir(), "mdc-test-"));
  const db = new AppDatabase(join(dir, "data.db"));
  return { dir, db, history: new HistoryService(new HistoryRepository(db)), end: () => { db.close(); rmSync(dir, { recursive: true }); } };
};
const done = (id: string, extra: Partial<DownloadTask> = {}) =>
  ({ ...task(id), status: TaskStatus.Completed, filePath: `/x/${id}.mp4`, ...extra }) as DownloadTask;

test("volver a descargar actualiza la entrada en vez de duplicarla", () => {
  const { history, end } = setupHistory();
  const id = history.recordDownload(done("a", { playlist: { id: "p", title: "Lista", index: 1, total: 2 } }));
  history.toggleFavorite(id);
  // Con otro nombre de archivo, como si hubiera cambiado el título.
  assert.equal(history.recordDownload(done("b", { historyId: id })), id);
  // El mismo archivo pedido de nuevo como descarga normal.
  assert.equal(history.recordDownload(done("c", { filePath: "/x/b.mp4" })), id);
  const [entry, ...rest] = history.listRecent();
  assert.equal(rest.length, 0);
  assert.equal(entry.filePath, "/x/b.mp4");
  assert.equal(entry.playlistTitle, "Lista");
  assert.ok(entry.isFavorite);
  // Si se borró la entrada mientras tanto, se crea otra.
  history.deleteEntry(id);
  history.recordDownload(done("d", { historyId: id }));
  assert.equal(history.count(), 1);
  // Sin ruta conocida no hay con qué emparejar.
  history.recordDownload(done("e", { filePath: "" }));
  history.recordDownload(done("f", { filePath: "" }));
  assert.equal(history.count(), 3);
  end();
});

test("la búsqueda trata % y _ como texto y respeta el límite", () => {
  const { history, end } = setupHistory();
  const titled = (id: string, title: string) => history.recordDownload(done(id, { mediaInfo: { title } as DownloadTask["mediaInfo"] }));
  titled("a", "100% real");
  titled("b", "100 cosas");
  titled("c", "a_b");
  titled("d", "acb");
  assert.deepEqual(history.search("100%").map((e) => e.title), ["100% real"]);
  assert.deepEqual(history.search("a_b").map((e) => e.title), ["a_b"]);
  assert.equal(history.search("youtu").length, 4);
  assert.equal(history.search("youtu", 3).length, 3);
  end();
});

test("volver a descargar usa las opciones guardadas y no se encola dos veces", () => {
  const { history, end } = setupHistory();
  const { manager, adapter } = setupPlaylist();
  const id = history.recordDownload(done("a", { options: options({ filenamePrefix: "02 - " }) }));
  const found = history.getForRedownload(id)!;
  assert.equal(found.options?.filenamePrefix, "02 - ");
  const first = manager.redownload(found.entry, found.options!);
  assert.equal(manager.redownload(found.entry, found.options!), first);
  assert.ok(manager.redownloading().has(id));
  adapter.emit("completed", { taskId: first.id, filePath: "", fileSize: 0 });
  assert.equal(manager.redownloading().size, 0);
  assert.equal(history.getForRedownload(999), undefined);
  end();
});

test("la migración v3 reconoce las listas ya descargadas", () => {
  const { dir, db, end } = setupHistory();
  const base = join(dir, "Descargas");
  db.raw.exec("ALTER TABLE history DROP COLUMN playlist_title; ALTER TABLE history DROP COLUMN options_json; DELETE FROM schema_version WHERE version = 3");
  db.execute("UPDATE config SET value = @base WHERE key = 'default_download_path'", { base });
  const paths = [`${base}/Mi lista/01 - a.mp4`, `${base}/10 - suelto.mp4`, `${base}/Mi lista/otro.mp4`, ""];
  paths.forEach((path, i) => db.execute(
    "INSERT INTO history (task_id, url, provider, file_path, created_at) VALUES (@i, 'u', 'p', @path, @n)", { i: String(i), path, n: i }));
  const migrated = new AppDatabase(join(dir, "data.db"));
  const titles = migrated.queryAll<{ t: string | null }>("SELECT playlist_title t FROM history ORDER BY id").map((r) => r.t);
  assert.deepEqual(titles, ["Mi lista", null, null, null]);
  migrated.close();
  end();
});
