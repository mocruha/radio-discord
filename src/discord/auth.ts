import type { GuildMember } from "discord.js";

export const DJ_ONLY_MESSAGE = "Você precisa do cargo DJ para usar este comando.";

export interface RoleCheckableMember {
  roles: { cache: { has(roleId: string): boolean } } | readonly string[];
}

export function hasDjRole(
  member: RoleCheckableMember | GuildMember | null | undefined,
  djRoleId: string,
): boolean {
  if (!member) return false;
  if (Array.isArray(member.roles)) {
    return member.roles.includes(djRoleId);
  }
  return "cache" in member.roles && member.roles.cache.has(djRoleId);
}
