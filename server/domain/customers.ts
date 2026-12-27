// 고객 명단, 고객 카드, 고객 메모.

import type { DB } from "../db/index.ts";
import type { CustomerCandidate, CustomerCard, CustomerListItem, CustomerNote } from "../../shared/types.ts";
import { normalizePhone } from "../../shared/phone.ts";
import { addDays, splitDateTime } from "../../shared/time.ts";
import { branchNow, type BranchRow } from "./branches.ts";
import { AppError, type Deps } from "./deps.ts";
import { RES_SELECT, serviceNameOf, withOverlaps, type ResRow } from "./reservationView.ts";

export interface CustomerRow {
  id: number;
  branch_id: number;
  name: string;
  phone: string | null;
  sms_opt_out: number;
  ad_consent: number;
  ad_consent_at: string | null;
  source: string;
  created_at: string;
  updated_at: string;
}

export function getCustomer(db: DB, branchId: number, id: number): CustomerRow | undefined {
  return db.prepare("SELECT * FROM customers WHERE id = ? AND branch_id = ?").get(id, branchId) as CustomerRow | undefined;
}

export function findByPhone(db: DB, branchId: number, phone: string | null): CustomerRow | undefined {
  if (!phone) return undefined;
  return db.prepare("SELECT * FROM customers WHERE branch_id = ? AND phone = ?").get(branchId, phone) as CustomerRow | undefined;
}

export function customerNameExists(db: DB, branchId: number): (name: string) => boolean {
  const stmt = db.prepare("SELECT 1 FROM customers WHERE branch_id = ? AND name = ? LIMIT 1");
  return (name) => !!stmt.get(branchId, name);
}

// ---------------------------------------------------------------- 찾기

