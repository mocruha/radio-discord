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
import { MetadataNotifier } from "./metadata-notifier.js";
import { type OpenedRadioStream, openRadioStream } from "./stream.js";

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
  openStream: (
    url: string,
    onTitle: (title: string) => void,
    signal: AbortSignal,
  ) => Promise<OpenedRadioStream>;
  spawnFfmpeg: typeof spawnFfmpeg;
  killFfmpeg: typeof killFfmpeg;
  onStatusChange?: (status: { radioName: string; title: string | null } | null) => void;
  onNotice?: (textChannelId: string, message: string) => void;
  logger: Logger;
}

const DEFAULT_READY_TIMEOUT_MS = 15_000;
const DEFAULT_DISCONNECT_GRACE_MS = 5_000;

function createDefaultDeps(
  logger: Logger,
  onStatusChange?: RadioSessionDeps["onStatusChange"],
  onNotice?: RadioSessionDeps["onNotice"],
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
    openStream: (url, onTitle, signal) => openRadioStream(url, onTitle, signal),
    spawnFfmpeg,
    killFfmpeg,
    onStatusChange,
    onNotice,
    logger,
  };
}

export class RadioSession {
  private readonly deps: RadioSessionDeps;
  private readonly notifier: MetadataNotifier;
  private connection: VoiceConnection | null = null;
  private player: AudioPlayer | null = null;
  private ffmpegProc: FfmpegProcess | null = null;
  private activeAbort: (() => void) | null = null;
  private currentChannelId: string | null = null;
  private noticeChannelId: string | null = null;
  private playToken = 0;

  constructor(deps: Partial<RadioSessionDeps> & { logger: Logger }) {
    this.deps = {
      ...createDefaultDeps(deps.logger, deps.onStatusChange, deps.onNotice),
      ...deps,
    };
    this.notifier = new MetadataNotifier({
      onPresence: (radioName, title) => {
        this.deps.onStatusChange?.({ radioName, title });
      },
      onNotice: (radioName, title) => {
        if (!this.noticeChannelId) return;
        this.deps.onNotice?.(this.noticeChannelId, `Agora em **${radioName}**: ${title}`);
      },
    });
  }

  get active(): boolean {
    return this.notifier.radioName !== null;
  }

  get channelId(): string | null {
    return this.currentChannelId;
  }

  get textChannelId(): string | null {
    return this.noticeChannelId;
  }

  get radioName(): string | null {
    return this.notifier.radioName;
  }

  get title(): string | null {
    return this.notifier.title;
  }

  async play(req: PlayRequest): Promise<boolean> {
    const token = ++this.playToken;
    this.stopAudioProcess();

    const controller = new AbortController();
    let streamAbort: (() => void) | null = null;
    this.activeAbort = () => {
      controller.abort();
      streamAbort?.();
    };

    const opened = await this.deps.openStream(
      req.url,
      (title) => {
        if (token !== this.playToken) return;
        this.notifier.handleTitle(title);
      },
      controller.signal,
    );

    if (token !== this.playToken) {
      if (opened.kind === "pipe") opened.abort();
      return false;
    }

    if (opened.kind === "pipe") {
      streamAbort = opened.abort;
    }

    let connection: VoiceConnection;
    try {
      connection = await this.ensureConnection(req.voice, token);
    } catch (err) {
      if (opened.kind === "pipe") opened.abort();
      if (token === this.playToken) this.activeAbort = null;
      throw err;
    }

    if (token !== this.playToken) {
      if (opened.kind === "pipe") opened.abort();
      return false;
    }

    const player = this.ensurePlayer(connection);
    const source =
      opened.kind === "hls" ? { kind: "hls" as const, url: opened.url } : { kind: "pipe" as const };

    const proc = this.deps.spawnFfmpeg(source);
    if (token !== this.playToken) {
      if (opened.kind === "pipe") opened.abort();
      this.deps.killFfmpeg(proc);
      return false;
    }

    this.ffmpegProc = proc;
    this.noticeChannelId = req.textChannelId;
    this.notifier.setRadio(req.name);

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

    if (opened.kind === "pipe" && proc.stdin) {
      opened.audioStream.on("error", () => {
        if (!controller.signal.aborted && this.ffmpegProc === proc) {
          proc.stdin?.destroy();
        }
      });
      proc.stdin.on("error", () => {
        // ffmpeg closed stdin before upstream ended
      });
      opened.audioStream.pipe(proc.stdin);
    }

    if (!proc.stdout) {
      this.stopAudioProcess();
      throw new Error("ffmpeg não expos stdout para leitura de áudio.");
    }

    const resource = this.deps.createResource(proc.stdout);
    player.play(resource);
    this.deps.logger.info(`Tocando "${req.name}" no canal ${req.voice.channelId}`);
    return true;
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
    this.noticeChannelId = null;
    this.notifier.clear();
    this.deps.onStatusChange?.(null);
  }
}
