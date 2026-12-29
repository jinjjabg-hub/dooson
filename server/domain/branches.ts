// 샵(지점) 만들기, 설정 읽기·바꾸기.

import type { DB } from "../db/index.ts";
import type { Config } from "../config.ts";
import type { BranchInfo, BranchSettings, WeekHours } from "../../shared/types.ts";
import { DEFAULT_TEMPLATES } from "../../shared/sms.ts";
import { isValidTime, localNow, toMinutes, type LocalNow } from "../../shared/time.ts";
import { formatPhone, normalizePhone } from "../../shared/phone.ts";
import { hashPassword, randomToken, shortSlug } from "../lib/crypto.ts";
import { AppError, type Deps } from "./deps.ts";
import { headShop, usableCode } from "./signupCodes.ts";

export interface BranchRow {
  id: number;
  brand_id: number;
  name: string;
  slug: string;
  phone: string | null;
  address: string;
  timezone: string;
  hours_json: string;
  slot_minutes: number;
  booking_capacity: number;
  booking_lead_minutes: number;
  booking_days_ahead: number;
  booking_notice: string;
  web_booking_enabled: number;
  sms_sender: string | null;
  missed_call_enabled: number;
  missed_call_template: string;
  reminder_enabled: number;
  reminder_time: string;
  reminder_template: string;
  confirm_sms_default: number;
  confirm_template: string;
  hook_token: string;
  followup_time: string;
  followup_optout: string;
  created_at: string;
}

export function getBranch(db: DB, id: number): BranchRow | undefined {
  return db.prepare("SELECT * FROM branches WHERE id = ?").get(id) as BranchRow | undefined;
}

export function getBranchBySlug(db: DB, slug: string): BranchRow | undefined {
  return db.prepare("SELECT * FROM branches WHERE slug = ?").get(slug) as BranchRow | undefined;
}

export function getBranchByHookToken(db: DB, token: string): BranchRow | undefined {
  return db.prepare("SELECT * FROM branches WHERE hook_token = ?").get(token) as BranchRow | undefined;
}

export function allBranches(db: DB): BranchRow[] {
  return db.prepare("SELECT * FROM branches ORDER BY id").all() as BranchRow[];
}

export function branchCount(db: DB): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM branches").get() as { n: number }).n;
}

export function branchHours(b: BranchRow): WeekHours {
  return JSON.parse(b.hours_json) as WeekHours;
}

export function branchNow(deps: Deps, b: BranchRow): LocalNow {
  return localNow(b.timezone, deps.now());
}

export function bookingUrl(config: Config, b: BranchRow): string {
  return `${config.publicUrl}/b/${b.slug}`;
}

/** 문자를 보낼 번호: 샵이 등록한 발신번호, 없으면 앱 공통 발신번호. */
export function smsSenderOf(config: Config, b: BranchRow): string | null {
  return normalizePhone(b.sms_sender) ?? (config.sms.defaultSender || null);
}

/** 문자에 넣을 매장 번호: 매장 전화, 없으면 발신번호. */
export function shopPhoneText(config: Config, b: BranchRow): string {
  return formatPhone(normalizePhone(b.phone) ?? smsSenderOf(config, b));
}

export function branchInfo(config: Config, b: BranchRow): BranchInfo {
  return {
    id: b.id,
    name: b.name,
    slug: b.slug,
    phone: b.phone,
    address: b.address,
    timezone: b.timezone,
    hours: branchHours(b),
    slotMinutes: b.slot_minutes,
    bookingUrl: bookingUrl(config, b),
    confirmSmsDefault: !!b.confirm_sms_default,
  };
}

export function branchSettings(config: Config, b: BranchRow): BranchSettings {
  return {
    ...branchInfo(config, b),
    bookingCapacity: b.booking_capacity,
    bookingLeadMinutes: b.booking_lead_minutes,
    bookingDaysAhead: b.booking_days_ahead,
    bookingNotice: b.booking_notice,
    webBookingEnabled: !!b.web_booking_enabled,
    smsSender: b.sms_sender,
    missedCallEnabled: !!b.missed_call_enabled,
    missedCallTemplate: b.missed_call_template,
    reminderEnabled: !!b.reminder_enabled,
    reminderTime: b.reminder_time,
    reminderTemplate: b.reminder_template,
    confirmTemplate: b.confirm_template,
    hookUrl: `${config.publicUrl}/hooks/missed-call/${b.hook_token}`,
    followupTime: b.followup_time,
    followupOptout: b.followup_optout,
  };
}

/** 서비스하는 사람이 한 명뿐이면 그 사람 id. 겹침 판단에 쓴다. */
export function singleProviderId(db: DB, branchId: number): number | null {
  const rows = db
    .prepare("SELECT id FROM users WHERE branch_id = ? AND active = 1 AND does_service = 1")
    .all(branchId) as { id: number }[];
  return rows.length === 1 ? rows[0].id : null;
}

