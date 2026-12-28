import { describe, expect, it } from "vitest";
import { assertFfmpegAvailable, loadConfig } from "../src/config.js";

const validEnv = {
  DISCORD_TOKEN: "fake-token",
  GUILD_ID: "123456",
  DJ_ROLE_ID: "789012",
};

describe("loadConfig", () => {
  it("carrega valores obrigatórios e aplica defaults", () => {
    const cfg = loadConfig(validEnv);
    expect(cfg).toEqual({
      discordToken: "fake-token",
      guildId: "123456",
      djRoleId: "789012",
      dbPath: "/data/radio.db",
      idleTimeoutS: 90,
      logLevel: "info",
    });
  });

  it("aceita sobrescrita das variáveis opcionais", () => {
    const cfg = loadConfig({
      ...validEnv,
      DB_PATH: "./local.db",
      IDLE_TIMEOUT_S: "120",
      LOG_LEVEL: "DEBUG",
    });
    expect(cfg.dbPath).toBe("./local.db");
    expect(cfg.idleTimeoutS).toBe(120);
    expect(cfg.logLevel).toBe("debug");
  });

  it("falha listando todas as obrigatórias ausentes", () => {
    expect(() => loadConfig({})).toThrow(/DISCORD_TOKEN.*GUILD_ID.*DJ_ROLE_ID/);
  });

  it("rejeita IDLE_TIMEOUT_S inválido", () => {
    expect(() => loadConfig({ ...validEnv, IDLE_TIMEOUT_S: "0" })).toThrow(/IDLE_TIMEOUT_S/);
    expect(() => loadConfig({ ...validEnv, IDLE_TIMEOUT_S: "-5" })).toThrow(/IDLE_TIMEOUT_S/);
    expect(() => loadConfig({ ...validEnv, IDLE_TIMEOUT_S: "abc" })).toThrow(/IDLE_TIMEOUT_S/);
  });

  it("rejeita LOG_LEVEL inválido", () => {
    expect(() => loadConfig({ ...validEnv, LOG_LEVEL: "verbose" })).toThrow(/LOG_LEVEL/);
  });
});

describe("assertFfmpegAvailable", () => {
  it("passa quando ffmpeg retorna status 0", () => {
    expect(() => assertFfmpegAvailable(() => ({ status: 0 }))).not.toThrow();
  });

  it("lança erro quando ffmpeg não existe", () => {
    expect(() =>
      assertFfmpegAvailable(() => ({ error: new Error("ENOENT"), status: null })),
    ).toThrow(/ffmpeg/);
  });

  it("lança erro quando ffmpeg retorna status não-zero", () => {
    expect(() => assertFfmpegAvailable(() => ({ status: 1 }))).toThrow(/exit 1/);
  });
});
