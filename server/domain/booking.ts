// 샵 고객이 쓰는 웹 예약: 빈 시간 계산, 예약 신청, 신청 확인·취소.
// 신청은 'requested'로 들어오고, 원장·직원이 확정해야 예약이 된다.

import { isMobile, formatPhone } from "../../shared/phone.ts";
import { addDays, addMinutes, daysBetween, fromMinutes, isValidDate, isValidTime, rangesOverlap, toMinutes, weekdayOf } from "../../shared/time.ts";
import { randomToken } from "../lib/crypto.ts";
import { branchHours, branchNow, type BranchRow } from "./branches.ts";
import { findByPhone, validName, validPhone } from "./customers.ts";
import { AppError, type Deps } from "./deps.ts";
import { getMenuRow, type MenuRow } from "./menu.ts";
import { blockRows, RES_SELECT, serviceNameOf, type ResRow } from "./reservationView.ts";
import type { TimeBlock } from "../../shared/types.ts";

interface Busy {
  start: string;
  end: string;
}

interface Loaded {
  nowDateTime: string;
  today: string;
  busy: Busy[];
  blocks: TimeBlock[];
}

function load(deps: Deps, branch: BranchRow, from: string, to: string): Loaded {
  const now = branchNow(deps, branch);
  const busy = (
    deps.db
      .prepare("SELECT start_at, end_at FROM reservations WHERE branch_id = ? AND status IN ('requested', 'confirmed') AND start_at < ? AND end_at > ?")
      .all(branch.id, `${addDays(to, 1)}T00:00`, `${from}T00:00`) as { start_at: string; end_at: string }[]
  ).map((r) => ({ start: r.start_at, end: r.end_at }));
  return { nowDateTime: now.dateTime, today: now.date, busy, blocks: blockRows(deps.db, branch.id, `${from}T00:00`, `${addDays(to, 1)}T00:00`) };
}

function computeSlots(branch: BranchRow, date: string, durationMin: number, d: Loaded): string[] {
  const hours = branchHours(branch)[weekdayOf(date)];
  if (!hours) return [];
  if (date < d.today || daysBetween(d.today, date) > branch.booking_days_ahead) return [];
  const earliest = addMinutes(d.nowDateTime, branch.booking_lead_minutes);
  const open = toMinutes(hours[0]);
  const close = toMinutes(hours[1]);
  const slots: string[] = [];
  for (let m = open; m + durationMin <= close; m += branch.slot_minutes) {
    const s = `${date}T${fromMinutes(m)}`;
    const e = addMinutes(s, durationMin);
    if (s < earliest) continue;
    const overlapping = d.blocks.filter((b) => rangesOverlap(s, e, b.startAt, b.endAt));
    if (overlapping.some((b) => b.staffId === null)) continue;
    const capacity = branch.booking_capacity - new Set(overlapping.map((b) => b.staffId)).size;
    const used = d.busy.filter((r) => rangesOverlap(s, e, r.start, r.end)).length;
    if (used < capacity) slots.push(fromMinutes(m));
  }
  return slots;
}

export function availableSlots(deps: Deps, branch: BranchRow, durationMin: number, date: string): string[] {
  return computeSlots(branch, date, durationMin, load(deps, branch, date, date));
}

/** 오늘부터 예약 가능한 날까지, 날마다 빈 시간 수. */
export function availableDays(deps: Deps, branch: BranchRow, durationMin: number): { date: string; count: number }[] {
  const today = branchNow(deps, branch).date;
  const last = addDays(today, branch.booking_days_ahead);
  const d = load(deps, branch, today, last);
  const out: { date: string; count: number }[] = [];
  for (let date = today; date <= last; date = addDays(date, 1)) out.push({ date, count: computeSlots(branch, date, durationMin, d).length });
  return out;
}

export function bookableMenu(deps: Deps, branch: BranchRow, menuItemId: number): MenuRow {
  const item = getMenuRow(deps.db, branch.id, menuItemId);
  if (!item || !item.active || !item.web_bookable) throw new AppError(404, "예약할 수 없는 시술이에요.");
  return item;
}

