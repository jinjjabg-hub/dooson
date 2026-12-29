// 가입 코드: 운영자가 업체마다 하나씩 만들어 준다.
// 가맹점 코드로 가입하면 그 브랜드에 묶이고 본점(브랜드의 첫 샵) 시술 메뉴를 그대로 받는다.

import type { DB } from "../db/index.ts";
import type { SignupCode, SignupCodeOverview } from "../../shared/types.ts";
import { shortSlug } from "../lib/crypto.ts";
import { AppError, type Deps } from "./deps.ts";

const CODE_LENGTH = 8;
const VALID_DAYS = 30;
const MAX_USES = 50;

interface CodeRow {
  id: number;
  code: string;
  brand_id: number | null;
  label: string;
  max_uses: number;
  used_count: number;
  expires_at: string;
  stopped: number;
  created_at: string;
}

/** 받아 적은 코드의 대문자·줄표·빈칸은 신경 쓰지 않는다. */
function normalizeCode(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function displayCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`.toUpperCase();
}

const USABLE = "stopped = 0 AND used_count < max_uses AND expires_at > ?";

export function usableCode(deps: Deps, code: string): CodeRow | undefined {
  return deps.db.prepare(`SELECT * FROM signup_codes WHERE code = ? AND ${USABLE}`).get(normalizeCode(code), deps.now().toISOString()) as CodeRow | undefined;
}

export function anyUsableCode(deps: Deps): boolean {
  return !!deps.db.prepare(`SELECT 1 FROM signup_codes WHERE ${USABLE} LIMIT 1`).get(deps.now().toISOString());
}

/** 본점: 브랜드에서 처음 만든 샵 */
export function headShop(db: DB, brandId: number): { id: number; name: string } | undefined {
  return db.prepare("SELECT id, name FROM branches WHERE brand_id = ? ORDER BY id LIMIT 1").get(brandId) as { id: number; name: string } | undefined;
}

export function codeOverview(deps: Deps): SignupCodeOverview {
  const now = deps.now().toISOString();
  const shops = deps.db.prepare("SELECT id, brand_id, name, signup_code_id FROM branches ORDER BY id").all() as {
    id: number;
    brand_id: number;
    name: string;
    signup_code_id: number | null;
  }[];
  const brands = new Map<number, { id: number; name: string; shops: string[] }>();
  for (const s of shops) {
    const b = brands.get(s.brand_id);
    if (b) b.shops.push(s.name);
    else brands.set(s.brand_id, { id: s.brand_id, name: s.name, shops: [s.name] });
  }
  const rows = deps.db.prepare("SELECT * FROM signup_codes ORDER BY id DESC LIMIT 100").all() as CodeRow[];
  const codes = rows.map((r): SignupCode => {
    const code = displayCode(r.code);
    return {
      id: r.id,
      code,
      url: `${deps.config.publicUrl}/app/?code=${code}`,
      label: r.label,
      brandName: r.brand_id === null ? null : (brands.get(r.brand_id)?.name ?? null),
      maxUses: r.max_uses,
      usedCount: r.used_count,
      expiresAt: r.expires_at,
      status: r.stopped ? "stopped" : r.used_count >= r.max_uses ? "used" : r.expires_at <= now ? "expired" : "open",
      shops: shops.filter((s) => s.signup_code_id === r.id).map((s) => s.name),
    };
  });
  return { codes, brands: [...brands.values()] };
}

export function createCode(deps: Deps, userId: number, input: { brandId: number | null; label: string; maxUses: number }): void {
  const label = input.label.trim();
  if (!label || label.length > 40) throw new AppError(400, "누구에게 줄 코드인지 40자 안으로 써 주세요.");
  if (!Number.isInteger(input.maxUses) || input.maxUses < 1 || input.maxUses > MAX_USES) throw new AppError(400, `가입할 샵 수는 1~${MAX_USES}곳으로 해 주세요.`);
  if (input.brandId !== null && !headShop(deps.db, input.brandId)) throw new AppError(400, "브랜드를 다시 골라 주세요.");
  let code = shortSlug(CODE_LENGTH);
  while (deps.db.prepare("SELECT 1 FROM signup_codes WHERE code = ?").get(code)) code = shortSlug(CODE_LENGTH);
  const now = deps.now();
  deps.db
    .prepare("INSERT INTO signup_codes (code, brand_id, label, max_uses, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(code, input.brandId, label, input.maxUses, new Date(now.getTime() + VALID_DAYS * 86_400_000).toISOString(), userId, now.toISOString());
}

export function stopCode(deps: Deps, id: number): void {
  if (!deps.db.prepare("UPDATE signup_codes SET stopped = 1 WHERE id = ?").run(id).changes) throw new AppError(404, "가입 코드를 찾지 못했어요.");
}
