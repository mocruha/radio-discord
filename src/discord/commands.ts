import {
  type AutocompleteInteraction,
  ChannelType,
  type ChatInputCommandInteraction,
  type GuildMember,
  type Interaction,
  MessageFlags,
  PermissionFlagsBits,
} from "discord.js";
import type { Logger } from "../config.js";
import type { RadioRepository } from "../db/radios.js";
import type { RadioSession } from "../player/session.js";
import { DJ_ONLY_MESSAGE, hasDjRole } from "./auth.js";

export interface CommandContext {
  guildId: string;
  djRoleId: string;
  radios: RadioRepository;
  session: RadioSession;
  logger: Logger;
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
  if (focused.name !== "radio") {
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
    targetName = rawUrl as string;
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
  }
}