// ---------------------------------------------------------------- 샵 만들기

interface MenuSeed {
  name: string;
  durationMin: number;
  retouchDays: number | null;
  aliases: string;
}

export const SHOP_TYPES: Record<string, { label: string; menu: MenuSeed[] }> = {
  lash: {
    label: "속눈썹",
    menu: [
      { name: "속눈썹 연장", durationMin: 120, retouchDays: 21, aliases: "연장" },
      { name: "속눈썹 리터치", durationMin: 60, retouchDays: 21, aliases: "리터치" },
      { name: "속눈썹 펌", durationMin: 60, retouchDays: 42, aliases: "펌, 래쉬펌, 래시펌" },
      { name: "속눈썹 제거", durationMin: 30, retouchDays: null, aliases: "" },
    ],
  },
  brow: {
    label: "반영구",
    menu: [
      { name: "반영구 눈썹", durationMin: 120, retouchDays: 30, aliases: "눈썹 문신, 자연눈썹, 엠보" },
      { name: "반영구 아이라인", durationMin: 90, retouchDays: 30, aliases: "아이라인" },
      { name: "반영구 리터치", durationMin: 60, retouchDays: null, aliases: "리터치" },
      { name: "헤어라인", durationMin: 120, retouchDays: 30, aliases: "" },
    ],
  },
  nail: {
    label: "네일",
    menu: [
      { name: "젤네일", durationMin: 90, retouchDays: 21, aliases: "젤, 젤 네일" },
      { name: "젤 제거", durationMin: 30, retouchDays: null, aliases: "" },
      { name: "젤 페디큐어", durationMin: 90, retouchDays: 28, aliases: "페디, 젤페디" },
      { name: "손 케어", durationMin: 30, retouchDays: null, aliases: "케어" },
    ],
  },
  skin: {
    label: "피부관리",
    menu: [
      { name: "피부관리", durationMin: 60, retouchDays: 14, aliases: "관리" },
      { name: "여드름 관리", durationMin: 60, retouchDays: 14, aliases: "" },
      { name: "왁싱", durationMin: 30, retouchDays: 28, aliases: "" },
    ],
  },
  other: {
    label: "기타",
    menu: [{ name: "기본 시술", durationMin: 60, retouchDays: null, aliases: "" }],
  },
};

export const DEFAULT_HOURS: WeekHours = [
  null,
  ["10:00", "20:00"],
  ["10:00", "20:00"],
  ["10:00", "20:00"],
  ["10:00", "20:00"],
  ["10:00", "20:00"],
  ["10:00", "20:00"],
];

/** 아이디: 전화번호처럼 생겼으면 숫자만, 아니면 소문자. */
export function normalizeLogin(s: string): string {
  const t = s.trim();
  if (/^[\d\s-]+$/.test(t)) return t.replace(/\D/g, "");
  return t.toLowerCase();
}

export function validateLogin(login: string): string | null {
  if (login.length < 3 || login.length > 40) return "아이디는 3~40자로 해 주세요.";
  if (!/^[a-z0-9._@-]+$/.test(login)) return "아이디는 영문, 숫자, . _ - @ 만 쓸 수 있어요.";
  return null;
}

export function validatePassword(pw: string): string | null {
  if (pw.length < 8) return "비밀번호는 8자 이상으로 해 주세요.";
  if (pw.length > 200) return "비밀번호가 너무 길어요.";
  return null;
}

export interface CreateShopInput {
  shopName: string;
  shopTypes: string[];
  ownerName: string;
  login: string;
  password: string;
  phone?: string | null;
  /** 운영자가 만든 가입 코드. 첫 샵이나 서버 공용 코드(SIGNUP_CODE)로 만들 때는 없다. */
  code?: string;
}

