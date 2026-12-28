// ============================================================================
// BaseProvider — Clase base para todos los providers
// ============================================================================

import type { IProvider } from "./IProvider.js";
import type { ProviderInfo, MediaInfo, InfoOptions } from "../types/index.js";

/**
 * Los providers concretos aportan:
 * - `info`: metadatos, dominios y capacidades del provider
 * - `getInfo()`: extracción de información
 */
export abstract class BaseProvider implements IProvider {
  abstract readonly info: ProviderInfo;

  /**
   * Solo cuenta el dominio (con sus subdominios). Qué rutas se pueden descargar
   * lo decide yt-dlp, que las conoce mejor y da un error concreto.
   */
  match(url: string): boolean {
    let host: string;
    try {
      host = new URL(url).hostname.replace(/\.$/, "");
    } catch {
      return false;
    }
    return this.info.domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  }

  abstract getInfo(url: string, options?: InfoOptions): Promise<MediaInfo>;
}
