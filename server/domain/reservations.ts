// 예약: 초안 만들기(말·붙여넣기·캡처), 확정, 직접 넣기, 고치기, 상태 바꾸기, 오늘·예약표.
// 원칙 3: AI나 규칙이 만든 예약은 초안(draft)으로만 저장되고, 원장·직원이 확인해야 확정된다.

import type { Channel, ParseMeta, Reservation, ReservationStatus, ScheduleData, TodayData } from "../../shared/types.ts";
import { isMobile } from "../../shared/phone.ts";
import { renderTemplate } from "../../shared/sms.ts";
import {
  addDays,
  addMinutes,
  daysBetween,
  formatShortDateKo,
  formatTimeKoSpoken,
  isValidDate,
  isValidTime,
  minutesBetween,
  splitDateTime,
} from "../../shared/time.ts";
import type { AiInput } from "../parse/ai.ts";
import { parseInput, type ParseEnv } from "../parse/index.ts";
import { bookingUrl, branchHours, branchNow, shopPhoneText, type BranchRow } from "./branches.ts";
import {
  addNote,
  createCustomer,
  customerNameExists,
  findByPhone,
  findCandidates,
  getCustomer,
  validName,
  validPhone,
  type CustomerRow,
} from "./customers.ts";
import { AppError, type Deps } from "./deps.ts";
import { getMenuRow, menuRows } from "./menu.ts";
import { sendSms, type SendSmsResult } from "./messaging.ts";
import { listMissedCalls } from "./missedCalls.ts";
import { listInquiries } from "./inquiries.ts";
import { blockRows, getResRow, RES_SELECT, serviceNameOf, withOverlaps, type ResRow } from "./reservationView.ts";
import { getUser, listUsers, type UserRow } from "./users.ts";

const DEFAULT_DURATION = 60;

function nowIso(deps: Deps): string {
  return deps.now().toISOString();
}

export function getReservation(deps: Deps, branch: BranchRow, id: number): Reservation {
  const row = getResRow(deps.db, branch.id, id);
  if (!row) throw new AppError(404, "없는 예약이에요.");
  return withOverlaps(deps.db, branch.id, [row])[0];
}

function requireRow(deps: Deps, branch: BranchRow, id: number): ResRow {
  const row = getResRow(deps.db, branch.id, id);
  if (!row) throw new AppError(404, "없는 예약이에요.");
  return row;
}

function describe(r: ResRow): string {
  const when = r.start_at ? `${formatShortDateKo(splitDateTime(r.start_at).date)} ${formatTimeKoSpoken(splitDateTime(r.start_at).time)}` : "";
  return [r.c_name ?? "이름 없음", when, serviceNameOf(r)].filter(Boolean).join(" · ");
}

// ---------------------------------------------------------------- 초안

