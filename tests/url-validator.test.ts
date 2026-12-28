import { describe, expect, it, vi } from "vitest";
import { isBlockedIp, UrlValidationError, validateStreamUrl } from "../src/stream/url-validator.js";

describe("isBlockedIp", () => {
  it("bloqueia endereços IPv4 privados, loopback, link-local, CGNAT e reservados", () => {
    for (const ip of [
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "100.127.255.254",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.1",
      "224.0.0.1",
      "240.0.0.1",
    ]) {
      expect(isBlockedIp(ip), ip).toBe(true);
    }
  });

  it("permite endereços IPv4 públicos", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.1", "172.32.0.1"]) {
      expect(isBlockedIp(ip), ip).toBe(false);
    }
  });

  it("bloqueia endereços IPv6 loopback, link-local, ULA, multicast e IPv4-mapped privados", () => {
    for (const ip of [
      "::",
      "::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "::ffff:192.168.0.1",
      "::ffff:7f00:1",
    ]) {
      expect(isBlockedIp(ip), ip).toBe(true);
    }
  });

  it("permite endereços IPv6 públicos", () => {
    expect(isBlockedIp("2606:4700:4700::1111")).toBe(false);
    expect(isBlockedIp("::ffff:8.8.8.8")).toBe(false);
  });
});

describe("validateStreamUrl", () => {
  const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

  it("rejeita esquemas que não sejam http ou https", async () => {
    await expect(validateStreamUrl("file:///etc/passwd", { lookup: publicLookup })).rejects.toThrow(
      UrlValidationError,
    );
    await expect(
      validateStreamUrl("ftp://example.com/a.mp3", { lookup: publicLookup }),
    ).rejects.toThrow(UrlValidationError);
  });

  it("rejeita host resolvendo para IP privado ou loopback", async () => {
    await expect(
      validateStreamUrl("http://127.0.0.1/stream", {
        lookup: publicLookup,
        fetch: vi.fn(),
      }),
    ).rejects.toThrow(/bloqueado/i);

    await expect(
      validateStreamUrl("http://evil.example/stream", {
        lookup: async () => [{ address: "169.254.169.254", family: 4 }],
        fetch: vi.fn(),
      }),
    ).rejects.toThrow(/bloqueado/i);
  });

  it("bloqueia redirect para IP privado", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "http://internal.example/secret" },
      }),
    );

    const lookupMock = vi.fn(async (host: string) =>
      host === "internal.example"
        ? [{ address: "10.0.0.5", family: 4 }]
        : [{ address: "93.184.216.34", family: 4 }],
    );

    await expect(
      validateStreamUrl("https://radio.example/live", {
        lookup: lookupMock,
        fetch: fetchMock,
      }),
    ).rejects.toThrow(/bloqueado/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("bloqueia mais de 3 redirects", async () => {
    const fetchMock = vi.fn().mockImplementation(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://radio.example/next" },
        }),
    );

    await expect(
      validateStreamUrl("https://radio.example/start", {
        lookup: publicLookup,
        fetch: fetchMock,
      }),
    ).rejects.toThrow(/limite de 3 redirects/i);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("rejeita content-type não permitido e aceita audio, ogg, hls e playlists", async () => {
    await expect(
      validateStreamUrl("https://radio.example/page", {
        lookup: publicLookup,
        fetch: async () =>
          new Response("<html></html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
      }),
    ).rejects.toThrow(/Content-type/i);

    const audio = await validateStreamUrl("https://radio.example/stream", {
      lookup: publicLookup,
      fetch: async () =>
        new Response(new ReadableStream(), {
          status: 200,
          headers: { "content-type": "audio/aacp" },
        }),
    });
    expect(audio.kind).toBe("audio");

    const ogg = await validateStreamUrl("https://radio.example/stream", {
      lookup: publicLookup,
      fetch: async () =>
        new Response(new ReadableStream(), {
          status: 200,
          headers: { "content-type": "application/ogg" },
        }),
    });
    expect(ogg.kind).toBe("audio");

    const hls = await validateStreamUrl("https://radio.example/live.m3u8", {
      lookup: publicLookup,
      fetch: async () =>
        new Response("#EXTM3U", {
          status: 200,
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        }),
    });
    expect(hls.kind).toBe("hls");

    const pls = await validateStreamUrl("https://radio.example/listen.pls", {
      lookup: publicLookup,
      fetch: async () =>
        new Response("File1=https://radio.example/stream", {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    });
    expect(pls.kind).toBe("playlist");
  });
});