export async function createShop(deps: Deps, input: CreateShopInput): Promise<{ branchId: number; userId: number }> {
  const shopName = input.shopName.trim();
  const ownerName = input.ownerName.trim();
  const login = normalizeLogin(input.login);
  if (!shopName || shopName.length > 30) throw new AppError(400, "샵 이름은 1~30자로 해 주세요.");
  if (!ownerName || ownerName.length > 20) throw new AppError(400, "원장님 이름은 1~20자로 해 주세요.");
  const loginError = validateLogin(login) ?? validatePassword(input.password);
  if (loginError) throw new AppError(400, loginError);
  if (deps.db.prepare("SELECT 1 FROM users WHERE login = ?").get(login)) {
    throw new AppError(409, "이미 쓰고 있는 아이디예요.");
  }
  const passwordHash = await hashPassword(input.password);

  // 고른 업종의 기본 메뉴를 합친다. 같은 부르는 말은 처음 것에만 둔다.
  const types = input.shopTypes.filter((t) => t in SHOP_TYPES);
  const seeds: MenuSeed[] = [];
  const usedAliases = new Set<string>();
  for (const t of types.length ? types : ["other"]) {
    for (const m of SHOP_TYPES[t].menu) {
      if (seeds.some((s) => s.name === m.name)) continue;
      const aliases = m.aliases
        .split(",")
        .map((a) => a.trim())
        .filter((a) => a && !usedAliases.has(a));
      aliases.forEach((a) => usedAliases.add(a));
      seeds.push({ ...m, aliases: aliases.join(", ") });
    }
  }

  const db = deps.db;
  return db.transaction(() => {
    let slug = shortSlug();
    while (db.prepare("SELECT 1 FROM branches WHERE slug = ?").get(slug)) slug = shortSlug();
    // 비밀번호를 만드는 사이 다른 샵이 코드를 다 썼을 수 있어 저장할 때 한 번 더 본다.
    const code = input.code === undefined ? null : usableCode(deps, input.code);
    if (code === undefined) throw new AppError(403, "가입 코드가 맞지 않거나 기한이 지났어요.");
    if (code) db.prepare("UPDATE signup_codes SET used_count = used_count + 1 WHERE id = ?").run(code.id);
    const head = code?.brand_id ? headShop(db, code.brand_id) : undefined;
    const isFirst = branchCount(db) === 0;
    const brandId = code?.brand_id ?? Number(db.prepare("INSERT INTO brands (name) VALUES (?)").run(shopName).lastInsertRowid);
    const branchId = Number(
      db
        .prepare(
          `INSERT INTO branches (brand_id, name, slug, phone, hours_json, missed_call_template, reminder_template, confirm_template, hook_token, signup_code_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          brandId,
          shopName,
          slug,
          normalizePhone(input.phone ?? null),
          JSON.stringify(DEFAULT_HOURS),
          DEFAULT_TEMPLATES.missedCall,
          DEFAULT_TEMPLATES.reminder,
          DEFAULT_TEMPLATES.confirm,
          randomToken(18),
          code?.id ?? null,
        ).lastInsertRowid,
    );
    const userId = Number(
      db
        .prepare("INSERT INTO users (branch_id, role, name, login, password_hash, is_operator) VALUES (?, 'owner', ?, ?, ?, ?)")
        .run(branchId, ownerName, login, passwordHash, isFirst ? 1 : 0).lastInsertRowid,
    );
    if (head) {
      const copied = db
        .prepare(
          `INSERT INTO menu_items (branch_id, name, duration_min, price, retouch_days, aliases, web_bookable, sort)
           SELECT ?, name, duration_min, price, retouch_days, aliases, web_bookable, sort FROM menu_items WHERE branch_id = ? AND active = 1`,
        )
        .run(branchId, head.id).changes;
      if (copied) return { branchId, userId };
    }
    const insertMenu = db.prepare(
      "INSERT INTO menu_items (branch_id, name, duration_min, retouch_days, aliases, sort) VALUES (?, ?, ?, ?, ?, ?)",
    );
    seeds.forEach((m, i) => insertMenu.run(branchId, m.name, m.durationMin, m.retouchDays, m.aliases, i));
    return { branchId, userId };
  })();
}

// ---------------------------------------------------------------- 설정 바꾸기

export interface SettingsPatch {
  name?: string;
  phone?: string | null;
  address?: string;
  hours?: WeekHours;
  slotMinutes?: number;
  bookingCapacity?: number;
  bookingLeadMinutes?: number;
  bookingDaysAhead?: number;
  bookingNotice?: string;
  webBookingEnabled?: boolean;
  smsSender?: string | null;
  missedCallEnabled?: boolean;
  missedCallTemplate?: string;
  reminderEnabled?: boolean;
  reminderTime?: string;
  reminderTemplate?: string;
  confirmSmsDefault?: boolean;
  confirmTemplate?: string;
  followupTime?: string;
  followupOptout?: string;
}

/** 광고 문자는 밤 9시부터 아침 8시까지 보내지 않는다(정보통신망법 제50조). */
export const AD_SEND_FROM = "08:00";
export const AD_SEND_UNTIL = "21:00";

export function validateHours(hours: WeekHours): string | null {
  if (!Array.isArray(hours) || hours.length !== 7) return "요일별 영업시간 7개가 필요해요.";
  for (const h of hours) {
    if (h === null) continue;
    if (!Array.isArray(h) || h.length !== 2 || !isValidTime(h[0]) || !isValidTime(h[1])) return "영업시간 형식이 맞지 않아요.";
    if (toMinutes(h[0]) >= toMinutes(h[1])) return "문 닫는 시간이 여는 시간보다 늦어야 해요.";
  }
  return null;
}

export function updateSettings(deps: Deps, branchId: number, p: SettingsPatch): void {
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  const set = (col: string, v: string | number | null) => {
    sets.push(`${col} = ?`);
    vals.push(v);
  };
  const text = (v: string, max: number, label: string) => {
    if (v.length > max) throw new AppError(400, `${label}이(가) 너무 길어요.`);
    return v;
  };
  const int = (v: number, min: number, max: number, label: string) => {
    if (!Number.isInteger(v) || v < min || v > max) throw new AppError(400, `${label}은(는) ${min}~${max} 사이로 해 주세요.`);
    return v;
  };
  const template = (v: string, label: string) => {
    const t = v.trim();
    if (!t) throw new AppError(400, `${label} 문구를 써 주세요.`);
    return text(t, 1000, `${label} 문구`);
  };

  if (p.name !== undefined) {
    const n = p.name.trim();
    if (!n) throw new AppError(400, "샵 이름을 써 주세요.");
    set("name", text(n, 30, "샵 이름"));
  }
  if (p.phone !== undefined) {
    const ph = p.phone ? normalizePhone(p.phone) : null;
    if (p.phone && !ph) throw new AppError(400, "매장 전화번호가 올바르지 않아요.");
    set("phone", ph);
  }
  if (p.address !== undefined) set("address", text(p.address.trim(), 200, "주소"));
  if (p.hours !== undefined) {
    const err = validateHours(p.hours);
    if (err) throw new AppError(400, err);
    set("hours_json", JSON.stringify(p.hours));
  }
  if (p.slotMinutes !== undefined) {
    if (![10, 15, 20, 30, 60].includes(p.slotMinutes)) throw new AppError(400, "예약 간격은 10, 15, 20, 30, 60분 중에서 골라 주세요.");
    set("slot_minutes", p.slotMinutes);
  }
  if (p.bookingCapacity !== undefined) set("booking_capacity", int(p.bookingCapacity, 1, 10, "동시 예약 수"));
  if (p.bookingLeadMinutes !== undefined) set("booking_lead_minutes", int(p.bookingLeadMinutes, 0, 7 * 24 * 60, "예약 마감 시간"));
  if (p.bookingDaysAhead !== undefined) set("booking_days_ahead", int(p.bookingDaysAhead, 1, 180, "예약 가능 기간"));
  if (p.bookingNotice !== undefined) set("booking_notice", text(p.bookingNotice.trim(), 500, "안내문"));
  if (p.webBookingEnabled !== undefined) set("web_booking_enabled", p.webBookingEnabled ? 1 : 0);
  if (p.smsSender !== undefined) {
    const s = p.smsSender ? normalizePhone(p.smsSender) : null;
    if (p.smsSender && !s) throw new AppError(400, "발신번호가 올바르지 않아요.");
    set("sms_sender", s);
  }
  if (p.missedCallEnabled !== undefined) set("missed_call_enabled", p.missedCallEnabled ? 1 : 0);
  if (p.missedCallTemplate !== undefined) set("missed_call_template", template(p.missedCallTemplate, "부재중"));
  if (p.reminderEnabled !== undefined) set("reminder_enabled", p.reminderEnabled ? 1 : 0);
  if (p.reminderTime !== undefined) {
    if (!isValidTime(p.reminderTime)) throw new AppError(400, "안내 문자 시간이 올바르지 않아요.");
    set("reminder_time", p.reminderTime);
  }
  if (p.reminderTemplate !== undefined) set("reminder_template", template(p.reminderTemplate, "전날 안내"));
  if (p.confirmSmsDefault !== undefined) set("confirm_sms_default", p.confirmSmsDefault ? 1 : 0);
  if (p.confirmTemplate !== undefined) set("confirm_template", template(p.confirmTemplate, "확정"));
  if (p.followupTime !== undefined) {
    if (!isValidTime(p.followupTime) || p.followupTime < AD_SEND_FROM || p.followupTime >= AD_SEND_UNTIL) {
      throw new AppError(400, "재방문 안내는 오전 8시부터 저녁 9시 전까지만 보낼 수 있어요.");
    }
    set("followup_time", p.followupTime);
  }
  if (p.followupOptout !== undefined) set("followup_optout", text(p.followupOptout.trim(), 40, "수신거부 안내"));

  if (!sets.length) return;
  deps.db.prepare(`UPDATE branches SET ${sets.join(", ")} WHERE id = ?`).run(...vals, branchId);
  deps.events.bump(branchId);
}

export function rotateHookToken(deps: Deps, branchId: number): void {
  deps.db.prepare("UPDATE branches SET hook_token = ? WHERE id = ?").run(randomToken(18), branchId);
}
