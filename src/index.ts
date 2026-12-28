import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ActivityType, Client, Events, GatewayIntentBits } from "discord.js";
import { assertFfmpegAvailable, createLogger, loadConfig } from "./config.js";
import { RadioRepository, type SeedRadioEntry } from "./db/radios.js";
import { handleInteraction } from "./discord/commands.js";
import { registerGuildCommands } from "./discord/register.js";
import { RadioSession } from "./player/session.js";

function loadSeedRadios(): SeedRadioEntry[] {
  const seedPath = resolve(process.cwd(), "seed-radios.json");
  const raw = readFileSync(seedPath, "utf8");
  return JSON.parse(raw) as SeedRadioEntry[];
}

function main(): void {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  assertFfmpegAvailable();

  const radios = new RadioRepository(config.dbPath);
  const seeded = radios.seedIfEmpty(loadSeedRadios());
  if (seeded > 0) {
    logger.info(`Banco inicializado com ${seeded} rádios de seed.`);
  }

  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });

  const sendNotice = (textChannelId: string, message: string) => {
    const channel = client.channels.cache.get(textChannelId);
    if (!channel?.isSendable()) return;
    channel.send(message).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`Falha ao enviar aviso no canal ${textChannelId}: ${msg}`);
    });
  };

  const session = new RadioSession({
    logger,
    idleTimeoutMs: config.idleTimeoutS * 1_000,
    onStatusChange: (status) => {
      if (!client.user) return;
      if (!status) {
        client.user.setPresence({ activities: [] });
        return;
      }
      const text = status.title ? `${status.radioName} — ${status.title}` : status.radioName;
      client.user.setPresence({
        activities: [{ name: text, type: ActivityType.Listening }],
      });
    },
    onNotice: sendNotice,
  });

  client.once(Events.ClientReady, async (readyClient) => {
    logger.info(`Conectado como ${readyClient.user.tag}`);
    try {
      await registerGuildCommands(config.discordToken, readyClient.user.id, config.guildId);
      logger.info(`Comandos registrados no servidor ${config.guildId}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`Erro ao registrar comandos: ${msg}`);
    }
  });

  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    if (oldState.guild.id !== config.guildId) return;

    if (client.user && oldState.id === client.user.id && !newState.channelId) {
      session.handleManualDisconnect();
      return;
    }

    const botChannelId = session.channelId;
    if (!botChannelId) return;
    if (oldState.channelId !== botChannelId && newState.channelId !== botChannelId) return;

    const channel = oldState.guild.channels.cache.get(botChannelId);
    if (!channel?.isVoiceBased()) return;
    const humanCount = channel.members.filter((m) => !m.user.bot).size;
    session.updateHumanCount(humanCount);
  });

  client.on(Events.InteractionCreate, (interaction) => {
    handleInteraction(interaction, {
      guildId: config.guildId,
      djRoleId: config.djRoleId,
      radios,
      session,
      logger,
    }).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`Erro não tratado em interação: ${msg}`);
    });
  });

  const shutdown = (signal: string) => {
    logger.info(`Recebido ${signal}; encerrando.`);
    session.stop();
    radios.close();
    client.destroy();
    process.exit(0);
  };

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));

  client.login(config.discordToken).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`Falha ao autenticar no Discord: ${msg}`);
    radios.close();
    process.exit(1);
  });
}

main();
