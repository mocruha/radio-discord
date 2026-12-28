import {
  type AutocompleteInteraction,
  ChannelType,
  type ChatInputCommandInteraction,
  EmbedBuilder,
  type GuildMember,
  type Interaction,
  MessageFlags,
  PermissionFlagsBits,
} from "discord.js";
import type { Logger } from "../config.js";
import { DuplicateRadioError, type RadioRepository } from "../db/radios.js";
import type { RadioSession } from "../player/session.js";
import { validateStreamUrl } from "../stream/url-validator.js";
import { DJ_ONLY_MESSAGE, hasDjRole } from "./auth.js";

export interface CommandContext {
  guildId: string;
  djRoleId: string;
  radios: RadioRepository;
  session: RadioSession;
  logger: Logger;
  validateUrl?: typeof validateStreamUrl;
}

async function replyEphemeral(
  interaction: ChatInputCommandInteraction,
  content: string,
): Promise<void> {
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply({ content });
  } else {
    await interaction.reply({ content, flags: MessageFlags.Ephemeral });
  }
}

export async function handleAutocomplete(
  interaction: AutocompleteInteraction,
  ctx: CommandContext,
): Promise<void> {
  const focused = interaction.options.getFocused(true);
  const isPlayRadio = interaction.commandName === "play" && focused.name === "radio";
  const isRemoveRadio = interaction.commandName === "radio" && focused.name === "nome";
  if (!isPlayRadio && !isRemoveRadio) {
    await interaction.respond([]);
    return;
  }
  const matches = ctx.radios.searchByPrefix(focused.value, 25);
  await interaction.respond(matches.map((r) => ({ name: r.name, value: r.name })));
}

