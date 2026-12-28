import { describe, expect, it } from "vitest";
import { hasDjRole } from "../src/discord/auth.js";

describe("hasDjRole", () => {
  it("autoriza membro com cargo DJ no cache", () => {
    const member = {
      roles: {
        cache: {
          has: (id: string) => id === "dj-role",
        },
      },
    };
    expect(hasDjRole(member, "dj-role")).toBe(true);
    expect(hasDjRole(member, "other-role")).toBe(false);
  });

  it("autoriza membro com lista de IDs de cargos", () => {
    expect(hasDjRole({ roles: ["a", "dj-role"] }, "dj-role")).toBe(true);
    expect(hasDjRole({ roles: ["a", "b"] }, "dj-role")).toBe(false);
  });

  it("nega quando membro é nulo ou indefinido", () => {
    expect(hasDjRole(null, "dj-role")).toBe(false);
    expect(hasDjRole(undefined, "dj-role")).toBe(false);
  });
});
