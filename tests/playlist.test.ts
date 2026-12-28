import { describe, expect, it } from "vitest";
import { extractPlaylistUrl, parseM3u, parsePls } from "../src/stream/playlist.js";

describe("parsePls", () => {
  it("extrai a primeira URL http(s) válida", () => {
    const content = `
      [playlist]
      NumberOfEntries=2
      File1=https://stream1.example.com/live
      Title1=Rádio 1
      File2=https://stream2.example.com/live
    `;
    expect(parsePls(content)).toBe("https://stream1.example.com/live");
  });

  it("ignora entradas não-http", () => {
    const content = `
      [playlist]
      File1=file:///tmp/a.mp3
      File2=http://stream.example.com/ok
    `;
    expect(parsePls(content)).toBe("http://stream.example.com/ok");
  });
});

describe("parseM3u", () => {
  it("detecta playlist HLS", () => {
    const hls = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=64000
https://cdn.example.com/chunklist.m3u8`;
    expect(parseM3u(hls)).toEqual({ isHls: true });
  });

  it("extrai primeira URL http(s) de M3U simples", () => {
    const m3u = `#EXTM3U
#comentário
http://radio.example.com/stream.mp3
http://radio.example.com/backup.mp3`;
    expect(parseM3u(m3u)).toEqual({
      isHls: false,
      url: "http://radio.example.com/stream.mp3",
    });
  });
});

describe("extractPlaylistUrl", () => {
  it("seleciona o parser correto por content-type ou extensão", () => {
    expect(
      extractPlaylistUrl(
        "[playlist]\nFile1=https://pls.example.com/a",
        "https://x.example/listen.pls",
        "text/plain",
      ),
    ).toEqual({ isHls: false, url: "https://pls.example.com/a" });

    expect(
      extractPlaylistUrl("https://m3u.example.com/a", "https://x.example/listen.m3u", "text/plain"),
    ).toEqual({ isHls: false, url: "https://m3u.example.com/a" });
  });
});
