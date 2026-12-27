// 예약 행을 앱에 보낼 모양으로 바꾸고, 겹치는 예약·막은 시간을 붙인다.

import type { DB } from "../db/index.ts";
import type { OverlapInfo, ParseMeta, Reservation, TimeBlock } from "../../shared/types.ts";
import { rangesOverlap } from "../../shared/time.ts";
import { singleProviderId } from "./branches.ts";

export interface ResRow {
  id: number;
  /** 웹 신청에서 손님이 고른 광고 문자 동의 */
  ad_consent: number;
  branch_id: number;
  customer_id: number | null;
  customer_name: string | null;
  customer_phone: string | null;
  menu_item_id: number | null;
  service_name: string | null;
  staff_id: number | null;
  start_at: string | null;
  end_at: string | null;
  status: Reservation["status"];
  source: Reservation["source"];
  channel: Reservation["channel"];
  memo: string;
  raw_text: string | null;
  parse_json: string | null;
  request_token: string | null;
  created_by: number | null;
  confirmed_by: number | null;
  confirmed_at: string | null;
  reminder_status: Reservation["reminderStatus"];
  reminder_at: string | null;
  created_at: string;
  updated_at: string;
  // 붙여 읽은 값
  c_name: string | null;
  c_phone: string | null;
  c_opt_out: number | null;
  created_by_name: string | null;
  menu_name: string | null;
  menu_retouch_days: number | null;
}

export const RES_SELECT = `SELECT r.*,
  COALESCE(c.name, r.customer_name) AS c_name,
  COALESCE(c.phone, r.customer_phone) AS c_phone,
  c.sms_opt_out AS c_opt_out,
  u.name AS created_by_name,
  m.name AS menu_name,
  m.retouch_days AS menu_retouch_days
FROM reservations r
LEFT JOIN customers c ON c.id = r.customer_id
LEFT JOIN users u ON u.id = r.created_by
LEFT JOIN menu_items m ON m.id = r.menu_item_id`;

export function getResRow(db: DB, branchId: number, id: number): ResRow | undefined {
  return db.prepare(`${RES_SELECT} WHERE r.id = ? AND r.branch_id = ?`).get(id, branchId) as ResRow | undefined;
}

export function serviceNameOf(r: ResRow): string | null {
  return r.service_name ?? r.menu_name;
}

export function toReservation(r: ResRow, overlaps: OverlapInfo[] = []): Reservation {
  const isDraft = r.status === "draft";
  return {
    id: r.id,
    status: r.status,
    source: r.source,
    channel: r.channel,
    customerId: r.customer_id,
    // 초안은 들은 이름 그대로, 확정 뒤에는 고객 카드의 지금 이름
    customerName: isDraft ? (r.customer_name ?? r.c_name) : r.c_name,
    customerPhone: isDraft ? (r.customer_phone ?? r.c_phone) : r.c_phone,
    menuItemId: r.menu_item_id,
    serviceName: serviceNameOf(r),
    staffId: r.staff_id,
    startAt: r.start_at,
    endAt: r.end_at,
    memo: r.memo,
    rawText: r.raw_text,
    parse: r.parse_json ? (JSON.parse(r.parse_json) as ParseMeta) : null,
    createdAt: r.created_at,
    confirmedAt: r.confirmed_at,
    reminderStatus: r.reminder_status,
    createdByName: r.created_by_name,
    overlaps,
  };
}

// ---------------------------------------------------------------- 겹침

interface Span {
  id: number;
  staffId: number | null;
  startAt: string;
  endAt: string;
  label: string;
}

/** 같은 사람의 시간인가. 서비스하는 사람이 한 명이면 늘 같고, 담당이 비어 있으면 누구와도 겹칠 수 있다고 본다. */
function sameResource(a: number | null, b: number | null, single: boolean): boolean {
  return single || a === null || b === null || a === b;
}

const ACTIVE = ["requested", "confirmed"];
const CHECKED = new Set(["draft", "requested", "confirmed"]);

