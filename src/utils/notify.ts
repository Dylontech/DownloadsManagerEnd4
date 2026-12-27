// ============================================================================
// notify — Notificaciones de escritorio
// ============================================================================

import { spawn } from "node:child_process";

/**
 * Lanza una notificación con notify-send. Sale del demonio y no de la interfaz
 * para que llegue aunque no haya ningún panel abierto. Si notify-send no
 * existe se ignora: no es motivo para afectar a la descarga.
 */
export function notify(summary: string, body: string, urgency: "normal" | "critical" = "normal"): void {
  // El cuerpo admite marcado: escapar lo que venga del título o del error.
  const safeBody = body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const child = spawn(
    "notify-send",
    ["--app-name=Media Download Center", "--icon=folder-download", `--urgency=${urgency}`, "--", summary, safeBody],
    { stdio: "ignore" }
  );
  child.on("error", () => {});
}
