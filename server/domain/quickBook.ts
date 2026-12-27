// 손 안 대고 예약 넣기. "김민지 30일 2시 속눈썹 펌"처럼 말하면
// - 이름·날짜·시간·시술을 모두 확실히 알아듣고, 그 시간이 비어 있고, 고객이 누구인지 헷갈리지 않으면 바로 확정한다.
// - 하나라도 애매하면 지금처럼 초안으로 남기고 원장이 앱에서 확인한다.
// 시리 단축어(/hooks/voice/:token)와 앱의 '듣고 바로 넣기'가 같이 쓴다. 결과는 소리로 읽어 줄 짧은 말로도 돌려준다.

import type { ParseField, Reservation } from "../../shared/types.ts";
import { formatTimeKoSpoken, splitDateTime, WEEKDAYS_KO, weekdayOf } from "../../shared/time.ts";
import { randomToken } from "../lib/crypto.ts";
import { branchNow, getBranch, type BranchRow } from "./branches.ts";
import { AppError, type Deps } from "./deps.ts";
import { overlapsFor } from "./reservationView.ts";
import { changeTalk } from "../parse/korean.ts";
import { confirmReservation, createDraft, type SmsOutcome } from "./reservations.ts";
import type { UserRow } from "./users.ts";

export interface QuickBookResult {
  /** booked: 예약표에 바로 넣음, check: 초안으로 남김(앱에서 확인) */
  status: "booked" | "check";
  reservation: Reservation;
  /** 소리로 읽어 줄 말 */
  speech: string;
  /** 초안으로 남긴 까닭 */
  reasons: string[];
  sms: SmsOutcome | null;
}

const FIELD_KO: Record<ParseField, string> = { name: "이름", date: "날짜", time: "시간", service: "시술" };