export function blockRows(db: DB, branchId: number, from: string, to: string): TimeBlock[] {
  return (
    db
      .prepare("SELECT id, staff_id, start_at, end_at, reason FROM time_blocks WHERE branch_id = ? AND start_at < ? AND end_at > ? ORDER BY start_at")
      .all(branchId, to, from) as { id: number; staff_id: number | null; start_at: string; end_at: string; reason: string }[]
  ).map((b) => ({ id: b.id, staffId: b.staff_id, startAt: b.start_at, endAt: b.end_at, reason: b.reason }));
}

/** 고치는 중인 시간이 다른 예약·막은 시간과 겹치는지. 확인 카드에서 시간을 바꿀 때 쓴다. */
export function overlapsFor(
  db: DB,
  branchId: number,
  span: { excludeId: number | null; staffId: number | null; startAt: string; endAt: string },
): OverlapInfo[] {
  const single = singleProviderId(db, branchId) !== null;
  const hits: OverlapInfo[] = [];
  const rows = db
    .prepare(`${RES_SELECT} WHERE r.branch_id = ? AND r.status IN (${ACTIVE.map(() => "?").join(",")}) AND r.start_at < ? AND r.end_at > ? ORDER BY r.start_at`)
    .all(branchId, ...ACTIVE, span.endAt, span.startAt) as ResRow[];
  for (const o of rows) {
    if (o.id === span.excludeId || !sameResource(span.staffId, o.staff_id, single)) continue;
    hits.push({ id: o.id, kind: "reservation", label: `${o.c_name ?? "이름 없음"} · ${serviceNameOf(o) ?? "시술"}`, startAt: o.start_at!, endAt: o.end_at! });
  }
  for (const b of blockRows(db, branchId, span.startAt, span.endAt)) {
    if (b.staffId === null || sameResource(span.staffId, b.staffId, single)) {
      hits.push({ id: b.id, kind: "block", label: b.reason || "막은 시간", startAt: b.startAt, endAt: b.endAt });
    }
  }
  return hits;
}

/** 예약 목록에 겹침 정보를 붙여 돌려준다. 확인 대기·확정 예약만 검사한다. */
export function withOverlaps(db: DB, branchId: number, rows: ResRow[]): Reservation[] {
  const timed = rows.filter((r) => r.start_at && r.end_at && CHECKED.has(r.status));
  if (!timed.length) return rows.map((r) => toReservation(r));
  const from = timed.reduce((m, r) => (r.start_at! < m ? r.start_at! : m), timed[0].start_at!);
  const to = timed.reduce((m, r) => (r.end_at! > m ? r.end_at! : m), timed[0].end_at!);
  const single = singleProviderId(db, branchId) !== null;
  const others: Span[] = (
    db
      .prepare(
        `${RES_SELECT} WHERE r.branch_id = ? AND r.status IN (${ACTIVE.map(() => "?").join(",")}) AND r.start_at < ? AND r.end_at > ?`,
      )
      .all(branchId, ...ACTIVE, to, from) as ResRow[]
  ).map((o) => ({
    id: o.id,
    staffId: o.staff_id,
    startAt: o.start_at!,
    endAt: o.end_at!,
    label: `${o.c_name ?? "이름 없음"} · ${serviceNameOf(o) ?? "시술"}`,
  }));
  const blocks = blockRows(db, branchId, from, to);

  return rows.map((r) => {
    if (!r.start_at || !r.end_at || !CHECKED.has(r.status)) return toReservation(r);
    const hits: OverlapInfo[] = [];
    for (const o of others) {
      if (o.id === r.id) continue;
      if (rangesOverlap(r.start_at, r.end_at, o.startAt, o.endAt) && sameResource(r.staff_id, o.staffId, single)) {
        hits.push({ id: o.id, kind: "reservation", label: o.label, startAt: o.startAt, endAt: o.endAt });
      }
    }
    for (const b of blocks) {
      const blocksThis = b.staffId === null || sameResource(r.staff_id, b.staffId, single);
      if (blocksThis && rangesOverlap(r.start_at, r.end_at, b.startAt, b.endAt)) {
        hits.push({ id: b.id, kind: "block", label: b.reason || "막은 시간", startAt: b.startAt, endAt: b.endAt });
      }
    }
    return toReservation(r, hits);
  });
}
