import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DuplicateRadioError, RadioRepository } from "../src/db/radios.js";

describe("RadioRepository", () => {
  let dir: string;
  let repo: RadioRepository;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "radio-db-test-"));
    repo = new RadioRepository(join(dir, "radio.db"));
  });

  afterEach(() => {
    repo.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("faz seed apenas quando a tabela está vazia", () => {
    const entries = [
      { name: "Antena 1", url: "https://example.com/antena1" },
      { name: "Alpha FM", url: "https://example.com/alpha" },
    ];
    expect(repo.seedIfEmpty(entries)).toBe(2);
    expect(repo.seedIfEmpty(entries)).toBe(0);
    expect(repo.list()).toHaveLength(2);
  });

  it("faz CRUD e impede nome duplicado case-insensitive", () => {
    const created = repo.add("Kiss FM", "https://example.com/kiss", "user-1");
    expect(created.name).toBe("Kiss FM");
    expect(repo.findByName("kiss fm")?.id).toBe(created.id);

    expect(() => repo.add("KISS FM", "https://example.com/other", "user-2")).toThrow(
      DuplicateRadioError,
    );

    expect(repo.remove("kiss fm")).toBe(true);
    expect(repo.remove("kiss fm")).toBe(false);
    expect(repo.findByName("Kiss FM")).toBeUndefined();
  });

  it("busca por prefixo/substring case-insensitive com limite máximo de 25", () => {
    for (let i = 1; i <= 30; i += 1) {
      repo.add(`Rádio ${String(i).padStart(2, "0")}`, `https://example.com/${i}`, null);
    }
    repo.add("Rock FM", "https://example.com/rock", null);

    expect(repo.searchByPrefix("", 50)).toHaveLength(25);
    expect(repo.searchByPrefix("rock")).toHaveLength(1);
    expect(repo.searchByPrefix("rádio 0")).toHaveLength(9);
  });

  it("abre banco em disco com journal_mode=wal", () => {
    const check = new DatabaseSync(join(dir, "radio.db"), { readOnly: true });
    try {
      const row = check.prepare("PRAGMA journal_mode;").get() as { journal_mode: string };
      expect(row.journal_mode.toLowerCase()).toBe("wal");
    } finally {
      check.close();
    }
  });
});
