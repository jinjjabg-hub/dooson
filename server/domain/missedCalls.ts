// 부재중 전화 → 예약 링크 문자.
// 착신전환(무응답 시 가상번호로 넘김) 서비스가 웹훅으로 번호를 알려 주면 1분 안에 문자를 보낸다.
// 같은 번호에는 하루 한 번만, 휴대폰에만, 제외 번호·수신 거부 고객에게는 보내지 않는다. 모든 전화는 기록한다.

import type { MissedCall } from "../../shared/types.ts";
import { formatPhone, isMobile, normalizePhone } from "../../shared/phone.ts";
import { renderTemplate } from "../../shared/sms.ts";
import { addDays } from "../../shared/time.ts";
import { bookingUrl, branchNow, shopPhoneText, type BranchRow } from "./branches.ts";
import { findByPhone } from "./customers.ts";
import { AppError, type Deps } from "./deps.ts";
import { dayRangeIso, sendSms } from "./messaging.ts";

export type SmsResult =
  | "sent"
  | "failed"
  | "test"
  | "skipped_not_mobile"
  | "skipped_excluded"
  | "skipped_daily"
  | "skipped_disabled"
  | "skipped_opt_out"
  | "skipped_duplicate"
  | "not_sent";

export const SMS_RESULT_LABEL: Record<SmsResult, string> = {
  sent: "예약 링크 문자 보냄",
  failed: "문자 실패",
  test: "시험 상태라 문자는 안 나감",
  skipped_not_mobile: "휴대폰이 아니라 안 보냄",
  skipped_excluded: "제외 번호라 안 보냄",
  skipped_daily: "오늘 이미 보내서 안 보냄",
  skipped_disabled: "자동 문자 꺼짐",
  skipped_opt_out: "수신 거부 고객",
  skipped_duplicate: "같은 전화 중복",
  not_sent: "기록만 함",
};

const DEDUPE_MS = 60_000;

interface MissedRow {
  id: number;
  phone: string;
  called_at: string;
  customer_id: number | null;
  customer_name: string | null;
  sms_result: SmsResult;
  status: "open" | "done";
  source: "forward" | "manual";
  booked: number;
  inquired: number;
}

function toMissedCall(r: MissedRow): MissedCall {
  return {
    id: r.id,
    phone: r.phone,
    calledAt: r.called_at,
    customerId: r.customer_id,
    customerName: r.customer_name,
    smsResult: r.sms_result,
    smsResultLabel: SMS_RESULT_LABEL[r.sms_result] ?? r.sms_result,
    status: r.status,
    source: r.source,
    followUp: r.booked ? "booked" : r.inquired ? "inquiry" : "none",
  };
}

const LIST_SQL = `SELECT mc.id, mc.phone, mc.called_at, mc.customer_id, mc.sms_result, mc.status, mc.source, c.name AS customer_name,
  EXISTS (SELECT 1 FROM reservations r WHERE r.branch_id = mc.branch_id AND r.created_at >= mc.called_at
          AND r.status NOT IN ('draft', 'cancelled') AND (r.customer_phone = mc.phone OR (mc.customer_id IS NOT NULL AND r.customer_id = mc.customer_id))) AS booked,
  EXISTS (SELECT 1 FROM inquiries i WHERE i.branch_id = mc.branch_id AND i.phone = mc.phone AND i.created_at >= mc.called_at) AS inquired
FROM missed_calls mc LEFT JOIN customers c ON c.id = mc.customer_id`;

/** 최근 days일 동안의 부재중 전화와, 그 전이라도 7일 안에 아직 처리하지 않은 것. */
export function listMissedCalls(deps: Deps, branch: BranchRow, days: number): MissedCall[] {
  const today = branchNow(deps, branch).date;
  const since = dayRangeIso(branch, addDays(today, -(days - 1))).from;
  const openSince = dayRangeIso(branch, addDays(today, -6)).from;
  return (
    deps.db
      .prepare(`${LIST_SQL} WHERE mc.branch_id = ? AND (mc.called_at >= ? OR (mc.status = 'open' AND mc.called_at >= ?)) ORDER BY mc.called_at DESC LIMIT 200`)
      .all(branch.id, since, openSince) as MissedRow[]
  ).map(toMissedCall);
}

function getMissed(deps: Deps, branchId: number, id: number): MissedCall | undefined {
  const r = deps.db.prepare(`${LIST_SQL} WHERE mc.id = ? AND mc.branch_id = ?`).get(id, branchId) as MissedRow | undefined;
  return r ? toMissedCall(r) : undefined;
}

export interface MissedCallInput {
  phone: string;
  source: "forward" | "manual";
  /** 착신전환 서비스가 알려 준 시각(ISO). 없거나 이상하면 지금. */
  calledAt?: string | null;
  /** 직접 기록할 때: 문자를 보낼지 */
  send?: boolean;
}

