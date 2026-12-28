import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

export type StreamKind = "audio" | "hls" | "playlist";

export interface LookupResult {
  address: string;
  family: number;
}

export interface ValidateUrlDeps {
  lookup: (hostname: string) => Promise<LookupResult[]>;
  fetch: typeof globalThis.fetch;
  timeoutMs: number;
  maxRedirects: number;
}

export interface ValidatedStream {
  finalUrl: string;
  kind: StreamKind;
  contentType: string;
  response: Response;
}

export class UrlValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UrlValidationError";
  }
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_REDIRECTS = 3;

const HLS_TYPES = new Set([
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
  "audio/mpegurl",
  "audio/x-mpegurl",
]);

const PLAYLIST_TYPES = new Set(["audio/x-scpls", "application/pls+xml"]);

const defaultDeps: ValidateUrlDeps = {
  lookup: (hostname) => dnsLookup(hostname, { all: true }),
  fetch: globalThis.fetch,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  maxRedirects: DEFAULT_MAX_REDIRECTS,
};

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = (value << 8) | n;
  }
  return value >>> 0;
}

function inCidrV4(ipInt: number, base: string, prefixLen: number): boolean {
  const baseInt = ipv4ToInt(base);
  if (baseInt === null) return false;
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

function isBlockedIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return true;
  return (
    inCidrV4(n, "0.0.0.0", 8) ||
    inCidrV4(n, "10.0.0.0", 8) ||
    inCidrV4(n, "100.64.0.0", 10) ||
    inCidrV4(n, "127.0.0.0", 8) ||
    inCidrV4(n, "169.254.0.0", 16) ||
    inCidrV4(n, "172.16.0.0", 12) ||
    inCidrV4(n, "192.168.0.0", 16) ||
    inCidrV4(n, "224.0.0.0", 4) ||
    inCidrV4(n, "240.0.0.0", 4)
  );
}

function expandIpv6(ip: string): number[] | null {
  let normalized = ip.toLowerCase();
  const zoneIdx = normalized.indexOf("%");
  if (zoneIdx !== -1) normalized = normalized.slice(0, zoneIdx);

  // Convert trailing IPv4-mapped dotted quad into two 16-bit hextets
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.includes(".")) {
    const tail = normalized.slice(lastColon + 1);
    const v4 = ipv4ToInt(tail);
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(":");
    const out: number[] = [];
    for (const t of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(t)) return null;
      out.push(Number.parseInt(t, 16));
    }
    return out;
  };

  if (halves.length === 1) {
    const full = parsePart(halves[0] ?? "");
    return full && full.length === 8 ? full : null;
  }

  const left = parsePart(halves[0] ?? "");
  const right = parsePart(halves[1] ?? "");
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6(ip: string): boolean {
  const groups = expandIpv6(ip);
  if (!groups) return true;

  const g0 = groups[0] ?? 0;
  const g1 = groups[1] ?? 0;
  const g2 = groups[2] ?? 0;
  const g3 = groups[3] ?? 0;
  const g4 = groups[4] ?? 0;
  const g5 = groups[5] ?? 0;
  const g6 = groups[6] ?? 0;
  const g7 = groups[7] ?? 0;

  const allZeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;

  // :: (unspecified) and ::1 (loopback)
  if (allZeroPrefix && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (allZeroPrefix && g5 === 0xffff) {
    const mapped = `${(g6 >>> 8) & 0xff}.${g6 & 0xff}.${(g7 >>> 8) & 0xff}.${g7 & 0xff}`;
    return isBlockedIpv4(mapped);
  }

  // fc00::/7 (unique local)
  if ((g0 & 0xfe00) === 0xfc00) return true;

  // fe80::/10 (link-local)
  if ((g0 & 0xffc0) === 0xfe80) return true;

  // ff00::/8 (multicast)
  if ((g0 & 0xff00) === 0xff00) return true;

  return false;
}

export function isBlockedIp(ip: string): boolean {
  const trimmed = ip.trim().replace(/^\[|\]$/g, "");
  const version = isIP(trimmed);
  if (version === 4) return isBlockedIpv4(trimmed);
  if (version === 6) return isBlockedIpv6(trimmed);
  return true;
}

function classifyContentType(rawContentType: string, pathname: string): StreamKind | null {
  const contentType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const lowerPath = pathname.toLowerCase();

  if (HLS_TYPES.has(contentType)) return "hls";
  if (PLAYLIST_TYPES.has(contentType)) return "playlist";
  if (contentType === "application/ogg" || contentType.startsWith("audio/")) {
    return "audio";
  }

  if (contentType === "text/plain" || contentType === "application/octet-stream" || !contentType) {
    if (lowerPath.endsWith(".m3u8")) return "hls";
    if (lowerPath.endsWith(".pls") || lowerPath.endsWith(".m3u")) return "playlist";
  }

  return null;
}

function parseAndCheckScheme(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UrlValidationError("URL inválida.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UrlValidationError("Apenas URLs http:// ou https:// são permitidas.");
  }
  return parsed;
}

async function assertHostAllowed(url: URL, deps: ValidateUrlDeps): Promise<void> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname) !== 0) {
    if (isBlockedIp(hostname)) {
      throw new UrlValidationError(`Endereço IP bloqueado: ${hostname}`);
    }
    return;
  }

  let records: LookupResult[];
  try {
    records = await deps.lookup(hostname);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new UrlValidationError(`Não foi possível resolver o host "${hostname}": ${msg}`);
  }

  if (records.length === 0) {
    throw new UrlValidationError(`O host "${hostname}" não retornou endereços IP.`);
  }

  for (const record of records) {
    if (isBlockedIp(record.address)) {
      throw new UrlValidationError(
        `O host "${hostname}" resolve para um endereço IP bloqueado (${record.address}).`,
      );
    }
  }
}

