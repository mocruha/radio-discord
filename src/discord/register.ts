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

  const radios = new SlashCommandBuilder()
    .setName("radios")
    .setDescription("Lista as rádios cadastradas no servidor");

  const nowplaying = new SlashCommandBuilder()
    .setName("nowplaying")
    .setDescription("Mostra a rádio e a música tocando agora");

  const radio = new SlashCommandBuilder()
    .setName("radio")
    .setDescription("Gerencia a lista de rádios do servidor (requer cargo DJ)")
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("Adiciona uma nova rádio à lista")
        .addStringOption((opt) =>
          opt.setName("nome").setDescription("Nome da rádio").setRequired(true),
        )
        .addStringOption((opt) =>
          opt.setName("url").setDescription("URL do stream (http/https)").setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove uma rádio da lista")
        .addStringOption((opt) =>
          opt
            .setName("nome")
            .setDescription("Nome da rádio cadastrada")
            .setAutocomplete(true)
            .setRequired(true),
        ),
    );

  return [play.toJSON(), stop.toJSON(), radios.toJSON(), nowplaying.toJSON(), radio.toJSON()];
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