const CHO = ["ㄱ", "ㄲ", "ㄴ", "ㄷ", "ㄸ", "ㄹ", "ㅁ", "ㅂ", "ㅃ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅉ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];

/** '김민지' → 'ㄱㅁㅈ'. 초성으로 찾을 때 쓴다. */
export function chosung(s: string): string {
  return [...s]
    .map((ch) => {
      const c = ch.charCodeAt(0) - 0xac00;
      return c >= 0 && c < 11172 ? CHO[Math.floor(c / 588)] : ch;
    })
    .join("");
}

interface ListRow extends CustomerRow {
  last_visit: string | null;
  visit_count: number;
  next_visit: string | null;
}

const LIST_SELECT = `SELECT c.*,
  (SELECT MAX(r.start_at) FROM reservations r WHERE r.customer_id = c.id AND r.status = 'completed') AS last_visit,
  (SELECT COUNT(*) FROM reservations r WHERE r.customer_id = c.id AND r.status = 'completed') AS visit_count,
  (SELECT MIN(r.start_at) FROM reservations r WHERE r.customer_id = c.id AND r.status IN ('confirmed', 'requested') AND r.start_at >= @now) AS next_visit
FROM customers c WHERE c.branch_id = @branch`;

function toListItem(r: ListRow): CustomerListItem {
  return { id: r.id, name: r.name, phone: r.phone, lastVisit: r.last_visit, visitCount: r.visit_count, nextVisit: r.next_visit };
}

export function searchCustomers(deps: Deps, branch: BranchRow, q: string): CustomerListItem[] {
  const now = branchNow(deps, branch).dateTime;
  const query = q.trim();
  const order = "ORDER BY COALESCE(next_visit, last_visit, c.created_at) DESC";
  if (!query) {
    return (deps.db.prepare(`${LIST_SELECT} ${order} LIMIT 100`).all({ now, branch: branch.id }) as ListRow[]).map(toListItem);
  }
  if (/^[ㄱ-ㅎ]+$/.test(query)) {
    const all = deps.db.prepare(`${LIST_SELECT} ${order}`).all({ now, branch: branch.id }) as ListRow[];
    return all.filter((r) => chosung(r.name).includes(query)).slice(0, 100).map(toListItem);
  }
  const digits = query.replace(/\D/g, "");
  if (digits.length >= 3 && digits.length === query.replace(/[\s-]/g, "").length) {
    return (
      deps.db.prepare(`${LIST_SELECT} AND c.phone LIKE @like ${order} LIMIT 100`).all({ now, branch: branch.id, like: `%${digits}%` }) as ListRow[]
    ).map(toListItem);
  }
  return (
    deps.db.prepare(`${LIST_SELECT} AND c.name LIKE @like ${order} LIMIT 100`).all({ now, branch: branch.id, like: `%${query}%` }) as ListRow[]
  ).map(toListItem);
}

function lastVisitOf(db: DB, customerId: number): string | null {
  const r = db.prepare("SELECT MAX(start_at) AS v FROM reservations WHERE customer_id = ? AND status = 'completed'").get(customerId) as {
    v: string | null;
  };
  return r.v;
}

function toCandidate(db: DB, c: CustomerRow): CustomerCandidate {
  return { id: c.id, name: c.name, phone: c.phone, lastVisit: lastVisitOf(db, c.id) };
}

/** 예약 초안의 이름·번호로 기존 고객 후보를 찾는다. 번호가 맞으면 그 한 명만. */
export function findCandidates(db: DB, branchId: number, q: { name: string | null; phone: string | null; phoneTail?: string | null }): CustomerCandidate[] {
  const byPhone = findByPhone(db, branchId, q.phone);
  if (byPhone) return [toCandidate(db, byPhone)];
  const found = new Map<number, CustomerRow>();
  if (q.phoneTail && /^\d{4}$/.test(q.phoneTail)) {
    for (const c of db.prepare("SELECT * FROM customers WHERE branch_id = ? AND phone LIKE ? LIMIT 5").all(branchId, `%${q.phoneTail}`) as CustomerRow[]) {
      found.set(c.id, c);
    }
  }
  if (q.name) {
    let rows = db.prepare("SELECT * FROM customers WHERE branch_id = ? AND name = ? ORDER BY updated_at DESC LIMIT 5").all(branchId, q.name) as CustomerRow[];
    // 성 없이 '민지'라고만 했으면 '김민지', '이민지'를 후보로
    if (!rows.length && q.name.length <= 2) {
      rows = db.prepare("SELECT * FROM customers WHERE branch_id = ? AND name LIKE ? ORDER BY updated_at DESC LIMIT 5").all(branchId, `_${q.name}`) as CustomerRow[];
    }
    for (const c of rows) found.set(c.id, c);
  }
  return [...found.values()].slice(0, 6).map((c) => toCandidate(db, c));
}

// ---------------------------------------------------------------- 만들기·고치기

export function validName(name: string): string {
  const n = name.trim().replace(/\s+/g, " ");
  if (!n) throw new AppError(400, "고객 이름을 써 주세요.");
  if (n.length > 30) throw new AppError(400, "고객 이름이 너무 길어요.");
  return n;
}

export function validPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const p = normalizePhone(phone);
  if (!p) throw new AppError(400, "전화번호가 올바르지 않아요.");
  return p;
}

