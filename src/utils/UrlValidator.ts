// ============================================================================
// UrlValidator — Validación y sanitización de URLs
// ============================================================================

import { BlockList, isIP } from "node:net";

const MAX_URL_LENGTH = 2048;

/**
 * Valida que una URL sea segura para procesar con yt-dlp.
 */
export function validateUrl(url: string): boolean {
  if (!url || typeof url !== "string") return false;
  if (url.length > MAX_URL_LENGTH) return false;
  if (url.includes("\0")) return false;

  try {
    const parsed = new URL(url);

    // Solo permitir HTTP(S)
    if (!["http:", "https:"].includes(parsed.protocol)) return false;

    // Verificar que el hostname no sea una IP privada
    const hostname = parsed.hostname.toLowerCase();
    if (isPrivateHost(hostname)) return false;

    return true;
  } catch {
    return false;
  }
}

const PRIVATE_RANGES = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16],
] as const) {
  PRIVATE_RANGES.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10]] as const) {
  PRIVATE_RANGES.addSubnet(net, prefix, "ipv6");
}

/**
 * Verifica si el host es una IP/rango privado o localhost.
 */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;

  const family = isIP(host);
  if (family === 0) return false;
  // BlockList compara también las IPv4 escritas como ::ffff:a.b.c.d
  return PRIVATE_RANGES.check(host, family === 6 ? "ipv6" : "ipv4");
}

/**
 * Sanitiza los argumentos para evitar inyección de comandos.
 */
export function sanitizeArg(arg: string): string {
  // Eliminar caracteres de control y shell special chars
  return arg
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replace(/[&|;`$(){}[\]!#~<>]/g, "")
    .trim();
}

/**
 * Extrae el dominio principal de una URL.
 */
export function extractDomain(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}
