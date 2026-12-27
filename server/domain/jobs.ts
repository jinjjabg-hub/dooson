// 1분마다 도는 일: 전날 안내 문자, 재방문 안내 문자, 끝난 예약 완료 처리, 오래된 초안·세션 정리.

import { addDays, localToIso } from "../../shared/time.ts";
import { allBranches, branchNow, type BranchRow } from "./branches.ts";
import type { Deps } from "./deps.ts";
import { deleteCustomer } from "./customers.ts";
import { sendDueFollowups } from "./followups.ts";
import { RES_SELECT, type ResRow } from "./reservationView.ts";
import { sendBookingSms } from "./reservations.ts";

const DRAFT_KEEP_DAYS = 14;

/**
 * 안내 시각(기본 10:00)이 지나면 내일 예약에 안내 문자를 보낸다. 예약마다 한 번만 보낸다.
 * - 취소·노쇼·완료된 예약은 확정 상태가 아니므로 보내지 않는다.
 * - 오늘 안내 시각 뒤에 확정된 예약은 방금 예약한 것이므로 보내지 않고 'skipped'로 남긴다.
 */
export async function sendDueReminders(deps: Deps, branch: BranchRow): Promise<number> {
  if (!branch.reminder_enabled) return 0;
  const now = branchNow(deps, branch);
  if (now.time < branch.reminder_time) return 0;
  const tomorrow = addDays(now.date, 1);
  const cutoff = localToIso(`${now.date}T${branch.reminder_time}`, branch.timezone);
  const rows = deps.db
    .prepare(`${RES_SELECT} WHERE r.branch_id = ? AND r.status = 'confirmed' AND r.reminder_status IS NULL AND r.start_at >= ? AND r.start_at < ?`)
    .all(branch.id, `${tomorrow}T00:00`, `${addDays(tomorrow, 1)}T00:00`) as ResRow[];
  const claim = deps.db.prepare("UPDATE reservations SET reminder_status = ?, reminder_at = ? WHERE id = ? AND reminder_status IS NULL");
  const mark = deps.db.prepare("UPDATE reservations SET reminder_status = ? WHERE id = ?");
  let sent = 0;
  for (const r of rows) {
    const ts = deps.now().toISOString();
    if (r.confirmed_at && r.confirmed_at > cutoff) {
      claim.run("skipped", ts, r.id);
      continue;
    }
    // 먼저 'sent'로 표시해 두고 보낸다. 두 번 보내는 일을 막는다.
    if (!claim.run("sent", ts, r.id).changes) continue;
    const res = await sendBookingSms(deps, branch, r, "reminder");
    if (res.ok && !res.test) sent++;
    else if (res.ok) mark.run("skipped", r.id);
    else mark.run(res.messageId === null ? "skipped" : "failed", r.id);
  }
  if (rows.length) deps.events.bump(branch.id);
  return sent;
}

/** 끝난 시각이 지난 확정 예약을 '완료'로 바꾼다. 노쇼는 원장이 따로 바꾼다. */
export function autoComplete(deps: Deps, branch: BranchRow): number {
  const now = branchNow(deps, branch).dateTime;
  const changes = deps.db
    .prepare("UPDATE reservations SET status = 'completed', updated_at = ? WHERE branch_id = ? AND status = 'confirmed' AND end_at <= ?")
    .run(deps.now().toISOString(), branch.id, now).changes;
  if (changes) deps.events.bump(branch.id);
  return changes;
}

/** 확정하지 않은 채 오래된 초안(인식 원문이 들어 있음)과 만료된 세션을 지운다. */
export function cleanup(deps: Deps): void {
  const nowMs = deps.now().getTime();
  deps.db.prepare("DELETE FROM reservations WHERE status = 'draft' AND created_at < ?").run(new Date(nowMs - DRAFT_KEEP_DAYS * 86_400_000).toISOString());
  deps.db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(new Date(nowMs).toISOString());
}

/** 개인정보 처리 안내의 약속: 마지막 방문·예약(또는 메모)로부터 3년이 지나면 고객 정보를 지운다. */
export const KEEP_YEARS = 3;

export function purgeExpired(deps: Deps): number {
  const cutoffIso = new Date(deps.now().getTime() - KEEP_YEARS * 365.25 * 86_400_000).toISOString();
  // 예약 시각(start_at)은 지점 현지 시각 글자다. 3년 기준에서 몇 시간 차이는 상관없어서 그대로 비교한다.
  const cutoffLocal = cutoffIso.slice(0, 16);
  const stale = deps.db
    .prepare(
      `SELECT c.id, c.branch_id FROM customers c
       WHERE c.created_at < ?
         AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.customer_id = c.id AND (r.start_at >= ? OR r.created_at >= ?))
         AND NOT EXISTS (SELECT 1 FROM customer_notes n WHERE n.customer_id = c.id AND n.created_at >= ?)`,
    )
    .all(cutoffIso, cutoffLocal, cutoffIso, cutoffIso) as { id: number; branch_id: number }[];
  for (const c of stale) deleteCustomer(deps, c.branch_id, c.id);
  // 고객 카드 없이 남은 기록(거절한 웹 신청 등)도 같은 기준으로 지운다.
  deps.db
    .prepare(
      `UPDATE reservations SET customer_name = '삭제된 고객', customer_phone = NULL, memo = '', raw_text = NULL, parse_json = NULL
       WHERE customer_id IS NULL AND customer_phone IS NOT NULL
         AND ((start_at IS NOT NULL AND start_at < ?) OR (start_at IS NULL AND created_at < ?))`,
    )
    .run(cutoffLocal, cutoffIso);
  deps.db.prepare("DELETE FROM missed_calls WHERE called_at < ?").run(cutoffIso);
  deps.db.prepare("DELETE FROM inquiries WHERE created_at < ?").run(cutoffIso);
  deps.db
    .prepare("UPDATE messages SET to_phone = substr(to_phone, 1, 3) || '****' || substr(to_phone, -4), body = '' WHERE created_at < ? AND body <> ''")
    .run(cutoffIso);
  return stale.length;
}

const PURGE_EVERY_MS = 6 * 3_600_000;
let lastPurgeMs = -Infinity;

export async function runJobs(deps: Deps): Promise<void> {
  for (const branch of allBranches(deps.db)) {
    try {
      autoComplete(deps, branch);
      await sendDueReminders(deps, branch);
      await sendDueFollowups(deps, branch);
    } catch (err) {
      console.error(`[작업] 지점 ${branch.id} 처리 중 오류`, err);
    }
  }
  cleanup(deps);
  const nowMs = deps.now().getTime();
  if (nowMs - lastPurgeMs >= PURGE_EVERY_MS) {
    lastPurgeMs = nowMs;
    const n = purgeExpired(deps);
    if (n) console.log(`[작업] 보관 기간(${KEEP_YEARS}년)이 지난 고객 ${n}명을 지웠어요.`);
  }
}

export function startScheduler(deps: Deps, intervalMs = 60_000): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runJobs(deps);
    } catch (err) {
      console.error("[작업] 오류", err);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