export function createCustomer(deps: Deps, branchId: number, input: { name: string; phone?: string | null; source?: string }): CustomerRow {
  const name = validName(input.name);
  const phone = validPhone(input.phone);
  const dup = findByPhone(deps.db, branchId, phone);
  if (dup) throw new AppError(409, `이 번호를 쓰는 고객(${dup.name})이 이미 있어요.`);
  const id = Number(
    deps.db
      .prepare("INSERT INTO customers (branch_id, name, phone, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(branchId, name, phone, input.source ?? "manual", deps.now().toISOString(), deps.now().toISOString()).lastInsertRowid,
  );
  return getCustomer(deps.db, branchId, id)!;
}

export interface CustomerPatch {
  name?: string;
  phone?: string | null;
  smsOptOut?: boolean;
  adConsent?: boolean;
}

export function updateCustomer(deps: Deps, branchId: number, id: number, p: CustomerPatch): void {
  const current = getCustomer(deps.db, branchId, id);
  if (!current) throw new AppError(404, "없는 고객이에요.");
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  if (p.name !== undefined) {
    sets.push("name = ?");
    vals.push(validName(p.name));
  }
  if (p.phone !== undefined) {
    const phone = validPhone(p.phone);
    const dup = findByPhone(deps.db, branchId, phone);
    if (dup && dup.id !== id) throw new AppError(409, `이 번호를 쓰는 고객(${dup.name})이 이미 있어요.`);
    sets.push("phone = ?");
    vals.push(phone);
  }
  if (p.smsOptOut !== undefined) {
    sets.push("sms_opt_out = ?");
    vals.push(p.smsOptOut ? 1 : 0);
  }
  if (p.adConsent !== undefined) {
    // 동의한 때를 남긴다(언제 동의받았는지 확인할 수 있어야 해요). 이미 동의한 고객은 처음 날짜를 그대로 두고, 끄면 비운다.
    sets.push("ad_consent = ?", "ad_consent_at = ?");
    vals.push(p.adConsent ? 1 : 0, p.adConsent ? (current.ad_consent_at ?? deps.now().toISOString()) : null);
  }
  if (!sets.length) return;
  sets.push("updated_at = ?");
  vals.push(deps.now().toISOString());
  deps.db.prepare(`UPDATE customers SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
  deps.events.bump(branchId);
}

/** 고객 정보를 지운다(개인정보 삭제 요청). 지난 예약은 매출 기록으로 남기되 이름·번호·메모는 지운다. */
export function deleteCustomer(deps: Deps, branchId: number, id: number): void {
  const c = getCustomer(deps.db, branchId, id);
  if (!c) throw new AppError(404, "없는 고객이에요.");
  deps.db.transaction(() => {
    deps.db
      .prepare("UPDATE reservations SET customer_name = '삭제된 고객', customer_phone = NULL, memo = '', raw_text = NULL, parse_json = NULL WHERE customer_id = ?")
      .run(id);
    deps.db.prepare("UPDATE messages SET to_phone = substr(to_phone, 1, 3) || '****' || substr(to_phone, -4) WHERE customer_id = ?").run(id);
    deps.db.prepare("UPDATE missed_calls SET phone = substr(phone, 1, 3) || '****' || substr(phone, -4) WHERE customer_id = ?").run(id);
    deps.db.prepare("DELETE FROM inquiries WHERE customer_id = ?").run(id);
    deps.db.prepare("DELETE FROM customers WHERE id = ?").run(id);
  })();
  deps.events.bump(branchId);
}

// ---------------------------------------------------------------- 메모

export function addNote(deps: Deps, branchId: number, customerId: number, userId: number, body: string, input: "text" | "voice"): CustomerNote {
  if (!getCustomer(deps.db, branchId, customerId)) throw new AppError(404, "없는 고객이에요.");
  const text = body.trim();
  if (!text) throw new AppError(400, "메모 내용을 써 주세요.");
  if (text.length > 2000) throw new AppError(400, "메모가 너무 길어요.");
  const now = deps.now().toISOString();
  const id = Number(
    deps.db
      .prepare("INSERT INTO customer_notes (branch_id, customer_id, body, input, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(branchId, customerId, text, input, userId, now).lastInsertRowid,
  );
  deps.db.prepare("UPDATE customers SET updated_at = ? WHERE id = ?").run(now, customerId);
  deps.events.bump(branchId);
  return notesOf(deps.db, customerId).find((n) => n.id === id)!;
}

export function deleteNote(deps: Deps, branchId: number, noteId: number): void {
  const r = deps.db.prepare("DELETE FROM customer_notes WHERE id = ? AND branch_id = ?").run(noteId, branchId);
  if (!r.changes) throw new AppError(404, "없는 메모예요.");
  deps.events.bump(branchId);
}

function notesOf(db: DB, customerId: number): CustomerNote[] {
  return (
    db
      .prepare(
        `SELECT n.id, n.body, n.input, n.created_at, u.name AS created_by_name FROM customer_notes n
         LEFT JOIN users u ON u.id = n.created_by WHERE n.customer_id = ? ORDER BY n.created_at DESC, n.id DESC LIMIT 200`,
      )
      .all(customerId) as { id: number; body: string; input: "text" | "voice"; created_at: string; created_by_name: string | null }[]
  ).map((n) => ({ id: n.id, body: n.body, input: n.input, createdAt: n.created_at, createdByName: n.created_by_name }));
}

// ---------------------------------------------------------------- 고객 카드

export function customerCard(deps: Deps, branch: BranchRow, id: number): CustomerCard {
  const c = getCustomer(deps.db, branch.id, id);
  if (!c) throw new AppError(404, "없는 고객이에요.");
  const now = branchNow(deps, branch).dateTime;
  const rows = deps.db
    .prepare(`${RES_SELECT} WHERE r.customer_id = ? AND r.branch_id = ? AND r.status != 'draft' ORDER BY r.start_at DESC LIMIT 300`)
    .all(id, branch.id) as ResRow[];
  const isUpcoming = (r: ResRow) => (r.status === "confirmed" || r.status === "requested") && !!r.start_at && r.start_at >= now;
  const upcomingRows = rows.filter(isUpcoming).reverse();
  const historyRows = rows.filter((r) => !isUpcoming(r)).slice(0, 60);

  let retouchDue: CustomerCard["retouchDue"] = null;
  const lastDone = rows.find((r) => r.status === "completed" && r.start_at);
  if (lastDone && lastDone.menu_retouch_days && !upcomingRows.length) {
    retouchDue = {
      date: addDays(splitDateTime(lastDone.start_at!).date, lastDone.menu_retouch_days),
      serviceName: serviceNameOf(lastDone) ?? "시술",
    };
  }
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  return {
    id: c.id,
    name: c.name,
    phone: c.phone,
    smsOptOut: !!c.sms_opt_out,
    adConsent: !!c.ad_consent,
    adConsentAt: c.ad_consent_at,
    createdAt: c.created_at,
    notes: notesOf(deps.db, id),
    upcoming: withOverlaps(deps.db, branch.id, upcomingRows),
    history: withOverlaps(deps.db, branch.id, historyRows),
    stats: { visits: count("completed"), noShows: count("no_show"), cancels: count("cancelled") },
    retouchDue,
  };
}

// ---------------------------------------------------------------- 내보내기

function csvCell(v: string | number | null): string {
  let s = v === null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // 엑셀 수식으로 읽히지 않게
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 엑셀에서 바로 열리는 CSV(UTF-8 BOM). */
export function exportCustomersCsv(deps: Deps, branch: BranchRow): string {
  const now = branchNow(deps, branch).dateTime;
  const rows = deps.db.prepare(`${LIST_SELECT} ORDER BY c.name`).all({ now, branch: branch.id }) as ListRow[];
  const notes = deps.db.prepare("SELECT body FROM customer_notes WHERE customer_id = ? ORDER BY created_at DESC LIMIT 20");
  const lines = [["이름", "전화번호", "방문 횟수", "마지막 방문", "다음 예약", "문자 수신 거부", "메모"].join(",")];
  for (const r of rows) {
    const memo = (notes.all(r.id) as { body: string }[]).map((n) => n.body.replace(/\s+/g, " ")).join(" / ");
    lines.push(
      [r.name, r.phone, r.visit_count, r.last_visit?.replace("T", " ") ?? null, r.next_visit?.replace("T", " ") ?? null, r.sms_opt_out ? "예" : "", memo]
        .map(csvCell)
        .join(","),
    );
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
