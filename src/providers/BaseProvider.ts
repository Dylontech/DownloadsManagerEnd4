// ============================================================================
// BaseProvider — Clase base para todos los providers
// ============================================================================

import type { IProvider } from "./IProvider.js";
import type { ProviderInfo, MediaInfo, DownloadOptions } from "../types/index.js";

/**
 * Los providers concretos aportan:
 * - `match()`: detección de URLs
 * - `info`: metadatos y capacidades del provider
 * - `getInfo()`: extracción de información
 */
export abstract class BaseProvider implements IProvider {
  abstract readonly info: ProviderInfo;

  abstract match(url: string): boolean;

  abstract getInfo(url: string, options?: Partial<DownloadOptions>): Promise<MediaInfo>;
}
