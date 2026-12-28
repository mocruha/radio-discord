import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { type AudioPlayer, type VoiceConnection, VoiceConnectionStatus } from "@discordjs/voice";
import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../src/config.js";
import { buildFfmpegArgs, type FfmpegProcess, killFfmpeg } from "../src/player/ffmpeg.js";
import { RadioSession, type VoiceTarget } from "../src/player/session.js";

function noopLogger(): Logger {
  return {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  };
}

class FakeFfmpegProcess extends EventEmitter implements FfmpegProcess {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  signals: Array<NodeJS.Signals | undefined> = [];

  kill(signal?: NodeJS.Signals): boolean {
    this.signals.push(signal);
    this.killed = true;
    this.emit("exit", 0);
    return true;
  }
}

class FakeVoiceConnection extends EventEmitter {
  destroyed = false;
  subscribed = 0;

  subscribe(): void {
    this.subscribed += 1;
  }

  destroy(): void {
    this.destroyed = true;
  }
}

class FakeAudioPlayer extends EventEmitter {
  played = 0;
  stopped = 0;

  play(): void {
    this.played += 1;
  }

  stop(): void {
    this.stopped += 1;
  }
}

const dummyVoice = (channelId: string): VoiceTarget => ({
  guildId: "g1",
  channelId,
  adapterCreator: () => ({ sendPayload: () => true, destroy: () => {} }),
});

describe("buildFfmpegArgs", () => {
  it("usa protocol_whitelist=pipe para entrada via stdin", () => {
    const args = buildFfmpegArgs({ kind: "pipe" });
    expect(args).toContain("pipe");
    expect(args).toContain("pipe:0");
    expect(args).toContain("libopus");
    expect(args).toContain("ogg");
    expect(args[args.indexOf("-protocol_whitelist") + 1]).toBe("pipe");
  });

  it("restringe protocol_whitelist para HLS", () => {
    const args = buildFfmpegArgs({ kind: "hls", url: "https://example.com/live.m3u8" });
    expect(args[args.indexOf("-protocol_whitelist") + 1]).toBe("http,https,tcp,tls,crypto,hls");
    expect(args[args.indexOf("-i") + 1]).toBe("https://example.com/live.m3u8");
  });
});

describe("killFfmpeg", () => {
  it("envia SIGTERM apenas uma vez e fecha stdin", () => {
    const proc = new FakeFfmpegProcess();
    killFfmpeg(proc);
    killFfmpeg(proc);
    expect(proc.signals).toEqual(["SIGTERM"]);
    expect(proc.stdin.destroyed).toBe(true);
  });
});

describe("RadioSession", () => {
  it("encerra o ffmpeg anterior ao trocar de rádio no mesmo canal", async () => {
    const procs: FakeFfmpegProcess[] = [];
    const conns: FakeVoiceConnection[] = [];
    const player = new FakeAudioPlayer();

    const session = new RadioSession({
      logger: noopLogger(),
      openStream: async (url) => ({ kind: "hls", url }),
      joinChannel: () => {
        const c = new FakeVoiceConnection();
        conns.push(c);
        return c as unknown as VoiceConnection;
      },
      waitForReady: async () => {},
      createPlayer: () => player as unknown as AudioPlayer,
      createResource: () =>
        ({}) as ReturnType<typeof import("@discordjs/voice").createAudioResource>,
      spawnFfmpeg: () => {
        const p = new FakeFfmpegProcess();
        procs.push(p);
        return p;
      },
    });

    await session.play({
      name: "Rádio A",
      url: "https://example.com/a.m3u8",
      voice: dummyVoice("c1"),
      textChannelId: "t1",
    });
    await session.play({
      name: "Rádio B",
      url: "https://example.com/b.m3u8",
      voice: dummyVoice("c1"),
      textChannelId: "t1",
    });

    expect(conns).toHaveLength(1);
    expect(procs).toHaveLength(2);
    expect(procs[0]?.killed).toBe(true);
    expect(procs[1]?.killed).toBe(false);
    expect(session.radioName).toBe("Rádio B");

    session.stop();
    expect(procs[1]?.killed).toBe(true);
    expect(conns[0]?.destroyed).toBe(true);
    expect(session.active).toBe(false);
  });

  it("faz o último /play vencer quando dois ocorrem em sequência rápida", async () => {
    let resolveFirstReady!: () => void;
    let markFirstReadyStarted!: () => void;
    const firstReadyStarted = new Promise<void>((r) => {
      markFirstReadyStarted = r;
    });
    let call = 0;
    const procs: FakeFfmpegProcess[] = [];

    const session = new RadioSession({
      logger: noopLogger(),
      openStream: async (url) => ({ kind: "hls", url }),
      joinChannel: () => new FakeVoiceConnection() as unknown as VoiceConnection,
      waitForReady: async () => {
        call += 1;
        if (call === 1) {
          markFirstReadyStarted();
          await new Promise<void>((r) => {
            resolveFirstReady = r;
          });
        }
      },
      createPlayer: () => new FakeAudioPlayer() as unknown as AudioPlayer,
      createResource: () =>
        ({}) as ReturnType<typeof import("@discordjs/voice").createAudioResource>,
      spawnFfmpeg: () => {
        const p = new FakeFfmpegProcess();
        procs.push(p);
        return p;
      },
    });

    const p1 = session.play({
      name: "Rádio 1",
      url: "https://example.com/1.m3u8",
      voice: dummyVoice("c1"),
      textChannelId: "t1",
    });
    await firstReadyStarted;
    const p2 = session.play({
      name: "Rádio 2",
      url: "https://example.com/2.m3u8",
      voice: dummyVoice("c2"),
      textChannelId: "t1",
    });

    resolveFirstReady();
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toBe(false);
    expect(r2).toBe(true);
    expect(procs).toHaveLength(1);
    expect(session.radioName).toBe("Rádio 2");
    expect(session.channelId).toBe("c2");
  });

  it("destrói a sessão quando Disconnected não se recupera em 5 s", async () => {
    let conn!: FakeVoiceConnection;
    const waitForReconnect = vi.fn().mockRejectedValue(new Error("timeout"));
    const onStatusChange = vi.fn();
    const proc = new FakeFfmpegProcess();

    const session = new RadioSession({
      logger: noopLogger(),
      openStream: async (url) => ({ kind: "hls", url }),
      joinChannel: () => {
        conn = new FakeVoiceConnection();
        return conn as unknown as VoiceConnection;
      },
      waitForReady: async () => {},
      waitForReconnect,
      createPlayer: () => new FakeAudioPlayer() as unknown as AudioPlayer,
      createResource: () =>
        ({}) as ReturnType<typeof import("@discordjs/voice").createAudioResource>,
      spawnFfmpeg: () => proc,
      onStatusChange,
    });

    await session.play({
      name: "Rádio X",
      url: "https://example.com/x.m3u8",
      voice: dummyVoice("c1"),
      textChannelId: "t1",
    });

    conn.emit(VoiceConnectionStatus.Disconnected);
    await new Promise((r) => setTimeout(r, 10));

    expect(waitForReconnect).toHaveBeenCalledWith(conn, 5_000);
    expect(proc.killed).toBe(true);
    expect(conn.destroyed).toBe(true);
    expect(session.active).toBe(false);
    expect(onStatusChange).toHaveBeenLastCalledWith(null);
  });
});
