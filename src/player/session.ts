import type { Readable } from "node:stream";
import {
  type AudioPlayer,
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  type DiscordGatewayAdapterCreator,
  entersState,
  joinVoiceChannel,
  NoSubscriberBehavior,
  StreamType,
  type VoiceConnection,
  VoiceConnectionStatus,
} from "@discordjs/voice";
import type { Logger } from "../config.js";
import { type FfmpegProcess, killFfmpeg, spawnFfmpeg } from "./ffmpeg.js";

export interface VoiceTarget {
  guildId: string;
  channelId: string;
  adapterCreator: DiscordGatewayAdapterCreator;
}

export interface PlayRequest {
  name: string;
  url: string;
  voice: VoiceTarget;
  textChannelId: string;
}

export interface RadioSessionDeps {
  joinChannel: (target: VoiceTarget) => VoiceConnection;
  waitForReady: (connection: VoiceConnection, timeoutMs: number) => Promise<unknown>;
  waitForReconnect: (connection: VoiceConnection, timeoutMs: number) => Promise<unknown>;
  createPlayer: () => AudioPlayer;
  createResource: (stdout: Readable) => ReturnType<typeof createAudioResource>;
  spawnFfmpeg: typeof spawnFfmpeg;
  killFfmpeg: typeof killFfmpeg;
  onStatusChange?: (status: { radioName: string; title: string | null } | null) => void;
  logger: Logger;
}

const DEFAULT_READY_TIMEOUT_MS = 15_000;
const DEFAULT_DISCONNECT_GRACE_MS = 5_000;

function createDefaultDeps(
  logger: Logger,
  onStatusChange?: RadioSessionDeps["onStatusChange"],
): RadioSessionDeps {
  return {
    joinChannel: (target) =>
      joinVoiceChannel({
        guildId: target.guildId,
        channelId: target.channelId,
        adapterCreator: target.adapterCreator,
        selfDeaf: true,
      }),
    waitForReady: (connection, timeoutMs) =>
      entersState(connection, VoiceConnectionStatus.Ready, timeoutMs),
    waitForReconnect: (connection, timeoutMs) =>
      Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, timeoutMs),
        entersState(connection, VoiceConnectionStatus.Connecting, timeoutMs),
      ]),
    createPlayer: () =>
      createAudioPlayer({
        behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
      }),
    createResource: (stdout) => createAudioResource(stdout, { inputType: StreamType.OggOpus }),
    spawnFfmpeg,
    killFfmpeg,
    onStatusChange,
    logger,
  };
}

export class RadioSession {
  private readonly deps: RadioSessionDeps;
  private connection: VoiceConnection | null = null;
  private player: AudioPlayer | null = null;
  private ffmpegProc: FfmpegProcess | null = null;
  private currentChannelId: string | null = null;
  private currentRadioName: string | null = null;
  private currentTitle: string | null = null;
  private noticeChannelId: string | null = null;
  private playToken = 0;

  constructor(deps: Partial<RadioSessionDeps> & { logger: Logger }) {
    this.deps = { ...createDefaultDeps(deps.logger, deps.onStatusChange), ...deps };
  }

  get active(): boolean {
    return this.currentRadioName !== null;
  }

  get channelId(): string | null {
    return this.currentChannelId;
  }

  get textChannelId(): string | null {
    return this.noticeChannelId;
  }

  get radioName(): string | null {
    return this.currentRadioName;
  }

  get title(): string | null {
    return this.currentTitle;
  }

