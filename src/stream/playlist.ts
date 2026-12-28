export type ParsedPlaylist = { isHls: true } | { isHls: false; url: string };

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

export function parsePls(content: string): string | null {
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const match = /^file\d+\s*=\s*(.+)$/i.exec(line);
    const candidate = match?.[1]?.trim();
    if (candidate && isHttpUrl(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function parseM3u(content: string): ParsedPlaylist | null {
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^#EXT-X-(STREAM-INF|TARGETDURATION)\b/i.test(line) || /^#EXTINF:/i.test(line)) {
      return { isHls: true };
    }
  }

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (isHttpUrl(line)) {
      return { isHls: false, url: line };
    }
  }

  return null;
}

export function extractPlaylistUrl(
  content: string,
  url: string,
  contentType: string,
): ParsedPlaylist | null {
  const ct = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const lowerUrl = url.toLowerCase().split("?")[0] ?? "";

  if (ct === "audio/x-scpls" || ct === "application/pls+xml" || lowerUrl.endsWith(".pls")) {
    const first = parsePls(content);
    return first ? { isHls: false, url: first } : null;
  }

  return parseM3u(content);
}
