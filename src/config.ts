import { spawnSync } from "node:child_process";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface Config {
  discordToken: string;
  guildId: string;
  djRoleId: string;
  dbPath: string;
  idleTimeoutS: number;
  logLevel: LogLevel;
}

const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];
const LOG_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const missing: string[] = [];

  const readRequired = (key: string): string => {
    const val = env[key]?.trim();
    if (!val) {
      missing.push(key);
      return "";
    }
    return val;
  };

  const discordToken = readRequired("DISCORD_TOKEN");
  const guildId = readRequired("GUILD_ID");
  const djRoleId = readRequired("DJ_ROLE_ID");

  if (missing.length > 0) {
    throw new Error(`Variáveis de ambiente obrigatórias ausentes: ${missing.join(", ")}`);
  }

  const dbPath = env.DB_PATH?.trim() || "/data/radio.db";

  const rawTimeout = env.IDLE_TIMEOUT_S?.trim();
  let idleTimeoutS = 90;
  if (rawTimeout !== undefined && rawTimeout !== "") {
    if (!/^\d+$/.test(rawTimeout)) {
      throw new Error(`IDLE_TIMEOUT_S inválido: "${rawTimeout}" (esperado inteiro positivo)`);
    }
    idleTimeoutS = Number(rawTimeout);
    if (!Number.isSafeInteger(idleTimeoutS) || idleTimeoutS <= 0) {
      throw new Error(`IDLE_TIMEOUT_S inválido: "${rawTimeout}" (esperado inteiro positivo)`);
    }
  }

  const rawLevel = env.LOG_LEVEL?.trim().toLowerCase() || "info";
  if (!LOG_LEVELS.includes(rawLevel as LogLevel)) {
    throw new Error(`LOG_LEVEL inválido: "${rawLevel}" (use: ${LOG_LEVELS.join(", ")})`);
  }

  return {
    discordToken,
    guildId,
    djRoleId,
    dbPath,
    idleTimeoutS,
    logLevel: rawLevel as LogLevel,
  };
}

export type SpawnSyncFn = (
  command: string,
  args: readonly string[],
  options: { stdio: "ignore" },
) => { error?: Error; status: number | null };

export function assertFfmpegAvailable(spawnSyncFn: SpawnSyncFn = spawnSync): void {
  const result = spawnSyncFn("ffmpeg", ["-version"], { stdio: "ignore" });
  if (result.error || result.status !== 0) {
    const detail = result.error ? result.error.message : `exit ${result.status}`;
    throw new Error(`ffmpeg não encontrado ou indisponível no ambiente (${detail}).`);
  }
}

export interface Logger {
  debug(msg: string, ...args: unknown[]): void;
  info(msg: string, ...args: unknown[]): void;
  warn(msg: string, ...args: unknown[]): void;
  error(msg: string, ...args: unknown[]): void;
}

export function createLogger(level: LogLevel): Logger {
  const min = LOG_ORDER[level];
  const emit = (target: LogLevel, msg: string, args: unknown[]) => {
    if (LOG_ORDER[target] < min) return;
    const line = `[${new Date().toISOString()}] [${target.toUpperCase()}] ${msg}`;
    if (target === "error") console.error(line, ...args);
    else if (target === "warn") console.warn(line, ...args);
    else console.log(line, ...args);
  };
  return {
    debug: (msg, ...args) => emit("debug", msg, args),
    info: (msg, ...args) => emit("info", msg, args),
    warn: (msg, ...args) => emit("warn", msg, args),
    error: (msg, ...args) => emit("error", msg, args),
  };
}
