import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { IcyParser } from "../stream/icy.js";
import { extractPlaylistUrl } from "../stream/playlist.js";
import {
  UrlValidationError,
  type ValidateUrlDeps,
  validateStreamUrl,
} from "../stream/url-validator.js";

export type OpenedRadioStream =
  { kind: "hls"; url: string } | { kind: "pipe"; audioStream: Readable; abort: () => void };

const MAX_PLAYLIST_BYTES = 64 * 1024;

async function readLimitedText(response: Response, limitBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limitBytes) {
        throw new UrlValidationError("Playlist excedeu o limite máximo permitido.");
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  return Buffer.concat(chunks).toString("utf8");
}

function parseMetaint(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const parsed = Number.parseInt(headerValue, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export async function openRadioStream(
  rawUrl: string,
  onTitle: (title: string) => void,
  signal: AbortSignal,
  urlDeps: Partial<ValidateUrlDeps> = {},
): Promise<OpenedRadioStream> {
  let validated = await validateStreamUrl(rawUrl, urlDeps, signal);

  if (validated.kind === "playlist") {
    const content = await readLimitedText(validated.response, MAX_PLAYLIST_BYTES);
    const extracted = extractPlaylistUrl(content, validated.finalUrl, validated.contentType);
    if (!extracted) {
      throw new UrlValidationError("Playlist não contém nenhuma URL http(s) válida.");
    }
    if (extracted.isHls) {
      return { kind: "hls", url: validated.finalUrl };
    }
    validated = await validateStreamUrl(extracted.url, urlDeps, signal);
    if (validated.kind === "playlist") {
      await validated.response.body?.cancel().catch(() => {});
      throw new UrlValidationError("Playlists aninhadas não são suportadas.");
    }
  }

  if (validated.kind === "hls") {
    await validated.response.body?.cancel().catch(() => {});
    return { kind: "hls", url: validated.finalUrl };
  }

  if (!validated.response.body) {
    throw new UrlValidationError("Stream retornou corpo vazio.");
  }

  const rawStream = Readable.fromWeb(validated.response.body as WebReadableStream);
  const metaint = parseMetaint(validated.response.headers.get("icy-metaint"));
  let audioStream: Readable = rawStream;

  if (metaint !== null) {
    const parser = new IcyParser({ metaint, onTitle });
    rawStream.on("error", (err) => parser.destroy(err));
    audioStream = rawStream.pipe(parser);
  }

  const abort = () => {
    rawStream.destroy();
    if (audioStream !== rawStream) {
      audioStream.destroy();
    }
  };

  return { kind: "pipe", audioStream, abort };
}