function spokenDate(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${m}월 ${d}일 ${WEEKDAYS_KO[weekdayOf(date)]}요일`;
}

function spokenWhen(startAt: string): string {
  const { date, time } = splitDateTime(startAt);
  return `${spokenDate(date)} ${formatTimeKoSpoken(time)}`;
}

/** 은/는, 이/가 같은 받침 맞춤 */
function josa(word: string, withBatchim: string, without: string): string {
  const last = word.charCodeAt(word.length - 1);
  if (last < 0xac00 || last > 0xd7a3) return `${word}${without}`;
  return `${word}${(last - 0xac00) % 28 ? withBatchim : without}`;
}

/** 초안을 바로 확정해도 되는지 본다. 안 되면 까닭을 말로 돌려준다. */
function whyNotBook(deps: Deps, branch: BranchRow, r: Reservation, text: string): string[] {
  const reasons: string[] = [];
  // 취소·변경을 새 예약으로 확정하면 말과 반대로 된다. 다른 칸을 다 알아들었어도 사람이 본다.
  const talk = changeTalk(text);
  if (talk) return [talk === "cancel" ? "예약 취소 이야기 같아요" : "예약 변경 이야기 같아요"];
  const p = r.parse;
  if (!p || p.intent !== "booking") return ["예약인지 알아듣지 못했어요"];
  const missing = p.missing;
  if (missing.length) reasons.push(`${josa(missing.map((f) => FIELD_KO[f]).join(", "), "을", "를")} 못 알아들었어요`);
  const unsure = p.unsure.filter((f) => !missing.includes(f));
  if (unsure.length) reasons.push(`${josa(unsure.map((f) => FIELD_KO[f]).join(", "), "이", "가")} 확실하지 않아요`);
  if (reasons.length) return reasons;

  if (!r.customerId && p.customerCandidates.length > 1) reasons.push(`${r.customerName} 님이 여러 명이에요`);
  else if (!r.customerId && p.customerCandidates.length === 1 && r.customerPhone) reasons.push("번호가 다른 같은 이름 고객이 있어요");
  const now = branchNow(deps, branch);
  if (r.startAt && r.startAt < now.dateTime) reasons.push("이미 지난 시간이에요");
  if (r.startAt && r.endAt) {
    const hit = overlapsFor(deps.db, branch.id, { excludeId: r.id, staffId: r.staffId, startAt: r.startAt, endAt: r.endAt })[0];
    if (hit) reasons.push(`그 시간에 ${hit.kind === "block" ? "막아 둔 시간이" : `${hit.label.split(" · ")[0]} 님 예약이`} 있어요`);
  }
  return reasons;
}

export async function quickBook(deps: Deps, user: UserRow, branch: BranchRow, text: string): Promise<QuickBookResult> {
  const t = text.trim();
  if (!t) throw new AppError(400, "예약 내용을 말해 주세요.");
  const draft = await createDraft(deps, user, branch, { source: "voice", text: t });
  const reasons = whyNotBook(deps, branch, draft, t);

  if (!reasons.length) {
    try {
      const { reservation, sms } = await confirmReservation(deps, user, branch, draft.id, {
        customerId: draft.customerId ?? "new",
        name: draft.customerName ?? "",
        phone: draft.customerPhone,
        date: splitDateTime(draft.startAt!).date,
        time: splitDateTime(draft.startAt!).time,
        durationMin: null,
        menuItemId: draft.menuItemId,
        serviceName: draft.serviceName,
        staffId: draft.staffId,
        memo: draft.memo,
        channel: draft.channel ?? "phone",
        sendSms: !!branch.confirm_sms_default && !!draft.customerPhone,
      });
      const service = reservation.serviceName ?? draft.parse?.serviceText ?? "시술";
      const smsText = sms?.ok ? (sms.test ? " 문자는 시험 상태라 안 나갔어요." : " 확정 문자도 보냈어요.") : "";
      return {
        status: "booked",
        reservation,
        speech: `${spokenWhen(reservation.startAt!)}, ${reservation.customerName} 님 ${josa(service, "을", "를")} 넣었어요.${smsText}`,
        reasons: [],
        sms,
      };
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      reasons.push(err.message.replace(/[.。]$/, ""));
    }
  }

  deps.push.notifyBranch(branch.id, { title: "확인할 예약이 있어요", body: `${reasons[0]} · “${t.slice(0, 60)}”`, url: `/app/?r=${draft.id}`, tag: `r${draft.id}` });
  return {
    status: "check",
    reservation: draft,
    speech: `${reasons.join(". ")}. 앱에 넣어 뒀으니 확인해 주세요.`,
    reasons,
    sms: null,
  };
}

/** 바로 넣은 예약을 15분 안에는 초안으로 되돌려 고칠 수 있다. */
export const UNDO_MINUTES = 15;

export function revertQuickBook(deps: Deps, user: UserRow, branch: BranchRow, id: number): void {
  const since = new Date(deps.now().getTime() - UNDO_MINUTES * 60_000).toISOString();
  const changed = deps.db
    .prepare(
      `UPDATE reservations SET status = 'draft', confirmed_by = NULL, confirmed_at = NULL, reminder_status = NULL, reminder_at = NULL, updated_at = ?
       WHERE id = ? AND branch_id = ? AND status = 'confirmed' AND source = 'voice' AND confirmed_by = ? AND confirmed_at >= ?`,
    )
    .run(deps.now().toISOString(), id, branch.id, user.id, since).changes;
  if (!changed) throw new AppError(409, "되돌릴 수 있는 시간이 지났어요. 예약을 눌러 고치거나 취소해 주세요.");
  deps.events.bump(branch.id);
}

// ---------------------------------------------------------------- 사람별 주소 열쇠

export function voiceTokenUser(deps: Deps, token: string): { user: UserRow; branch: BranchRow } | null {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const user = deps.db.prepare("SELECT * FROM users WHERE voice_token = ? AND active = 1").get(token) as UserRow | undefined;
  if (!user) return null;
  const branch = getBranch(deps.db, user.branch_id);
  return branch ? { user, branch } : null;
}

export function voiceUrl(deps: Deps, user: UserRow): string | null {
  return user.voice_token ? `${deps.config.publicUrl}/hooks/voice/${user.voice_token}` : null;
}

/** 주소를 만들거나 새로 바꾼다. 옛 주소는 바로 못 쓴다. */
export function rotateVoiceToken(deps: Deps, user: UserRow): string {
  const token = randomToken(18);
  deps.db.prepare("UPDATE users SET voice_token = ? WHERE id = ?").run(token, user.id);
  return `${deps.config.publicUrl}/hooks/voice/${token}`;
}

export function clearVoiceToken(deps: Deps, user: UserRow): void {
  deps.db.prepare("UPDATE users SET voice_token = NULL WHERE id = ?").run(user.id);
}