export async function createDraft(deps: Deps, user: UserRow, branch: BranchRow, input: AiInput): Promise<Reservation> {
  const now = branchNow(deps, branch);
  const menu = menuRows(deps.db, branch.id, true);
  const env: ParseEnv = {
    today: now.date,
    nowTime: now.time,
    hours: branchHours(branch),
    menu: menu.map((m) => ({ id: m.id, name: m.name, aliases: m.aliases })),
    menuDetail: menu.map((m) => ({ id: m.id, name: m.name, aliases: m.aliases, durationMin: m.duration_min })),
    staff: listUsers(deps.db, branch.id)
      .filter((u) => u.active)
      .map((u) => ({ id: u.id, name: u.name, role: u.role })),
    isKnownName: customerNameExists(deps.db, branch.id),
    shopName: branch.name,
    extractor: deps.extractor,
  };
  const out = await parseInput(input, env);
  if (!out.ok) throw new AppError(400, out.error);
  const d = out.draft;

  const candidates = findCandidates(deps.db, branch.id, { name: d.name, phone: d.phone, phoneTail: d.phoneTail });
  // 번호가 맞거나, 같은 이름이 딱 한 명이면 그 고객으로 미리 골라 둔다(확인 카드에서 바꿀 수 있다).
  const preselect =
    candidates.length === 1 && (d.phone ? candidates[0].phone === d.phone : !!d.name && candidates[0].name === d.name) ? candidates[0].id : null;
  const item = d.menuItemId ? menu.find((m) => m.id === d.menuItemId) : undefined;
  const startAt = d.date && d.time ? `${d.date}T${d.time}` : null;
  const endAt = startAt ? addMinutes(startAt, item?.duration_min ?? DEFAULT_DURATION) : null;
  const meta: ParseMeta = {
    engine: d.engine,
    intent: d.intent,
    missing: d.missing,
    unsure: d.unsure,
    customerCandidates: candidates,
    note: d.note,
    date: d.date,
    time: d.time,
    serviceText: item ? null : d.serviceText,
  };
  const ts = nowIso(deps);
  const id = Number(
    deps.db
      .prepare(
        `INSERT INTO reservations (branch_id, customer_id, customer_name, customer_phone, menu_item_id, service_name, staff_id, start_at, end_at,
           status, source, channel, memo, raw_text, parse_json, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        branch.id,
        preselect,
        d.name,
        d.phone,
        item?.id ?? null,
        item ? null : d.serviceText,
        d.staffId,
        startAt,
        endAt,
        input.source,
        d.channel,
        d.memo.slice(0, 500),
        input.source === "capture" ? null : (input.text ?? "").slice(0, 4000),
        JSON.stringify(meta),
        user.id,
        ts,
        ts,
      ).lastInsertRowid,
  );
  deps.events.bump(branch.id);
  return getReservation(deps, branch, id);
}

// ---------------------------------------------------------------- 확정·직접 넣기

export interface BookingInput {
  /** 숫자: 그 고객, "new": 새 고객으로, null: 번호→같은 이름 한 명 순으로 찾고 없으면 새로 */
  customerId: number | "new" | null;
  name: string;
  phone: string | null;
  date: string;
  time: string;
  durationMin: number | null;
  menuItemId: number | null;
  serviceName: string | null;
  staffId: number | null;
  memo: string;
  channel?: Channel | null;
  sendSms: boolean;
}

interface ValidBooking {
  name: string;
  phone: string | null;
  startAt: string;
  endAt: string;
  menuItemId: number | null;
  serviceName: string | null;
  staffId: number | null;
  memo: string;
}

function validateStaff(deps: Deps, branch: BranchRow, staffId: number | null): number | null {
  if (staffId === null) return null;
  const u = getUser(deps.db, staffId);
  if (!u || u.branch_id !== branch.id || !u.active) throw new AppError(400, "담당자를 다시 골라 주세요.");
  return staffId;
}

function validateBooking(deps: Deps, branch: BranchRow, b: BookingInput): ValidBooking {
  const name = validName(b.name);
  const phone = validPhone(b.phone);
  if (!isValidDate(b.date)) throw new AppError(400, "날짜를 골라 주세요.");
  if (!isValidTime(b.time)) throw new AppError(400, "시간을 골라 주세요.");
  const item = b.menuItemId !== null ? getMenuRow(deps.db, branch.id, b.menuItemId) : undefined;
  if (b.menuItemId !== null && !item) throw new AppError(400, "시술을 다시 골라 주세요.");
  const serviceName = item ? null : (b.serviceName ?? "").trim() || null;
  if (!item && !serviceName) throw new AppError(400, "시술을 골라 주세요.");
  if (serviceName && serviceName.length > 40) throw new AppError(400, "시술 이름이 너무 길어요.");
  const duration = b.durationMin ?? item?.duration_min ?? DEFAULT_DURATION;
  if (!Number.isInteger(duration) || duration < 5 || duration > 720) throw new AppError(400, "걸리는 시간은 5~720분으로 해 주세요.");
  const memo = (b.memo ?? "").trim();
  if (memo.length > 500) throw new AppError(400, "메모가 너무 길어요.");
  const startAt = `${b.date}T${b.time}`;
  return {
    name,
    phone,
    startAt,
    endAt: addMinutes(startAt, duration),
    menuItemId: item?.id ?? null,
    serviceName,
    staffId: validateStaff(deps, branch, b.staffId),
    memo,
  };
}

/** 예약에 붙일 고객을 정한다. 없으면 만든다. 트랜잭션 안에서 부른다. */
function resolveCustomer(deps: Deps, branch: BranchRow, customerId: number | "new" | null, name: string, phone: string | null, source: string): CustomerRow {
  const db = deps.db;
  if (typeof customerId === "number") {
    const c = getCustomer(db, branch.id, customerId);
    if (!c) throw new AppError(400, "고른 고객을 찾지 못했어요. 다시 골라 주세요.");
    if (phone && !c.phone && !findByPhone(db, branch.id, phone)) {
      db.prepare("UPDATE customers SET phone = ?, updated_at = ? WHERE id = ?").run(phone, nowIso(deps), c.id);
    }
    return getCustomer(db, branch.id, c.id)!;
  }
  // 번호가 같은 고객은 한 사람이다(번호는 겹칠 수 없다).
  const byPhone = findByPhone(db, branch.id, phone);
  if (byPhone) return byPhone;
  if (customerId === null && !phone) {
    const same = db.prepare("SELECT * FROM customers WHERE branch_id = ? AND name = ? LIMIT 2").all(branch.id, name) as CustomerRow[];
    if (same.length === 1) return same[0];
  }
  return createCustomer(deps, branch.id, { name, phone, source });
}

export type SmsOutcome = { ok: true; test?: true } | { ok: false; error: string };

function smsOutcome(r: SendSmsResult): SmsOutcome {
  return r.ok ? { ok: true, ...(r.test && { test: true as const }) } : { ok: false, error: r.error };
}

/** 확정·전날 안내 문자를 보낸다. 휴대폰 번호가 없거나 수신 거부한 고객이면 보내지 않는다. */
export async function sendBookingSms(deps: Deps, branch: BranchRow, r: ResRow, kind: "confirm" | "reminder"): Promise<SendSmsResult | { ok: false; messageId: null; error: string }> {
  if (!r.c_phone || !isMobile(r.c_phone)) return { ok: false, messageId: null, error: "휴대폰 번호가 없어 문자를 보내지 않았어요." };
  if (r.c_opt_out) return { ok: false, messageId: null, error: "문자 수신을 거부한 고객이에요." };
  if (!r.start_at) return { ok: false, messageId: null, error: "예약 시간이 없어요." };
  const { date, time } = splitDateTime(r.start_at);
  const body = renderTemplate(kind === "confirm" ? branch.confirm_template : branch.reminder_template, {
    샵이름: branch.name,
    예약링크: bookingUrl(deps.config, branch),
    매장번호: shopPhoneText(deps.config, branch),
    고객이름: r.c_name ?? "",
    날짜: formatShortDateKo(date),
    시간: formatTimeKoSpoken(time),
    시술: serviceNameOf(r) ?? "시술",
  });
  return sendSms(deps, branch, { kind, to: r.c_phone, body, customerId: r.customer_id, reservationId: r.id });
}

export async function confirmReservation(
  deps: Deps,
  user: UserRow,
  branch: BranchRow,
  id: number,
  input: BookingInput,
): Promise<{ reservation: Reservation; sms: SmsOutcome | null }> {
  const row = requireRow(deps, branch, id);
  if (row.status !== "draft" && row.status !== "requested") throw new AppError(409, "이미 처리된 예약이에요.");
  const v = validateBooking(deps, branch, input);
  const ts = nowIso(deps);
  deps.db.transaction(() => {
    const customer = resolveCustomer(deps, branch, input.customerId, v.name, v.phone, row.source === "web" ? "web" : "booking");
    const changed = deps.db
      .prepare(
        `UPDATE reservations SET status = 'confirmed', customer_id = ?, customer_name = ?, customer_phone = ?, menu_item_id = ?, service_name = ?,
           staff_id = ?, start_at = ?, end_at = ?, memo = ?, channel = COALESCE(?, channel), raw_text = NULL, parse_json = NULL,
           confirmed_by = ?, confirmed_at = ?, reminder_status = NULL, reminder_at = NULL, updated_at = ?
         WHERE id = ? AND status IN ('draft', 'requested')`,
      )
      .run(
        customer.id,
        customer.name,
        customer.phone ?? v.phone,
        v.menuItemId,
        v.serviceName,
        v.staffId,
        v.startAt,
        v.endAt,
        v.memo,
        input.channel ?? null,
        user.id,
        ts,
        ts,
        id,
      ).changes;
    if (!changed) throw new AppError(409, "이미 처리된 예약이에요.");
    // 웹 신청에서 손님이 직접 고른 광고 문자 동의를 고객 카드로 옮긴다. 이미 동의한 때는 그대로 둔다.
    if (row.ad_consent) {
      deps.db
        .prepare("UPDATE customers SET ad_consent = 1, ad_consent_at = COALESCE(ad_consent_at, ?), updated_at = ? WHERE id = ? AND branch_id = ?")
        .run(ts, ts, customer.id, branch.id);
    }
  })();
  return afterBooked(deps, user, branch, id, input.sendSms, row.status === "requested" ? "웹 예약 확정" : "새 예약");
}

export async function createManualReservation(
  deps: Deps,
  user: UserRow,
  branch: BranchRow,
  input: BookingInput,
): Promise<{ reservation: Reservation; sms: SmsOutcome | null }> {
  const v = validateBooking(deps, branch, input);
  const ts = nowIso(deps);
  const id = deps.db.transaction(() => {
    const customer = resolveCustomer(deps, branch, input.customerId, v.name, v.phone, "booking");
    return Number(
      deps.db
        .prepare(
          `INSERT INTO reservations (branch_id, customer_id, customer_name, customer_phone, menu_item_id, service_name, staff_id, start_at, end_at,
             status, source, channel, memo, created_by, confirmed_by, confirmed_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', 'manual', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          branch.id,
          customer.id,
          customer.name,
          customer.phone ?? v.phone,
          v.menuItemId,
          v.serviceName,
          v.staffId,
          v.startAt,
          v.endAt,
          input.channel ?? "phone",
          v.memo,
          user.id,
          user.id,
          ts,
          ts,
          ts,
        ).lastInsertRowid,
    );
  })();
  return afterBooked(deps, user, branch, id, input.sendSms, "새 예약");
}

