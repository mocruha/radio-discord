import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { AudioPlayer, VoiceConnection } from "@discordjs/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Logger } from "../src/config.js";
import type { FfmpegProcess } from "../src/player/ffmpeg.js";
import { RECONNECT_DELAYS_MS, ReconnectScheduler } from "../src/player/reconnect.js";
import { RadioSession } from "../src/player/session.js";

function noopLogger(): Logger {
  return { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
}

class FakeFfmpeg extends EventEmitter implements FfmpegProcess {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  kill(): boolean {
    this.killed = true;
    this.emit("exit", 0);
    return true;
  }
}

class FakeConn extends EventEmitter {
  destroyed = false;
  subscribe(): void {}
  destroy(): void {
    this.destroyed = true;
  }
}

class FakePlayer extends EventEmitter {
  play(): void {}
  stop(): void {}
}

describe("ReconnectScheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("agenda exatamente os 5 intervalos de backoff e retorna false na 6ª", () => {
    expect(RECONNECT_DELAYS_MS).toEqual([2_000, 5_000, 10_000, 20_000, 30_000]);
    const scheduler = new ReconnectScheduler();
    const calls: number[] = [];

    for (let i = 0; i < 5; i += 1) {
      const ok = scheduler.schedule(() => calls.push(i));
      expect(ok).toBe(true);
      const delay = RECONNECT_DELAYS_MS[i] ?? 0;
      vi.advanceTimersByTime(delay - 1);
      expect(calls).toHaveLength(i);
      vi.advanceTimersByTime(1);
      expect(calls).toHaveLength(i + 1);
    }

    expect(scheduler.schedule(() => calls.push(99))).toBe(false);
  });

  it("reset zera tentativas e cancel interrompe agendamento pendente", () => {
    const scheduler = new ReconnectScheduler();
    const fn = vi.fn();

    expect(scheduler.schedule(fn)).toBe(true);
    scheduler.cancel();
    vi.advanceTimersByTime(60_000);
    expect(fn).not.toHaveBeenCalled();
    expect(scheduler.attemptsMade).toBe(0);
  });
});

describe("RadioSession (reconexão automática)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("tenta reconectar 5 vezes com backoff e avisa '<rádio> caiu' ao esgotar", async () => {
    const onNotice = vi.fn();
    const onStatusChange = vi.fn();
    const procs: FakeFfmpeg[] = [];
    let conn!: FakeConn;
    const openStream = vi.fn().mockImplementation(async (url: string) => {
      if (openStream.mock.calls.length === 1) {
        return { kind: "hls" as const, url };
      }
      throw new Error("stream offline");
    });

    const session = new RadioSession({
      logger: noopLogger(),
      openStream,
      joinChannel: () => {
        conn = new FakeConn();
        return conn as unknown as VoiceConnection;
      },
      waitForReady: async () => {},
      createPlayer: () => new FakePlayer() as unknown as AudioPlayer,
      createResource: () =>
        ({}) as ReturnType<typeof import("@discordjs/voice").createAudioResource>,
      spawnFfmpeg: () => {
        const p = new FakeFfmpeg();
        procs.push(p);
        return p;
      },
      stabilizeAfterMs: 15_000,
      onNotice,
      onStatusChange,
    });

    await session.play({
      name: "Kiss FM",
      url: "https://example.com/kiss.m3u8",
      voice: {
        guildId: "g1",
        channelId: "c1",
        adapterCreator: () => ({ sendPayload: () => true, destroy: () => {} }),
      },
      textChannelId: "t1",
    });

    // Simulate unexpected ffmpeg exit
    procs[0]?.emit("exit", 1);

    for (const delay of RECONNECT_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }

    expect(openStream).toHaveBeenCalledTimes(6); // 1 initial + 5 retries
    expect(onNotice).toHaveBeenCalledWith("t1", "**Kiss FM** caiu.");
    expect(conn.destroyed).toBe(true);
    expect(session.active).toBe(false);
    expect(onStatusChange).toHaveBeenLastCalledWith(null);
  });

  it("reseta o backoff após reprodução estabilizar", async () => {
    const procs: FakeFfmpeg[] = [];
    const openStream = vi.fn(async (url: string) => ({ kind: "hls" as const, url }));

    const session = new RadioSession({
      logger: noopLogger(),
      openStream,
      joinChannel: () => new FakeConn() as unknown as VoiceConnection,
      waitForReady: async () => {},
      createPlayer: () => new FakePlayer() as unknown as AudioPlayer,
      createResource: () =>
        ({}) as ReturnType<typeof import("@discordjs/voice").createAudioResource>,
      spawnFfmpeg: () => {
        const p = new FakeFfmpeg();
        procs.push(p);
        return p;
      },
      stabilizeAfterMs: 15_000,
    });

    await session.play({
      name: "Nova Brasil FM",
      url: "https://example.com/nova.m3u8",
      voice: {
        guildId: "g1",
        channelId: "c1",
        adapterCreator: () => ({ sendPayload: () => true, destroy: () => {} }),
      },
      textChannelId: "t1",
    });

    // First drop reconnects after 2 s
    procs[0]?.emit("exit", 1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(openStream).toHaveBeenCalledTimes(2);

    // Stabilizes for 15 s -> backoff resets to 2 s again
    await vi.advanceTimersByTimeAsync(15_000);
    procs[1]?.emit("exit", 1);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(openStream).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(openStream).toHaveBeenCalledTimes(3);
  });

  it("cancela reconexão pendente quando /stop é chamado", async () => {
    const procs: FakeFfmpeg[] = [];
    const openStream = vi.fn(async (url: string) => ({ kind: "hls" as const, url }));

    const session = new RadioSession({
      logger: noopLogger(),
      openStream,
      joinChannel: () => new FakeConn() as unknown as VoiceConnection,
      waitForReady: async () => {},
      createPlayer: () => new FakePlayer() as unknown as AudioPlayer,
      createResource: () =>
        ({}) as ReturnType<typeof import("@discordjs/voice").createAudioResource>,
      spawnFfmpeg: () => {
        const p = new FakeFfmpeg();
        procs.push(p);
        return p;
      },
    });

    await session.play({
      name: "Antena 1",
      url: "https://example.com/antena1.m3u8",
      voice: {
        guildId: "g1",
        channelId: "c1",
        adapterCreator: () => ({ sendPayload: () => true, destroy: () => {} }),
      },
      textChannelId: "t1",
    });

    procs[0]?.emit("exit", 1);
    session.stop();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(openStream).toHaveBeenCalledTimes(1);
    expect(session.active).toBe(false);
  });
});
