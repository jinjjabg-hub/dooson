// 시술 메뉴. 지운 메뉴도 지난 예약 기록을 위해 남겨 두고 active=0으로만 바꾼다.

import type { DB } from "../db/index.ts";
import type { MenuItem } from "../../shared/types.ts";
import { AppError, type Deps } from "./deps.ts";

export interface MenuRow {
  id: number;
  branch_id: number;
  name: string;
  duration_min: number;
  price: number | null;
  retouch_days: number | null;
  aliases: string;
  web_bookable: number;
  active: number;
  sort: number;
}

export function toMenuItem(m: MenuRow): MenuItem {
  return {
    id: m.id,
    name: m.name,
    durationMin: m.duration_min,
    price: m.price,
    retouchDays: m.retouch_days,
    aliases: m.aliases,
    webBookable: !!m.web_bookable,
    active: !!m.active,
    sort: m.sort,
  };
}

export function menuRows(db: DB, branchId: number, activeOnly: boolean): MenuRow[] {
  return db
    .prepare(`SELECT * FROM menu_items WHERE branch_id = ? ${activeOnly ? "AND active = 1" : ""} ORDER BY sort, id`)
    .all(branchId) as MenuRow[];
}

export function getMenuRow(db: DB, branchId: number, id: number): MenuRow | undefined {
  return db.prepare("SELECT * FROM menu_items WHERE id = ? AND branch_id = ?").get(id, branchId) as MenuRow | undefined;
}

export interface MenuInput {
  name?: string;
  durationMin?: number;
  price?: number | null;
  retouchDays?: number | null;
  aliases?: string;
  webBookable?: boolean;
  active?: boolean;
}

function check(p: MenuInput): void {
  if (p.name !== undefined && (!p.name.trim() || p.name.trim().length > 30)) throw new AppError(400, "시술 이름은 1~30자로 해 주세요.");
  if (p.durationMin !== undefined && (!Number.isInteger(p.durationMin) || p.durationMin < 5 || p.durationMin > 720)) {
    throw new AppError(400, "걸리는 시간은 5~720분으로 해 주세요.");
  }
  if (p.price != null && (!Number.isInteger(p.price) || p.price < 0 || p.price > 10_000_000)) throw new AppError(400, "가격이 올바르지 않아요.");
  if (p.retouchDays != null && (!Number.isInteger(p.retouchDays) || p.retouchDays < 1 || p.retouchDays > 365)) {
    throw new AppError(400, "리터치 주기는 1~365일로 해 주세요.");
  }
  if (p.aliases !== undefined && p.aliases.length > 200) throw new AppError(400, "부르는 말이 너무 길어요.");
}

export function createMenuItem(deps: Deps, branchId: number, p: MenuInput): MenuItem {
  if (p.name === undefined || p.durationMin === undefined) throw new AppError(400, "시술 이름과 걸리는 시간을 써 주세요.");
  check(p);
  const sort = (deps.db.prepare("SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM menu_items WHERE branch_id = ?").get(branchId) as { n: number }).n;
  const id = Number(
    deps.db
      .prepare(
        "INSERT INTO menu_items (branch_id, name, duration_min, price, retouch_days, aliases, web_bookable, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(branchId, p.name.trim(), p.durationMin, p.price ?? null, p.retouchDays ?? null, (p.aliases ?? "").trim(), p.webBookable === false ? 0 : 1, sort)
      .lastInsertRowid,
  );
  deps.events.bump(branchId);
  return toMenuItem(getMenuRow(deps.db, branchId, id)!);
}

export function updateMenuItem(deps: Deps, branchId: number, id: number, p: MenuInput): MenuItem {
  if (!getMenuRow(deps.db, branchId, id)) throw new AppError(404, "없는 시술이에요.");
  check(p);
  const cols: [keyof MenuInput, string, (v: never) => string | number | null][] = [
    ["name", "name", (v: string) => v.trim()],
    ["durationMin", "duration_min", (v: number) => v],
    ["price", "price", (v: number | null) => v],
    ["retouchDays", "retouch_days", (v: number | null) => v],
    ["aliases", "aliases", (v: string) => v.trim()],
    ["webBookable", "web_bookable", (v: boolean) => (v ? 1 : 0)],
    ["active", "active", (v: boolean) => (v ? 1 : 0)],
  ];
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  for (const [key, col, conv] of cols) {
    if (p[key] === undefined) continue;
    sets.push(`${col} = ?`);
    vals.push(conv(p[key] as never));
  }
  if (sets.length) {
    deps.db.prepare(`UPDATE menu_items SET ${sets.join(", ")} WHERE id = ? AND branch_id = ?`).run(...vals, id, branchId);
    deps.events.bump(branchId);
  }
  return toMenuItem(getMenuRow(deps.db, branchId, id)!);
}

export function reorderMenu(deps: Deps, branchId: number, ids: number[]): void {
  const stmt = deps.db.prepare("UPDATE menu_items SET sort = ? WHERE id = ? AND branch_id = ?");
  deps.db.transaction(() => ids.forEach((id, i) => stmt.run(i, id, branchId)))();
  deps.events.bump(branchId);
}