async function afterBooked(
  deps: Deps,
  user: UserRow,
  branch: BranchRow,
  id: number,
  wantSms: boolean,
  title: string,
): Promise<{ reservation: Reservation; sms: SmsOutcome | null }> {
  deps.events.bump(branch.id);
  const row = getResRow(deps.db, branch.id, id)!;
  deps.push.notifyBranch(branch.id, { title, body: `${describe(row)} (${user.name})`, url: `/app/?r=${id}`, tag: `r${id}` }, user.id);
  const sms = wantSms ? smsOutcome(await sendBookingSms(deps, branch, row, "confirm")) : null;
  return { reservation: getReservation(deps, branch, id), sms };
}

// ---------------------------------------------------------------- 고치기

export interface ReservationPatch {
  date?: string;
  time?: string;
  durationMin?: number;
  menuItemId?: number | null;
  serviceName?: string | null;
  staffId?: number | null;
  memo?: string;
  // 초안에서만
  name?: string | null;
  phone?: string | null;
  customerId?: number | null;
}

export function updateReservation(deps: Deps, user: UserRow, branch: BranchRow, id: number, p: ReservationPatch): Reservation {
  const row = requireRow(deps, branch, id);
  const isDraft = row.status === "draft";
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  const set = (col: string, v: string | number | null) => {
    sets.push(`${col} = ?`);
    vals.push(v);
  };

  let menuId = row.menu_item_id;
  if (p.menuItemId !== undefined) {
    if (p.menuItemId !== null && !getMenuRow(deps.db, branch.id, p.menuItemId)) throw new AppError(400, "시술을 다시 골라 주세요.");
    menuId = p.menuItemId;
    set("menu_item_id", menuId);
    if (menuId !== null) set("service_name", null);
  }
  if (p.serviceName !== undefined && menuId === null) {
    const s = (p.serviceName ?? "").trim();
    if (s.length > 40) throw new AppError(400, "시술 이름이 너무 길어요.");
    set("service_name", s || null);
  }

  // 시간: 날짜·시각·걸리는 시간이 바뀌면 끝나는 시각을 다시 계산한다.
  const cur = row.start_at ? splitDateTime(row.start_at) : null;
  const date = p.date ?? cur?.date ?? null;
  const time = p.time ?? cur?.time ?? null;
  if (p.date !== undefined && !isValidDate(p.date)) throw new AppError(400, "날짜가 올바르지 않아요.");
  if (p.time !== undefined && !isValidTime(p.time)) throw new AppError(400, "시간이 올바르지 않아요.");
  if (p.durationMin !== undefined && (!Number.isInteger(p.durationMin) || p.durationMin < 5 || p.durationMin > 720)) {
    throw new AppError(400, "걸리는 시간은 5~720분으로 해 주세요.");
  }
  if (date && time && (p.date !== undefined || p.time !== undefined || p.durationMin !== undefined || p.menuItemId !== undefined)) {
    const startAt = `${date}T${time}`;
    const menuDuration = p.menuItemId != null ? getMenuRow(deps.db, branch.id, p.menuItemId)?.duration_min : undefined;
    const duration =
      p.durationMin ?? menuDuration ?? (row.start_at && row.end_at ? minutesBetween(row.start_at, row.end_at) : DEFAULT_DURATION);
    set("start_at", startAt);
    set("end_at", addMinutes(startAt, duration));
    // 날짜가 바뀌면 전날 안내를 다시 보낼 수 있게 한다.
    if (startAt !== row.start_at) {
      set("reminder_status", null);
      set("reminder_at", null);
    }
  }
  if (p.staffId !== undefined) set("staff_id", validateStaff(deps, branch, p.staffId));
  if (p.memo !== undefined) {
    if (p.memo.length > 500) throw new AppError(400, "메모가 너무 길어요.");
    set("memo", p.memo.trim());
  }
  if (isDraft) {
    if (p.name !== undefined) set("customer_name", p.name ? validName(p.name) : null);
    if (p.phone !== undefined) set("customer_phone", validPhone(p.phone));
    if (p.customerId !== undefined) {
      if (p.customerId !== null && !getCustomer(deps.db, branch.id, p.customerId)) throw new AppError(400, "고른 고객을 찾지 못했어요.");
      set("customer_id", p.customerId);
    }
  }
  if (sets.length) {
    set("updated_at", nowIso(deps));
    deps.db.prepare(`UPDATE reservations SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
    deps.events.bump(branch.id);
    if (!isDraft && (p.date !== undefined || p.time !== undefined)) {
      const after = getResRow(deps.db, branch.id, id)!;
      deps.push.notifyBranch(branch.id, { title: "예약 변경", body: `${describe(after)} (${user.name})`, url: `/app/?r=${id}`, tag: `r${id}` }, user.id);
    }
  }
  return getReservation(deps, branch, id);
}

const TRANSITIONS: Partial<Record<ReservationStatus, ReservationStatus[]>> = {
  requested: ["cancelled"],
  confirmed: ["completed", "no_show", "cancelled"],
  completed: ["confirmed", "no_show", "cancelled"],
  no_show: ["confirmed", "completed", "cancelled"],
  cancelled: ["confirmed"],
};

export function setStatus(deps: Deps, user: UserRow, branch: BranchRow, id: number, status: ReservationStatus): Reservation {
  const row = requireRow(deps, branch, id);
  if (row.status === status) return getReservation(deps, branch, id);
  if (!TRANSITIONS[row.status]?.includes(status)) throw new AppError(409, "이 예약은 그 상태로 바꿀 수 없어요.");
  if (status === "confirmed" && (!row.start_at || !row.end_at)) throw new AppError(400, "예약 시간이 없어요.");
  const ts = nowIso(deps);
  const resetReminder = status === "confirmed" && row.status === "cancelled";
  deps.db
    .prepare(
      `UPDATE reservations SET status = ?, updated_at = ?${resetReminder ? ", reminder_status = NULL, reminder_at = NULL" : ""} WHERE id = ?`,
    )
    .run(status, ts, id);
  deps.events.bump(branch.id);
  if (status === "cancelled") {
    deps.push.notifyBranch(
      branch.id,
      { title: row.status === "requested" ? "웹 예약 거절" : "예약 취소", body: `${describe(row)} (${user.name})`, url: "/app/", tag: `r${id}` },
      user.id,
    );
  }
  return getReservation(deps, branch, id);
}

/** 초안만 지울 수 있다. 확정된 예약은 기록이 남도록 취소한다. */
export function deleteDraft(deps: Deps, branch: BranchRow, id: number): void {
  const row = requireRow(deps, branch, id);
  if (row.status !== "draft") throw new AppError(409, "확정된 예약은 지우지 말고 취소해 주세요.");
  deps.db.prepare("DELETE FROM reservations WHERE id = ?").run(id);
  deps.events.bump(branch.id);
}

/** 예약이 아니라 고객 기록이었던 초안을 고객 메모로 옮기고 초안은 지운다. */
export function saveDraftAsNote(
  deps: Deps,
  user: UserRow,
  branch: BranchRow,
  id: number,
  input: { customerId: number | "new"; name?: string | null; phone?: string | null; body: string },
): { customerId: number } {
  const row = requireRow(deps, branch, id);
  if (row.status !== "draft") throw new AppError(409, "이미 처리된 기록이에요.");
  const customerId = deps.db.transaction(() => {
    const c =
      input.customerId === "new"
        ? (findByPhone(deps.db, branch.id, validPhone(input.phone)) ??
          createCustomer(deps, branch.id, { name: input.name ?? "", phone: input.phone, source: "booking" }))
        : getCustomer(deps.db, branch.id, input.customerId);
    if (!c) throw new AppError(400, "고른 고객을 찾지 못했어요.");
    addNote(deps, branch.id, c.id, user.id, input.body, row.source === "voice" ? "voice" : "text");
    deps.db.prepare("DELETE FROM reservations WHERE id = ?").run(id);
    return c.id;
  })();
  deps.events.bump(branch.id);
  return { customerId };
}

// ---------------------------------------------------------------- 오늘·예약표

export function todayData(deps: Deps, branch: BranchRow): TodayData {
  const now = branchNow(deps, branch);
  const date = now.date;
  const dayRows = deps.db
    .prepare(
      `${RES_SELECT} WHERE r.branch_id = ? AND r.start_at >= ? AND r.start_at < ? AND r.status IN ('confirmed', 'completed', 'no_show')
       ORDER BY r.start_at, r.id`,
    )
    .all(branch.id, `${date}T00:00`, `${addDays(date, 1)}T00:00`) as ResRow[];
  const pendingRows = deps.db
    .prepare(
      `${RES_SELECT} WHERE r.branch_id = ? AND r.status IN ('draft', 'requested')
       ORDER BY r.status = 'requested' DESC, r.created_at DESC LIMIT 50`,
    )
    .all(branch.id) as ResRow[];
  return {
    date,
    reservations: withOverlaps(deps.db, branch.id, dayRows),
    pending: withOverlaps(deps.db, branch.id, pendingRows),
    missedCalls: listMissedCalls(deps, branch, 1),
    inquiries: listInquiries(deps, branch, "open"),
  };
}

export function scheduleData(deps: Deps, branch: BranchRow, from: string, to: string): ScheduleData {
  if (!isValidDate(from) || !isValidDate(to) || to < from) throw new AppError(400, "기간이 올바르지 않아요.");
  if (daysBetween(from, to) > 62) throw new AppError(400, "한 번에 두 달까지만 볼 수 있어요.");
  const end = `${addDays(to, 1)}T00:00`;
  const rows = deps.db
    .prepare(
      `${RES_SELECT} WHERE r.branch_id = ? AND r.start_at >= ? AND r.start_at < ?
         AND r.status IN ('requested', 'confirmed', 'completed', 'no_show') ORDER BY r.start_at, r.id`,
    )
    .all(branch.id, `${from}T00:00`, end) as ResRow[];
  return { from, to, reservations: withOverlaps(deps.db, branch.id, rows), blocks: blockRows(deps.db, branch.id, `${from}T00:00`, end) };
}

// ---------------------------------------------------------------- 막은 시간

export function createBlock(
  deps: Deps,
  user: UserRow,
  branch: BranchRow,
  input: { staffId: number | null; date: string; startTime: string | null; endTime: string | null; reason: string },
): void {
  if (!isValidDate(input.date)) throw new AppError(400, "날짜가 올바르지 않아요.");
  const allDay = !input.startTime && !input.endTime;
  if (!allDay && (!isValidTime(input.startTime) || !isValidTime(input.endTime) || input.startTime! >= input.endTime!)) {
    throw new AppError(400, "시작과 끝 시간을 확인해 주세요.");
  }
  if (input.reason.length > 50) throw new AppError(400, "사유가 너무 길어요.");
  const startAt = `${input.date}T${allDay ? "00:00" : input.startTime}`;
  const endAt = allDay ? `${addDays(input.date, 1)}T00:00` : `${input.date}T${input.endTime}`;
  deps.db
    .prepare("INSERT INTO time_blocks (branch_id, staff_id, start_at, end_at, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(branch.id, validateStaff(deps, branch, input.staffId), startAt, endAt, input.reason.trim(), user.id, nowIso(deps));
  deps.events.bump(branch.id);
}

export function deleteBlock(deps: Deps, branch: BranchRow, id: number): void {
  if (!deps.db.prepare("DELETE FROM time_blocks WHERE id = ? AND branch_id = ?").run(id, branch.id).changes) {
    throw new AppError(404, "없는 일정이에요.");
  }
  deps.events.bump(branch.id);
}
