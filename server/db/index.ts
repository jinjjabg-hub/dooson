import Database from "better-sqlite3";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type DB = Database.Database;

const MIGRATIONS_DIR = join(import.meta.dirname, "migrations");

/** DB를 열고 아직 적용하지 않은 마이그레이션을 순서대로 적용한다. ':memory:'는 테스트용. */
export function openDb(path: string): DB {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  migrate(db);
  return db;
}

export function migrate(db: DB): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  const applied = new Set(
    (db.prepare("SELECT name FROM schema_migrations").all() as { name: string }[]).map((r) => r.name),
  );
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    // 표를 새로 만들어 옮기는 마이그레이션은 첫 줄에 이 표시를 둔다. 외래 키를 잠시 꺼야
    // 옛 표를 지울 때 그 표를 가리키던 기록(예: 부재중 → 문자)이 비워지지 않는다.
    const rebuild = sql.startsWith("-- foreign_keys: off");
    if (rebuild) db.pragma("foreign_keys = OFF");
    try {
      db.transaction(() => {
        db.exec(sql);
        if (rebuild) {
          const broken = db.pragma("foreign_key_check") as unknown[];
          if (broken.length) throw new Error(`${file}: 외래 키가 맞지 않는 기록 ${broken.length}건`);
        }
        db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)").run(
          file,
          new Date().toISOString(),
        );
      })();
    } finally {
      if (rebuild) db.pragma("foreign_keys = ON");
    }
  }
}

/** 현재 시각(UTC ISO). DB 기록 시각에 쓴다. */
export function nowIso(): string {
  return new Date().toISOString();
}