export interface WebRequestInput {
  menuItemId: number;
  date: string;
  time: string;
  name: string;
  phone: string;
  memo: string;
  /** (선택) 광고 문자 수신 동의. 원장이 확정할 때 고객 카드로 옮긴다. */
  adConsent?: boolean;
}

export function createWebRequest(deps: Deps, branch: BranchRow, input: WebRequestInput): { token: string } {
  if (!branch.web_booking_enabled) throw new AppError(400, "지금은 웹 예약을 받지 않아요. 샵에 전화해 주세요.");
  const item = bookableMenu(deps, branch, input.menuItemId);
  const name = validName(input.name);
  const phone = validPhone(input.phone);
  if (!phone || !isMobile(phone)) throw new AppError(400, "예약 안내를 받을 휴대폰 번호를 써 주세요.");
  const memo = input.memo.trim();
  if (memo.length > 300) throw new AppError(400, "요청 사항은 300자 안으로 써 주세요.");
  if (!isValidDate(input.date) || !isValidTime(input.time)) throw new AppError(400, "날짜와 시간을 골라 주세요.");

  const token = randomToken(16);
  const ts = deps.now().toISOString();
  const startAt = `${input.date}T${input.time}`;
  // 빈 시간 확인과 저장을 한 번에 해서 같은 시간에 두 명이 동시에 신청하지 못하게 한다.
  const id = deps.db.transaction(() => {
    if (!availableSlots(deps, branch, item.duration_min, input.date).includes(input.time)) {
      throw new AppError(409, "방금 그 시간이 마감됐어요. 다른 시간을 골라 주세요.");
    }
    const pending = (
      deps.db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE branch_id = ? AND customer_phone = ? AND status = 'requested'").get(branch.id, phone) as {
        n: number;
      }
    ).n;
    if (pending >= 3) throw new AppError(429, "확인을 기다리는 신청이 이미 있어요. 샵에서 확인할 때까지 기다려 주세요.");
    return Number(
      deps.db
        .prepare(
          `INSERT INTO reservations (branch_id, customer_id, customer_name, customer_phone, menu_item_id, start_at, end_at, status, source, channel,
             memo, request_token, ad_consent, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'requested', 'web', 'web', ?, ?, ?, ?, ?)`,
        )
        .run(
          branch.id,
          findByPhone(deps.db, branch.id, phone)?.id ?? null,
          name,
          phone,
          item.id,
          startAt,
          addMinutes(startAt, item.duration_min),
          memo,
          token,
          input.adConsent ? 1 : 0,
          ts,
          ts,
        )
        .lastInsertRowid,
    );
  }).immediate();

  deps.events.bump(branch.id);
  deps.push.notifyBranch(branch.id, {
    title: "웹 예약 신청",
    body: `${name} (${formatPhone(phone)}) · ${input.date.slice(5).replace("-", "/")} ${input.time} · ${item.name}`,
    url: `/app/?r=${id}`,
    tag: `r${id}`,
  });
  return { token };
}

export function requestByToken(deps: Deps, branch: BranchRow, token: string): ResRow | undefined {
  return deps.db.prepare(`${RES_SELECT} WHERE r.branch_id = ? AND r.request_token = ?`).get(branch.id, token) as ResRow | undefined;
}

export function cancelRequestByToken(deps: Deps, branch: BranchRow, token: string): void {
  const row = requestByToken(deps, branch, token);
  if (!row) throw new AppError(404, "신청을 찾지 못했어요.");
  if (row.status !== "requested") throw new AppError(409, "샵에서 이미 확인한 예약이에요. 바꾸거나 취소하려면 샵에 연락해 주세요.");
  deps.db.prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?").run(deps.now().toISOString(), row.id);
  deps.events.bump(branch.id);
  deps.push.notifyBranch(branch.id, {
    title: "웹 예약 신청 취소",
    body: `${row.c_name ?? ""} · ${row.start_at?.replace("T", " ") ?? ""} · ${serviceNameOf(row) ?? ""}`,
    url: "/app/",
    tag: `r${row.id}`,
  });
}