export async function validateStreamUrl(
  rawUrl: string,
  partialDeps: Partial<ValidateUrlDeps> = {},
  externalSignal?: AbortSignal,
): Promise<ValidatedStream> {
  const deps: ValidateUrlDeps = { ...defaultDeps, ...partialDeps };
  const timeoutSignal = AbortSignal.timeout(deps.timeoutMs);
  const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;

  let currentUrl = parseAndCheckScheme(rawUrl);

  for (let redirects = 0; redirects <= deps.maxRedirects; redirects += 1) {
    await assertHostAllowed(currentUrl, deps);

    let response: Response;
    try {
      response = await deps.fetch(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        headers: {
          "Icy-MetaData": "1",
          "User-Agent": "radio-discord/1.0",
        },
        signal,
      });
    } catch (err) {
      if (timeoutSignal.aborted) {
        throw new UrlValidationError("Tempo limite de 10 s excedido ao conectar na URL.");
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new UrlValidationError(`Falha ao acessar a URL: ${msg}`);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (!location) {
        throw new UrlValidationError("Redirect sem cabeçalho Location.");
      }
      if (redirects >= deps.maxRedirects) {
        throw new UrlValidationError(`Excedido o limite de ${deps.maxRedirects} redirects.`);
      }
      currentUrl = parseAndCheckScheme(new URL(location, currentUrl).toString());
      continue;
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new UrlValidationError(`A URL respondeu com status HTTP ${response.status}.`);
    }

    const contentType = response.headers.get("content-type") ?? "";
    const kind = classifyContentType(contentType, currentUrl.pathname);
    if (!kind) {
      await response.body?.cancel().catch(() => {});
      throw new UrlValidationError(`Content-type não permitido: "${contentType || "ausente"}".`);
    }

    return {
      finalUrl: currentUrl.toString(),
      kind,
      contentType,
      response,
    };
  }

  throw new UrlValidationError(`Excedido o limite de ${deps.maxRedirects} redirects.`);
}
