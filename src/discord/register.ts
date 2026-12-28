import { pathToFileURL } from "node:url";
import { REST, Routes, SlashCommandBuilder } from "discord.js";
import { loadConfig } from "../config.js";

export function buildCommands() {
  const play = new SlashCommandBuilder()
    .setName("play")
    .setDescription("Toca uma rádio no seu canal de voz (requer cargo DJ)")
    .addStringOption((opt) =>
      opt
        .setName("radio")
        .setDescription("Nome de uma rádio cadastrada")
        .setAutocomplete(true)
        .setRequired(false),
    )
    .addStringOption((opt) =>
      opt.setName("url").setDescription("URL direta de stream (http/https)").setRequired(false),
    );

  const stop = new SlashCommandBuilder()
    .setName("stop")
    .setDescription("Para a reprodução e sai do canal de voz (requer cargo DJ)");

  return [play.toJSON(), stop.toJSON()];
}

export async function registerGuildCommands(
  token: string,
  clientId: string,
  guildId: string,
): Promise<void> {
  const rest = new REST({ version: "10" }).setToken(token);
  await rest.put(Routes.applicationGuildCommands(clientId, guildId), {
    body: buildCommands(),
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const config = loadConfig();
  const rest = new REST({ version: "10" }).setToken(config.discordToken);
  const app = (await rest.get(Routes.currentApplication())) as { id: string };
  await registerGuildCommands(config.discordToken, app.id, config.guildId);
  console.log(`Comandos registrados no servidor ${config.guildId}.`);
}
