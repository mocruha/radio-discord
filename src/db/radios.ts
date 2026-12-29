import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface RadioRecord {
  id: number;
  name: string;
  url: string;
  addedBy: string | null;
  createdAt: string;
}

export interface SeedRadioEntry {
  name: string;
  url: string;
}

export class DuplicateRadioError extends Error {
  constructor(name: string) {
    super(`Já existe uma rádio cadastrada com o nome "${name}".`);
    this.name = "DuplicateRadioError";
  }
}

interface RawRadioRow {
  id: number;
  name: string;
  url: string;
  added_by: string | null;
  created_at: string;
}

function mapRow(row: RawRadioRow): RadioRecord {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    addedBy: row.added_by,
    createdAt: row.created_at,
  };
}

export class RadioRepository {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS radios (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
        url        TEXT NOT NULL,
        added_by   TEXT,
        created_at TEXT NOT NULL
      );
    `);
  }

  seedIfEmpty(entries: readonly SeedRadioEntry[]): number {
    const row = this.db.prepare("SELECT COUNT(*) AS total FROM radios").get() as { total: number };
    if (row.total > 0) return 0;

    const stmt = this.db.prepare(
      "INSERT INTO radios (name, url, added_by, created_at) VALUES (?, ?, ?, ?)",
    );
    const now = new Date().toISOString();
    let inserted = 0;
    for (const entry of entries) {
      stmt.run(entry.name.trim(), entry.url.trim(), null, now);
      inserted += 1;
    }
    return inserted;
  }

  list(): RadioRecord[] {
    const rows = this.db
      .prepare(
        "SELECT id, name, url, added_by, created_at FROM radios ORDER BY name COLLATE NOCASE",
      )
      .all() as unknown as RawRadioRow[];
    return rows.map(mapRow);
  }

  findByName(name: string): RadioRecord | undefined {
    const row = this.db
      .prepare(
        "SELECT id, name, url, added_by, created_at FROM radios WHERE name = ? COLLATE NOCASE",
      )
      .get(name.trim()) as unknown as RawRadioRow | undefined;
    return row ? mapRow(row) : undefined;
  }

  searchByPrefix(query: string, limit = 25): RadioRecord[] {
    const cap = Math.max(1, Math.min(25, limit));
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) {
      const rows = this.db
        .prepare(
          "SELECT id, name, url, added_by, created_at FROM radios ORDER BY name COLLATE NOCASE LIMIT ?",
        )
        .all(cap) as unknown as RawRadioRow[];
      return rows.map(mapRow);
    }

    const escaped = trimmed.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
    const rows = this.db
      .prepare(
        `SELECT id, name, url, added_by, created_at
         FROM radios
         WHERE lower(name) LIKE ? ESCAPE '\\'
         ORDER BY
           CASE WHEN lower(name) LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
           name COLLATE NOCASE
         LIMIT ?`,
      )
      .all(`%${escaped}%`, `${escaped}%`, cap) as unknown as RawRadioRow[];
    return rows.map(mapRow);
  }

  add(name: string, url: string, addedBy: string | null): RadioRecord {
    const cleanName = name.trim();
    const cleanUrl = url.trim();
    const createdAt = new Date().toISOString();
    try {
      const result = this.db
        .prepare("INSERT INTO radios (name, url, added_by, created_at) VALUES (?, ?, ?, ?)")
        .run(cleanName, cleanUrl, addedBy, createdAt);
      return {
        id: Number(result.lastInsertRowid),
        name: cleanName,
        url: cleanUrl,
        addedBy,
        createdAt,
      };
    } catch (err) {
      if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
        throw new DuplicateRadioError(cleanName);
      }
      throw err;
    }
  }

  remove(name: string): boolean {
    const result = this.db
      .prepare("DELETE FROM radios WHERE name = ? COLLATE NOCASE")
      .run(name.trim());
    return Number(result.changes) > 0;
  }

  close(): void {
    this.db.close();
  }
}