async function handlePlay(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  const member = interaction.member as GuildMember | null;
  if (!hasDjRole(member, ctx.djRoleId)) {
    await replyEphemeral(interaction, DJ_ONLY_MESSAGE);
    return;
  }

  const radioName = interaction.options.getString("radio")?.trim() || null;
  const rawUrl = interaction.options.getString("url")?.trim() || null;
  if ((radioName && rawUrl) || (!radioName && !rawUrl)) {
    await replyEphemeral(
      interaction,
      "Informe exatamente uma opção: `radio` (da lista) ou `url` (link direto).",
    );
    return;
  }

  const voiceChannel = member?.voice.channel;
  if (!voiceChannel || voiceChannel.type !== ChannelType.GuildVoice) {
    await replyEphemeral(interaction, "Entre em um canal de voz comum antes de usar `/play`.");
    return;
  }

  const me = interaction.guild?.members.me;
  const perms = me ? voiceChannel.permissionsFor(me) : null;
  if (!perms?.has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
    await replyEphemeral(
      interaction,
      "Não tenho permissão para conectar e falar nesse canal de voz.",
    );
    return;
  }

  let targetName: string;
  let targetUrl: string;
  if (radioName) {
    const found = ctx.radios.findByName(radioName);
    if (!found) {
      await replyEphemeral(interaction, `Rádio "${radioName}" não encontrada.`);
      return;
    }
    targetName = found.name;
    targetUrl = found.url;
  } else {
    targetUrl = rawUrl as string;
    try {
      const parsed = new URL(targetUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        await replyEphemeral(interaction, "A URL precisa começar com `http://` ou `https://`.");
        return;
      }
      targetName = parsed.host;
    } catch {
      await replyEphemeral(interaction, "URL inválida.");
      return;
    }
  }

  await interaction.deferReply();

  try {
    const started = await ctx.session.play({
      name: targetName,
      url: targetUrl,
      voice: {
        guildId: voiceChannel.guild.id,
        channelId: voiceChannel.id,
        adapterCreator: voiceChannel.guild.voiceAdapterCreator,
      },
      textChannelId: interaction.channelId,
    });
    if (!started) {
      await interaction.editReply("Troca substituída por outro comando `/play`.");
      return;
    }
    await interaction.editReply(`Tocando **${targetName}** em <#${voiceChannel.id}>.`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.logger.error(`Falha em /play: ${msg}`);
    await interaction.editReply(`Não foi possível tocar **${targetName}**: ${msg}`);
  }
}

async function handleStop(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  const member = interaction.member as GuildMember | null;
  if (!hasDjRole(member, ctx.djRoleId)) {
    await replyEphemeral(interaction, DJ_ONLY_MESSAGE);
    return;
  }

  if (!ctx.session.active && !ctx.session.channelId) {
    await replyEphemeral(interaction, "Não há nenhuma rádio tocando no momento.");
    return;
  }

  ctx.session.stop();
  await interaction.reply("Reprodução encerrada. Saí do canal de voz.");
}

async function handleRadios(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  const list = ctx.radios.list();
  if (list.length === 0) {
    await interaction.reply("Nenhuma rádio cadastrada ainda.");
    return;
  }

  const lines = list.map((r) => {
    let host = r.url;
    try {
      host = new URL(r.url).host;
    } catch {
      // keep raw value
    }
    return `• **${r.name}** — \`${host}\``;
  });

  const embed = new EmbedBuilder()
    .setTitle("Rádios disponíveis")
    .setDescription(lines.join("\n"))
    .setFooter({ text: `${list.length} rádio(s) cadastrada(s)` });

  await interaction.reply({ embeds: [embed] });
}

async function handleNowPlaying(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  if (!ctx.session.active || !ctx.session.radioName) {
    await interaction.reply("Nenhuma rádio está tocando no momento.");
    return;
  }

  const title = ctx.session.title ?? "sem metadado";
  const embed = new EmbedBuilder()
    .setTitle(`Ouvindo: ${ctx.session.radioName}`)
    .setDescription(title);

  await interaction.reply({ embeds: [embed] });
}

async function handleRadioManage(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  const member = interaction.member as GuildMember | null;
  if (!hasDjRole(member, ctx.djRoleId)) {
    await replyEphemeral(interaction, DJ_ONLY_MESSAGE);
    return;
  }

  const sub = interaction.options.getSubcommand();
  if (sub === "add") {
    const name = interaction.options.getString("nome", true).trim();
    const url = interaction.options.getString("url", true).trim();
    if (!name) {
      await replyEphemeral(interaction, "Informe um nome válido para a rádio.");
      return;
    }

    if (ctx.radios.findByName(name)) {
      await replyEphemeral(interaction, `Já existe uma rádio cadastrada com o nome "${name}".`);
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const validator = ctx.validateUrl ?? validateStreamUrl;
    try {
      const validated = await validator(url);
      await validated.response.body?.cancel().catch(() => {});
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await interaction.editReply(`URL recusada: ${msg}`);
      return;
    }

    try {
      const created = ctx.radios.add(name, url, interaction.user.id);
      await interaction.editReply(`Rádio **${created.name}** adicionada com sucesso.`);
    } catch (err) {
      if (err instanceof DuplicateRadioError) {
        await interaction.editReply(err.message);
        return;
      }
      throw err;
    }
    return;
  }

  if (sub === "remove") {
    const name = interaction.options.getString("nome", true).trim();
    const removed = ctx.radios.remove(name);
    if (!removed) {
      await replyEphemeral(interaction, `Rádio "${name}" não encontrada.`);
      return;
    }
    await interaction.reply({
      content: `Rádio **${name}** removida da lista.`,
      flags: MessageFlags.Ephemeral,
    });
  }
}

export async function handleInteraction(
  interaction: Interaction,
  ctx: CommandContext,
): Promise<void> {
  if (interaction.guildId !== ctx.guildId) return;

  if (interaction.isAutocomplete()) {
    await handleAutocomplete(interaction, ctx);
    return;
  }

  if (!interaction.isChatInputCommand()) return;

  if (interaction.commandName === "play") {
    await handlePlay(interaction, ctx);
  } else if (interaction.commandName === "stop") {
    await handleStop(interaction, ctx);
  } else if (interaction.commandName === "radios") {
    await handleRadios(interaction, ctx);
  } else if (interaction.commandName === "nowplaying") {
    await handleNowPlaying(interaction, ctx);
  } else if (interaction.commandName === "radio") {
    await handleRadioManage(interaction, ctx);
  }
}