  async play(req: PlayRequest): Promise<boolean> {
    const token = ++this.playToken;
    this.stopAudioProcess();

    const connection = await this.ensureConnection(req.voice, token);
    if (token !== this.playToken) return false;

    const player = this.ensurePlayer(connection);

    const isHls = /\.m3u8(\?|$)/i.test(req.url);
    const source = isHls ? { kind: "hls" as const, url: req.url } : { kind: "pipe" as const };
    let abortPipe: (() => void) | undefined;

    const proc = this.deps.spawnFfmpeg(source);
    if (token !== this.playToken) {
      this.deps.killFfmpeg(proc);
      return false;
    }

    this.ffmpegProc = proc;
    this.currentRadioName = req.name;
    this.currentTitle = null;
    this.noticeChannelId = req.textChannelId;

    proc.once("error", (err) => {
      if (this.ffmpegProc !== proc) return;
      this.deps.logger.error(`Erro no ffmpeg (${req.name}): ${err.message}`);
    });

    if (proc.stderr) {
      proc.stderr.on("data", (chunk: Buffer) => {
        const msg = chunk.toString("utf8").trim();
        if (msg) this.deps.logger.debug(`ffmpeg[${req.name}]: ${msg}`);
      });
    }

    if (source.kind === "pipe" && proc.stdin) {
      const controller = new AbortController();
      abortPipe = () => controller.abort();
      this.pipeHttpToFfmpeg(req.url, proc, controller.signal).catch((err: unknown) => {
        if (controller.signal.aborted || this.ffmpegProc !== proc) return;
        const msg = err instanceof Error ? err.message : String(err);
        this.deps.logger.warn(`Erro ao alimentar stream (${req.name}): ${msg}`);
      });
    }

    this.activeAbort = abortPipe ?? null;

    if (!proc.stdout) {
      this.stopAudioProcess();
      throw new Error("ffmpeg não expos stdout para leitura de áudio.");
    }

    const resource = this.deps.createResource(proc.stdout);
    player.play(resource);
    this.deps.onStatusChange?.({ radioName: req.name, title: null });
    this.deps.logger.info(`Tocando "${req.name}" no canal ${req.voice.channelId}`);
    return true;
  }

  private activeAbort: (() => void) | null = null;

  private async pipeHttpToFfmpeg(
    url: string,
    proc: FfmpegProcess,
    signal: AbortSignal,
  ): Promise<void> {
    const res = await fetch(url, {
      headers: { "User-Agent": "radio-discord/1.0" },
      signal,
    });
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status} ao abrir ${url}`);
    }
    const { Readable } = await import("node:stream");
    const nodeStream = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
    nodeStream.on("error", () => {
      if (!signal.aborted) proc.stdin?.destroy();
    });
    if (proc.stdin) {
      nodeStream.pipe(proc.stdin);
    }
  }

  private async ensureConnection(target: VoiceTarget, token: number): Promise<VoiceConnection> {
    if (this.connection && this.currentChannelId === target.channelId) {
      return this.connection;
    }

    if (this.connection) {
      this.destroyConnection();
    }

    const connection = this.deps.joinChannel(target);
    this.connection = connection;
    this.currentChannelId = target.channelId;
    this.attachConnectionListeners(connection);

    try {
      await this.deps.waitForReady(connection, DEFAULT_READY_TIMEOUT_MS);
    } catch (err) {
      if (this.connection === connection) {
        this.destroyConnection();
      }
      if (token !== this.playToken) return connection;
      throw err;
    }

    return connection;
  }

  private attachConnectionListeners(connection: VoiceConnection): void {
    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      if (this.connection !== connection) return;
      try {
        await this.deps.waitForReconnect(connection, DEFAULT_DISCONNECT_GRACE_MS);
      } catch {
        if (this.connection === connection) {
          this.deps.logger.warn("Conexão de voz desconectada sem recuperação; encerrando sessão.");
          this.stop();
        }
      }
    });
  }

  private ensurePlayer(connection: VoiceConnection): AudioPlayer {
    if (!this.player) {
      const player = this.deps.createPlayer();
      player.on("error", (err) => {
        this.deps.logger.error(`Erro no player de áudio: ${err.message}`);
      });
      player.on(AudioPlayerStatus.Idle, () => {
        this.deps.logger.debug("AudioPlayer entrou em Idle.");
      });
      this.player = player;
    }
    connection.subscribe(this.player);
    return this.player;
  }

  private stopAudioProcess(): void {
    if (this.activeAbort) {
      this.activeAbort();
      this.activeAbort = null;
    }
    if (this.ffmpegProc) {
      const proc = this.ffmpegProc;
      this.ffmpegProc = null;
      this.deps.killFfmpeg(proc);
    }
  }

  private destroyConnection(): void {
    if (this.connection) {
      const conn = this.connection;
      this.connection = null;
      this.currentChannelId = null;
      conn.removeAllListeners();
      try {
        conn.destroy();
      } catch {
        // already destroyed
      }
    }
  }

  stop(): void {
    this.playToken += 1;
    this.stopAudioProcess();
    if (this.player) {
      this.player.stop(true);
    }
    this.destroyConnection();
    this.currentRadioName = null;
    this.currentTitle = null;
    this.noticeChannelId = null;
    this.deps.onStatusChange?.(null);
  }
}
