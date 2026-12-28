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
import { IdleTimer } from "./idle-timer.js";
import { MetadataNotifier } from "./metadata-notifier.js";
import { RECONNECT_DELAYS_MS, ReconnectScheduler } from "./reconnect.js";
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
  idleTimeoutMs: number;
  reconnectDelaysMs: readonly number[];
  stabilizeAfterMs: number;
  onStatusChange?: (status: { radioName: string; title: string | null } | null) => void;
  onNotice?: (textChannelId: string, message: string) => void;
  logger: Logger;
}

const DEFAULT_READY_TIMEOUT_MS = 15_000;
const DEFAULT_DISCONNECT_GRACE_MS = 5_000;
const DEFAULT_IDLE_TIMEOUT_MS = 90_000;
const DEFAULT_STABILIZE_AFTER_MS = 15_000;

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
    idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
    reconnectDelaysMs: RECONNECT_DELAYS_MS,
    stabilizeAfterMs: DEFAULT_STABILIZE_AFTER_MS,
    onStatusChange,
    onNotice,
    logger,
  };
}

export class RadioSession {
  private readonly deps: RadioSessionDeps;
  private readonly notifier: MetadataNotifier;
  private readonly idleTimer: IdleTimer;
  private readonly reconnect: ReconnectScheduler;
  private stabilizeTimer: NodeJS.Timeout | null = null;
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
    this.idleTimer = new IdleTimer(this.deps.idleTimeoutMs, () => {
      if (!this.active && !this.currentChannelId) return;
      const channelId = this.noticeChannelId;
      this.deps.logger.info("Canal vazio pelo tempo limite; encerrando sessão.");
      this.stop();
      if (channelId) {
        this.deps.onNotice?.(channelId, "Saí do canal de voz por inatividade (sem ouvintes).");
      }
    });
    this.reconnect = new ReconnectScheduler(this.deps.reconnectDelaysMs);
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

  updateHumanCount(count: number): void {
    if (!this.active && !this.currentChannelId) return;
    this.idleTimer.updateHumanCount(count);
  }

  handleManualDisconnect(): void {
    if (!this.active && !this.currentChannelId) return;
    this.deps.logger.info("Bot desconectado manualmente do canal de voz; encerrando sessão.");
    this.stop();
  }

  async play(req: PlayRequest): Promise<boolean> {
    const token = ++this.playToken;
    this.clearStabilizeTimer();
    this.reconnect.cancel();
    this.stopAudioProcess();

    const started = await this.startPipeline(req, token, true);
    return started;
  }

  private async startPipeline(
    req: PlayRequest,
    token: number,
    isInitial: boolean,
  ): Promise<boolean> {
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
      connection = isInitial
        ? await this.ensureConnection(req.voice, token)
        : this.requireConnection();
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
    if (isInitial) {
      this.idleTimer.cancel();
      this.notifier.setRadio(req.name);
    }

    const handleStreamDrop = (reason: string) => {
      if (token !== this.playToken || this.ffmpegProc !== proc) return;
      this.deps.logger.warn(`Stream interrompido (${req.name}): ${reason}`);
      this.scheduleReconnect(req, token);
    };

    proc.once("error", (err) => {
      handleStreamDrop(`erro no ffmpeg: ${err.message}`);
    });
    proc.once("exit", (code) => {
      if (code === null || code !== 0) {
        handleStreamDrop(`ffmpeg encerrou com código ${code}`);
      } else {
        handleStreamDrop("ffmpeg encerrou inesperadamente");
      }
    });

    if (proc.stderr) {
      proc.stderr.on("data", (chunk: Buffer) => {
        const msg = chunk.toString("utf8").trim();
        if (msg) this.deps.logger.debug(`ffmpeg[${req.name}]: ${msg}`);
      });
    }

    if (opened.kind === "pipe" && proc.stdin) {
      opened.audioStream.on("error", (err) => {
        if (!controller.signal.aborted && this.ffmpegProc === proc) {
          proc.stdin?.destroy();
          handleStreamDrop(`erro no stream: ${err.message}`);
        }
      });
      opened.audioStream.on("end", () => {
        if (!controller.signal.aborted && this.ffmpegProc === proc) {
          handleStreamDrop("stream encerrado pelo servidor");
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
    this.scheduleStabilizeReset(token);
    this.deps.logger.info(`Tocando "${req.name}" no canal ${req.voice.channelId}`);
    return true;
  }

  private scheduleStabilizeReset(token: number): void {
    this.clearStabilizeTimer();
    this.stabilizeTimer = setTimeout(() => {
      this.stabilizeTimer = null;
      if (token === this.playToken && this.ffmpegProc) {
        this.reconnect.reset();
      }
    }, this.deps.stabilizeAfterMs);
  }

  private clearStabilizeTimer(): void {
    if (this.stabilizeTimer !== null) {
      clearTimeout(this.stabilizeTimer);
      this.stabilizeTimer = null;
    }
  }

  private scheduleReconnect(req: PlayRequest, token: number): void {
    this.clearStabilizeTimer();
    this.stopAudioProcess();

    const scheduled = this.reconnect.schedule(() => {
      if (token !== this.playToken || !this.connection) return;
      this.deps.logger.info(
        `Tentativa de reconexão ${this.reconnect.attemptsMade} para "${req.name}"...`,
      );
      this.startPipeline(req, token, false).catch((err: unknown) => {
        if (token !== this.playToken) return;
        const msg = err instanceof Error ? err.message : String(err);
        this.deps.logger.warn(`Falha ao reconectar "${req.name}": ${msg}`);
        this.scheduleReconnect(req, token);
      });
    });

    if (!scheduled) {
      const channelId = this.noticeChannelId;
      this.deps.logger.error(`Reconexão esgotada para "${req.name}". Encerrando sessão.`);
      this.stop();
      if (channelId) {
        this.deps.onNotice?.(channelId, `**${req.name}** caiu.`);
      }
    }
  }

  private requireConnection(): VoiceConnection {
    if (!this.connection) {
      throw new Error("Conexão de voz não está mais ativa.");
    }
    return this.connection;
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
    this.clearStabilizeTimer();
    this.idleTimer.cancel();
    this.reconnect.cancel();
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
