import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { AudioPlayer, VoiceConnection } from "@discordjs/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Logger } from "../src/config.js";
import type { FfmpegProcess } from "../src/player/ffmpeg.js";
import { IdleTimer } from "../src/player/idle-timer.js";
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

describe("IdleTimer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("dispara após timeout quando contagem humana é 0", () => {
    const onTimeout = vi.fn();
    const timer = new IdleTimer(90_000, onTimeout);

    timer.updateHumanCount(0);
    expect(timer.isPending()).toBe(true);

    vi.advanceTimersByTime(89_999);
    expect(onTimeout).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(timer.isPending()).toBe(false);
  });

  it("cancela quando um humano retorna antes do prazo", () => {
    const onTimeout = vi.fn();
    const timer = new IdleTimer(90_000, onTimeout);

    timer.updateHumanCount(0);
    vi.advanceTimersByTime(45_000);
    timer.updateHumanCount(1);
    expect(timer.isPending()).toBe(false);

    vi.advanceTimersByTime(90_000);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it("não reinicia timer já pendente ao receber 0 novamente", () => {
    const onTimeout = vi.fn();
    const timer = new IdleTimer(90_000, onTimeout);

    timer.updateHumanCount(0);
    vi.advanceTimersByTime(60_000);
    timer.updateHumanCount(0);

    vi.advanceTimersByTime(30_000);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });
});

describe("RadioSession (ociosidade e expulsão manual)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sai e avisa no canal após IDLE_TIMEOUT_S sem ouvintes humanos", async () => {
    const onNotice = vi.fn();
    const onStatusChange = vi.fn();
    let conn!: FakeConn;
    let proc!: FakeFfmpeg;

    const session = new RadioSession({
      logger: noopLogger(),
      idleTimeoutMs: 90_000,
      openStream: async (url) => ({ kind: "hls", url }),
      joinChannel: () => {
        conn = new FakeConn();
        return conn as unknown as VoiceConnection;
      },
      waitForReady: async () => {},
      createPlayer: () => new FakePlayer() as unknown as AudioPlayer,
      createResource: () =>
        ({}) as ReturnType<typeof import("@discordjs/voice").createAudioResource>,
      spawnFfmpeg: () => {
        proc = new FakeFfmpeg();
        return proc;
      },
      onNotice,
      onStatusChange,
    });

    await session.play({
      name: "Alpha FM",
      url: "https://example.com/alpha.m3u8",
      voice: {
        guildId: "g1",
        channelId: "c1",
        adapterCreator: () => ({ sendPayload: () => true, destroy: () => {} }),
      },
      textChannelId: "t1",
    });

    session.updateHumanCount(0);
    vi.advanceTimersByTime(90_000);

    expect(proc.killed).toBe(true);
    expect(conn.destroyed).toBe(true);
    expect(session.active).toBe(false);
    expect(onNotice).toHaveBeenCalledWith("t1", expect.stringMatching(/inatividade/i));
    expect(onStatusChange).toHaveBeenLastCalledWith(null);
  });

  it("encerra sessão limpa quando bot é desconectado manualmente", async () => {
    let conn!: FakeConn;
    let proc!: FakeFfmpeg;
    const onStatusChange = vi.fn();

    const session = new RadioSession({
      logger: noopLogger(),
      openStream: async (url) => ({ kind: "hls", url }),
      joinChannel: () => {
        conn = new FakeConn();
        return conn as unknown as VoiceConnection;
      },
      waitForReady: async () => {},
      createPlayer: () => new FakePlayer() as unknown as AudioPlayer,
      createResource: () =>
        ({}) as ReturnType<typeof import("@discordjs/voice").createAudioResource>,
      spawnFfmpeg: () => {
        proc = new FakeFfmpeg();
        return proc;
      },
      onStatusChange,
    });

    await session.play({
      name: "CBN",
      url: "https://example.com/cbn.m3u8",
      voice: {
        guildId: "g1",
        channelId: "c1",
        adapterCreator: () => ({ sendPayload: () => true, destroy: () => {} }),
      },
      textChannelId: "t1",
    });

    session.handleManualDisconnect();
    expect(proc.killed).toBe(true);
    expect(conn.destroyed).toBe(true);
    expect(session.active).toBe(false);
    expect(onStatusChange).toHaveBeenLastCalledWith(null);
  });
});
