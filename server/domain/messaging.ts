// 문자 보내기와 발송 기록. 모든 문자는 messages 표에 남고 비용(원, 부가세 별도)도 함께 적는다.

import type { DB } from "../db/index.ts";
import type { MessageLog } from "../../shared/types.ts";
import { isMobile, normalizePhone } from "../../shared/phone.ts";
import { smsCostWon, smsTypeOf } from "../../shared/sms.ts";
import { addDays, localToIso } from "../../shared/time.ts";
import { smsSenderOf, type BranchRow } from "./branches.ts";
import type { Deps } from "./deps.ts";

export type MessageKind = MessageLog["kind"];

export interface SendSmsInput {
  kind: MessageKind;
  to: string;
  body: string;
  customerId?: number | null;
  reservationId?: number | null;
}

export type SendSmsResult = { ok: true; messageId: number } | { ok: false; messageId: number | null; error: string };

export async function sendSms(deps: Deps, branch: BranchRow, input: SendSmsInput): Promise<SendSmsResult> {
  const to = normalizePhone(input.to);
  if (!to || !isMobile(to)) return { ok: false, messageId: null, error: "휴대폰 번호가 아니라서 문자를 보내지 않았어요." };
  const body = input.body.trim();
  if (!body) return { ok: false, messageId: null, error: "보낼 내용이 없어요." };
  const msgType = smsTypeOf(body);
  if (msgType === "LMS" && body.length > 1000) return { ok: false, messageId: null, error: "문자가 너무 길어요." };

  const from = smsSenderOf(deps.config, branch);
  const result = from
    ? await deps.sms.send({ to, from, text: body })
    : ({ ok: false, error: "발신번호가 없어요. 설정에서 발신번호를 등록해 주세요." } as const);

  const messageId = Number(
    deps.db
      .prepare(
        `INSERT INTO messages (branch_id, kind, to_phone, customer_id, reservation_id, body, msg_type, status, provider, provider_id, error, cost_won, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        branch.id,
        input.kind,
        to,
        input.customerId ?? null,
        input.reservationId ?? null,
        body,
        msgType,
        result.ok ? "sent" : "failed",
        deps.sms.name,
        result.ok ? result.providerId : null,
        result.ok ? null : result.error,
        result.ok ? smsCostWon(body) : 0,
        deps.now().toISOString(),
      ).lastInsertRowid,
  );
  return result.ok ? { ok: true, messageId } : { ok: false, messageId, error: result.error };
}

interface MessageRow {
  id: number;
  kind: MessageKind;
  to_phone: string;
  body: string;
  msg_type: "SMS" | "LMS";
  status: "sent" | "failed";
  cost_won: number;
  error: string | null;
  created_at: string;
}

function toLog(m: MessageRow): MessageLog {
  return {
    id: m.id,
    kind: m.kind,
    toPhone: m.to_phone,
    body: m.body,
    msgType: m.msg_type,
    status: m.status,
    costWon: m.cost_won,
    error: m.error,
    createdAt: m.created_at,
  };
}

/** 한 달 치 발송 기록과 합계. month는 'YYYY-MM'(지점 현지 기준). */
export function monthlyMessages(db: DB, branch: BranchRow, month: string): { items: MessageLog[]; count: number; sentCount: number; totalCostWon: number } {
  const from = localToIso(`${month}-01T00:00`, branch.timezone);
  const [y, m] = month.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  const to = localToIso(`${next}-01T00:00`, branch.timezone);
  const rows = db
    .prepare("SELECT * FROM messages WHERE branch_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at DESC")
    .all(branch.id, from, to) as MessageRow[];
  const sent = rows.filter((r) => r.status === "sent");
  return {
    items: rows.slice(0, 300).map(toLog),
    count: rows.length,
    sentCount: sent.length,
    totalCostWon: sent.reduce((s, r) => s + r.cost_won, 0),
  };
}

/** 지점 현지 날짜(date) 하루가 UTC로 언제부터 언제까지인지. 기록 시각과 비교할 때 쓴다. */
export function dayRangeIso(branch: BranchRow, date: string): { from: string; to: string } {
  return { from: localToIso(`${date}T00:00`, branch.timezone), to: localToIso(`${addDays(date, 1)}T00:00`, branch.timezone) };
}