export async function recordMissedCall(deps: Deps, branch: BranchRow, input: MissedCallInput): Promise<{ call: MissedCall; duplicate: boolean }> {
  const phone = normalizePhone(input.phone);
  if (!phone) throw new AppError(400, "전화번호가 올바르지 않아요.");
  const nowMs = deps.now().getTime();
  const reported = input.calledAt ? Date.parse(input.calledAt) : NaN;
  const calledAt = new Date(Number.isFinite(reported) && Math.abs(reported - nowMs) < 86_400_000 ? reported : nowMs).toISOString();

  // 같은 전화가 두 번 들어오면(서비스 재시도 등) 한 번만 처리한다.
  const recent = deps.db
    .prepare("SELECT id FROM missed_calls WHERE branch_id = ? AND phone = ? AND called_at >= ? ORDER BY id DESC LIMIT 1")
    .get(branch.id, phone, new Date(nowMs - DEDUPE_MS).toISOString()) as { id: number } | undefined;
  if (recent && input.source === "forward") return { call: getMissed(deps, branch.id, recent.id)!, duplicate: true };

  const customer = findByPhone(deps.db, branch.id, phone);
  const id = Number(
    deps.db
      .prepare("INSERT INTO missed_calls (branch_id, phone, called_at, customer_id, sms_result, source, created_at) VALUES (?, ?, ?, ?, 'not_sent', ?, ?)")
      .run(branch.id, phone, calledAt, customer?.id ?? null, input.source, new Date(nowMs).toISOString()).lastInsertRowid,
  );

  const result = await decideAndSend(deps, branch, phone, customer?.id ?? null, customer?.sms_opt_out === 1, input);
  deps.db.prepare("UPDATE missed_calls SET sms_result = ?, message_id = ? WHERE id = ?").run(result.result, result.messageId, id);
  deps.events.bump(branch.id);

  const call = getMissed(deps, branch.id, id)!;
  if (input.source === "forward") {
    deps.push.notifyBranch(branch.id, {
      title: "부재중 전화",
      body: `${formatPhone(phone)}${customer ? ` (${customer.name})` : ""} · ${call.smsResultLabel}`,
      url: "/app/",
      tag: `mc${id}`,
    });
  }
  return { call, duplicate: false };
}

async function decideAndSend(
  deps: Deps,
  branch: BranchRow,
  phone: string,
  customerId: number | null,
  optedOut: boolean,
  input: MissedCallInput,
): Promise<{ result: SmsResult; messageId: number | null }> {
  const manual = input.source === "manual";
  if (manual && !input.send) return { result: "not_sent", messageId: null };
  if (!manual && !branch.missed_call_enabled) return { result: "skipped_disabled", messageId: null };
  if (!isMobile(phone)) return { result: "skipped_not_mobile", messageId: null };
  if (deps.db.prepare("SELECT 1 FROM excluded_numbers WHERE branch_id = ? AND phone = ?").get(branch.id, phone)) {
    return { result: "skipped_excluded", messageId: null };
  }
  if (optedOut) return { result: "skipped_opt_out", messageId: null };
  if (!manual) {
    const { from } = dayRangeIso(branch, branchNow(deps, branch).date);
    const sentToday = deps.db
      .prepare("SELECT 1 FROM messages WHERE branch_id = ? AND to_phone = ? AND kind = 'missed_call' AND status = 'sent' AND provider <> 'console' AND created_at >= ?")
      .get(branch.id, phone, from);
    if (sentToday) return { result: "skipped_daily", messageId: null };
  }
  const body = renderTemplate(branch.missed_call_template, {
    샵이름: branch.name,
    예약링크: bookingUrl(deps.config, branch),
    매장번호: shopPhoneText(deps.config, branch),
  });
  const sent = await sendSms(deps, branch, { kind: "missed_call", to: phone, body, customerId });
  return { result: !sent.ok ? "failed" : sent.test ? "test" : "sent", messageId: sent.messageId };
}

export function setMissedCallStatus(deps: Deps, branch: BranchRow, id: number, status: "open" | "done"): MissedCall {
  if (!deps.db.prepare("UPDATE missed_calls SET status = ? WHERE id = ? AND branch_id = ?").run(status, id, branch.id).changes) {
    throw new AppError(404, "없는 기록이에요.");
  }
  deps.events.bump(branch.id);
  return getMissed(deps, branch.id, id)!;
}

// ---------------------------------------------------------------- 제외 번호

export function listExcluded(deps: Deps, branch: BranchRow): { id: number; phone: string; label: string }[] {
  return deps.db.prepare("SELECT id, phone, label FROM excluded_numbers WHERE branch_id = ? ORDER BY id DESC").all(branch.id) as {
    id: number;
    phone: string;
    label: string;
  }[];
}

export function addExcluded(deps: Deps, branch: BranchRow, phoneInput: string, label: string): void {
  const phone = normalizePhone(phoneInput);
  if (!phone) throw new AppError(400, "전화번호가 올바르지 않아요.");
  if (label.length > 30) throw new AppError(400, "이름표가 너무 길어요.");
  deps.db.prepare("INSERT OR IGNORE INTO excluded_numbers (branch_id, phone, label) VALUES (?, ?, ?)").run(branch.id, phone, label.trim());
}

export function removeExcluded(deps: Deps, branch: BranchRow, id: number): void {
  deps.db.prepare("DELETE FROM excluded_numbers WHERE id = ? AND branch_id = ?").run(id, branch.id);
}
