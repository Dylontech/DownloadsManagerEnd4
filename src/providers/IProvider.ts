// ============================================================================
// Interfaz Abstracta de Provider
// ============================================================================

import type { ProviderInfo, MediaInfo, DownloadOptions } from "../types/index.js";

/**
 * Interfaz que todo provider debe implementar.
 * Cada provider es responsable de:
 * 1. Detectar si una URL le pertenece (match)
 * 2. Extraer información del media (getInfo)
 *
 * Los argumentos de yt-dlp los construye únicamente YtDlpAdapter.
 */
export interface IProvider {
  /** Información estática del proveedor */
  readonly info: ProviderInfo;

  /**
   * Determina si la URL dada pertenece a este provider.
   * Debe usar el patrones de URL específicos del servicio.
   */
  match(url: string): boolean;

  /**
   * Extrae información detallada del media desde la URL.
   * Internamente usa YtDlpAdapter para obtener los datos.
   */
  getInfo(url: string, options?: Partial<DownloadOptions>): Promise<MediaInfo>;
}

/**
 * Información ligera del provider (sin necesidad de instanciarlo).
 */
export interface ProviderRegistration {
  name: string;
  displayName: string;
  icon: string;
  color: string;
  urlPatterns: string[];
}
