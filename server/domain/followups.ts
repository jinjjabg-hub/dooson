// 재방문 안내 문자: "속눈썹 펌을 받고 3개월이 지나면", "반영구를 받고 1년이 지나면" 같은 규칙으로 보낸다.
// 다시 오라는 문자는 광고성 정보라서(정보통신망법 제50조)
// - 광고 문자 수신에 동의한 고객에게만, 문자 거부 고객은 빼고
// - 맨 앞 '(광고)', 끝에 무료 수신거부 안내를 붙이고
// - 밤 9시부터 아침 8시 사이에는 보내지 않는다.

import type { FollowupOverview, FollowupRule, FollowupUnit } from "../../shared/types.ts";
import { isMobile } from "../../shared/phone.ts";
import { followupPeriodText, renderTemplate, wrapAdMessage } from "../../shared/sms.ts";
import { addDays, formatShortDateKo, isValidDate, splitDateTime } from "../../shared/time.ts";
import { AD_SEND_FROM, AD_SEND_UNTIL, bookingUrl, branchNow, shopPhoneText, type BranchRow } from "./branches.ts";
import { AppError, type Deps } from "./deps.ts";
import { dayRangeIso, sendSms, smsReady } from "./messaging.ts";

/** 기간이 찬 날을 놓쳤을 때(서버가 꺼져 있었거나 보내는 시각 전에 일이 생겼을 때) 며칠까지 늦게 보내는지 */
const GRACE_DAYS = 7;

const UNITS: readonly FollowupUnit[] = ["day", "week", "month", "year"];
const MAX_AMOUNT: Record<FollowupUnit, number> = { day: 730, week: 104, month: 36, year: 5 };

interface RuleRow {
  id: number;
  branch_id: number;
  name: string;
  menu_ids_json: string;
  after_amount: number;
  after_unit: FollowupUnit;
  template: string;
  enabled: number;
  start_date: string;
}

/** 날짜에 기간을 더한다(음수면 뺀다). 달·해는 말일을 넘지 않게 맞춘다: 1/31 + 1개월 = 2/28. */
export function addPeriod(date: string, amount: number, unit: FollowupUnit): string {
  if (unit === "day") return addDays(date, amount);
  if (unit === "week") return addDays(date, amount * 7);
  const months = unit === "month" ? amount : amount * 12;
  const [y, m, d] = date.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = total - ny * 12 + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

function menuIdsOf(r: RuleRow): number[] {
  try {
    const v = JSON.parse(r.menu_ids_json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x)) : [];
  } catch {
    return [];
  }
}

function toRule(deps: Deps, r: RuleRow): FollowupRule {
  const sent = deps.db.prepare("SELECT COUNT(*) AS n FROM followup_sends WHERE rule_id = ? AND status = 'sent'").get(r.id) as { n: number };
  return {
    id: r.id,
    name: r.name,
    menuIds: menuIdsOf(r),
    afterAmount: r.after_amount,
    afterUnit: r.after_unit,
    template: r.template,
    enabled: !!r.enabled,
    startDate: r.start_date,
    sentCount: sent.n,
  };
}

function ruleRows(deps: Deps, branchId: number): RuleRow[] {
  return deps.db.prepare("SELECT * FROM followup_rules WHERE branch_id = ? ORDER BY after_unit = 'year', after_amount, id").all(branchId) as RuleRow[];
}

function requireRule(deps: Deps, branchId: number, id: number): RuleRow {
  const r = deps.db.prepare("SELECT * FROM followup_rules WHERE id = ? AND branch_id = ?").get(id, branchId) as RuleRow | undefined;
  if (!r) throw new AppError(404, "재방문 안내를 찾지 못했어요.");
  return r;
}

export function followupOverview(deps: Deps, branch: BranchRow): FollowupOverview {
  const counts = deps.db
    .prepare("SELECT COUNT(*) AS total, COALESCE(SUM(ad_consent = 1 AND sms_opt_out = 0), 0) AS consent FROM customers WHERE branch_id = ?")
    .get(branch.id) as { total: number; consent: number };
  return { rules: ruleRows(deps, branch.id).map((r) => toRule(deps, r)), consentCount: counts.consent, customerCount: counts.total };
}

export interface FollowupInput {
  name?: string;
  menuIds?: number[];
  afterAmount?: number;
  afterUnit?: FollowupUnit;
  template?: string;
  enabled?: boolean;
}

function checkInput(deps: Deps, branch: BranchRow, p: FollowupInput, willBeEnabled: boolean): void {
  if (p.afterUnit !== undefined && !UNITS.includes(p.afterUnit)) throw new AppError(400, "기간 단위는 일, 주, 개월, 년 중에서 골라 주세요.");
  if (p.menuIds !== undefined) {
    const own = new Set(
      (deps.db.prepare("SELECT id FROM menu_items WHERE branch_id = ?").all(branch.id) as { id: number }[]).map((m) => m.id),
    );
    if (p.menuIds.some((id) => !own.has(id))) throw new AppError(400, "없는 시술이 들어 있어요.");
  }
  if (p.template !== undefined) {
    if (!p.template.trim()) throw new AppError(400, "보낼 문구를 써 주세요.");
    if (p.template.length > 1000) throw new AppError(400, "문구가 너무 길어요.");
  }
  if (p.name !== undefined && p.name.length > 40) throw new AppError(400, "이름이 너무 길어요.");
  if (willBeEnabled && !branch.followup_optout.trim()) {
    throw new AppError(400, "광고 문자에는 무료 수신거부 안내가 꼭 들어가야 해요. 먼저 '수신거부 안내'를 넣어 주세요.");
  }
}

function checkAmount(amount: number, unit: FollowupUnit): void {
  if (!Number.isInteger(amount) || amount < 1 || amount > MAX_AMOUNT[unit]) {
    throw new AppError(400, `기간은 1~${MAX_AMOUNT[unit]}${followupPeriodText(0, unit).slice(1)} 사이로 해 주세요.`);
  }
}

/** 이름을 따로 적지 않으면 '속눈썹 펌 3개월'처럼 만든다. */
function autoName(deps: Deps, branchId: number, menuIds: number[], amount: number, unit: FollowupUnit): string {
  const period = followupPeriodText(amount, unit);
  if (!menuIds.length) return `모든 시술 ${period}`;
  const first = deps.db.prepare("SELECT name FROM menu_items WHERE id = ? AND branch_id = ?").get(menuIds[0], branchId) as { name: string } | undefined;
  const more = menuIds.length > 1 ? ` 외 ${menuIds.length - 1}개` : "";
  return `${first?.name ?? "시술"}${more} ${period}`;
}

export function createFollowup(deps: Deps, branch: BranchRow, p: FollowupInput & { afterAmount: number; afterUnit: FollowupUnit; template: string }): FollowupRule {
  checkInput(deps, branch, p, p.enabled !== false);
  checkAmount(p.afterAmount, p.afterUnit);
  const menuIds = [...new Set(p.menuIds ?? [])];
  const name = p.name?.trim() || autoName(deps, branch.id, menuIds, p.afterAmount, p.afterUnit);
  const ts = deps.now().toISOString();
  const id = Number(
    deps.db
      .prepare(
        `INSERT INTO followup_rules (branch_id, name, menu_ids_json, after_amount, after_unit, template, enabled, start_date, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(branch.id, name, JSON.stringify(menuIds), p.afterAmount, p.afterUnit, p.template.trim(), p.enabled === false ? 0 : 1, branchNow(deps, branch).date, ts, ts)
      .lastInsertRowid,
  );
  return toRule(deps, requireRule(deps, branch.id, id));
}

export function updateFollowup(deps: Deps, branch: BranchRow, id: number, p: FollowupInput): FollowupRule {
  const row = requireRule(deps, branch.id, id);
  checkInput(deps, branch, p, p.enabled === true);
  const amount = p.afterAmount ?? row.after_amount;
  const unit = p.afterUnit ?? row.after_unit;
  checkAmount(amount, unit);
  const menuIds = p.menuIds !== undefined ? [...new Set(p.menuIds)] : menuIdsOf(row);
  const sets: string[] = ["after_amount = ?", "after_unit = ?", "menu_ids_json = ?", "updated_at = ?"];
  const vals: (string | number)[] = [amount, unit, JSON.stringify(menuIds), deps.now().toISOString()];
  if (p.name !== undefined) {
    sets.push("name = ?");
    vals.push(p.name.trim() || autoName(deps, branch.id, menuIds, amount, unit));
  }
  if (p.template !== undefined) {
    sets.push("template = ?");
    vals.push(p.template.trim());
  }
  if (p.enabled !== undefined) {
    sets.push("enabled = ?");
    vals.push(p.enabled ? 1 : 0);
    // 껐다 다시 켜면 그동안 쌓인 손님에게 한꺼번에 가지 않게 오늘부터 센다.
    if (p.enabled && !row.enabled) {
      sets.push("start_date = ?");
      vals.push(branchNow(deps, branch).date);
    }
  }
  deps.db.prepare(`UPDATE followup_rules SET ${sets.join(", ")} WHERE id = ? AND branch_id = ?`).run(...vals, id, branch.id);
  return toRule(deps, requireRule(deps, branch.id, id));
}

export function deleteFollowup(deps: Deps, branch: BranchRow, id: number): void {
  requireRule(deps, branch.id, id);
  deps.db.prepare("DELETE FROM followup_rules WHERE id = ? AND branch_id = ?").run(id, branch.id);
}

interface VisitRow {
  id: number;
  customer_id: number;
  start_at: string;
  menu_item_id: number | null;
  service: string | null;
  c_name: string;
  c_phone: string | null;
}

/**
 * 보내는 시각이 지나면, 기간이 찬 방문 손님에게 재방문 안내를 보낸다. 1분마다 불려도 규칙·방문마다 한 번만 보낸다.
 * 보내지 않는 경우: 광고 동의가 없거나 문자 거부, 휴대폰 번호가 아님, 그 뒤에 다시 왔거나 예약해 둠,
 * 오늘 이미 재방문 안내를 받음, 기간이 찬 날이 규칙을 만들기(켜기) 전이거나 7일보다 더 지남.
 */
export async function sendDueFollowups(deps: Deps, branch: BranchRow): Promise<number> {
  const optout = branch.followup_optout.trim();
  // 시험 상태에서는 보낸 것으로 기록하지 않는다. 문자를 연결하면 그때부터 보낸다.
  if (!optout || !smsReady(deps, branch)) return 0;
  const now = branchNow(deps, branch);
  if (now.time < branch.followup_time || now.time < AD_SEND_FROM || now.time >= AD_SEND_UNTIL) return 0;
  const rules = ruleRows(deps, branch.id).filter((r) => r.enabled);
  if (!rules.length) return 0;

  const today = now.date;
  const todayRange = dayRangeIso(branch, today);
  const candidates = deps.db.prepare(
    `SELECT r.id, r.customer_id, r.start_at, r.menu_item_id, COALESCE(m.name, r.service_name) AS service, c.name AS c_name, c.phone AS c_phone
     FROM reservations r
     JOIN customers c ON c.id = r.customer_id AND c.branch_id = r.branch_id
     LEFT JOIN menu_items m ON m.id = r.menu_item_id
     WHERE r.branch_id = ? AND r.status = 'completed' AND r.start_at >= ? AND r.start_at < ?
       AND c.ad_consent = 1 AND c.sms_opt_out = 0
       AND NOT EXISTS (SELECT 1 FROM followup_sends s WHERE s.rule_id = ? AND s.reservation_id = r.id)
       AND NOT EXISTS (
         SELECT 1 FROM reservations r2
         WHERE r2.customer_id = r.customer_id AND r2.id <> r.id AND r2.start_at > r.start_at
           AND r2.status IN ('requested', 'confirmed', 'completed'))
     ORDER BY r.start_at`,
  );
  const sentToday = deps.db.prepare("SELECT 1 FROM messages WHERE branch_id = ? AND customer_id = ? AND kind = 'followup' AND created_at >= ? AND created_at < ?");
  const claim = deps.db.prepare(
    "INSERT OR IGNORE INTO followup_sends (branch_id, rule_id, reservation_id, customer_id, status, created_at) VALUES (?, ?, ?, ?, 'sent', ?)",
  );
  const finish = deps.db.prepare("UPDATE followup_sends SET status = ?, message_id = ? WHERE rule_id = ? AND reservation_id = ?");

  let sent = 0;
  for (const rule of rules) {
    const menuIds = new Set(menuIdsOf(rule));
    // 기간이 오늘 찬 방문부터 GRACE_DAYS일 전에 찬 방문까지. 규칙을 만든 날보다 앞서 찬 것은 뺀다.
    const earliestDue = [addDays(today, -GRACE_DAYS), rule.start_date].sort().at(-1)!;
    const fromVisit = addPeriod(earliestDue, -rule.after_amount, rule.after_unit);
    const toVisit = addDays(addPeriod(today, -rule.after_amount, rule.after_unit), 1);
    // 말일 맞춤 때문에 하루 이틀 어긋날 수 있어 앞뒤로 넉넉히 읽고 아래에서 정확히 거른다.
    const rows = candidates.all(branch.id, `${addDays(fromVisit, -3)}T00:00`, `${addDays(toVisit, 3)}T00:00`, rule.id) as VisitRow[];
    for (const v of rows) {
      if (menuIds.size && (v.menu_item_id === null || !menuIds.has(v.menu_item_id))) continue;
      const visitDate = splitDateTime(v.start_at).date;
      const due = addPeriod(visitDate, rule.after_amount, rule.after_unit);
      if (!isValidDate(due) || due > today || due < earliestDue) continue;
      if (!v.c_phone || !isMobile(v.c_phone)) continue;
      if (sentToday.get(branch.id, v.customer_id, todayRange.from, todayRange.to)) continue;
      // 먼저 기록해 두고 보낸다. 두 번 보내는 일을 막는다.
      if (!claim.run(branch.id, rule.id, v.id, v.customer_id, deps.now().toISOString()).changes) continue;
      const body = wrapAdMessage(
        renderTemplate(rule.template, {
          샵이름: branch.name,
          예약링크: bookingUrl(deps.config, branch),
          매장번호: shopPhoneText(deps.config, branch),
          고객이름: v.c_name,
          날짜: formatShortDateKo(visitDate),
          시술: v.service ?? "시술",
          기간: followupPeriodText(rule.after_amount, rule.after_unit),
        }),
        optout,
      );
      const res = await sendSms(deps, branch, { kind: "followup", to: v.c_phone, body, customerId: v.customer_id, reservationId: v.id });
      finish.run(res.ok ? "sent" : "failed", res.messageId, rule.id, v.id);
      if (res.ok) sent++;
    }
  }
  if (sent) deps.events.bump(branch.id);
  return sent;
}

/** 설정 화면 미리보기용 예시 문자(광고 표시와 수신거부 안내까지 붙인 모양). */
export function previewFollowup(deps: Deps, branch: BranchRow, template: string, amount: number, unit: FollowupUnit, menuId: number | null): string {
  const menu = menuId
    ? (deps.db.prepare("SELECT name FROM menu_items WHERE id = ? AND branch_id = ?").get(menuId, branch.id) as { name: string } | undefined)
    : undefined;
  const body = renderTemplate(template, {
    샵이름: branch.name,
    예약링크: bookingUrl(deps.config, branch),
    매장번호: shopPhoneText(deps.config, branch),
    고객이름: "김민지",
    날짜: formatShortDateKo(addPeriod(branchNow(deps, branch).date, -amount, unit)),
    시술: menu?.name ?? "시술",
    기간: followupPeriodText(amount, unit),
  });
  return wrapAdMessage(body, branch.followup_optout.trim() || "무료거부 (수신거부 안내를 넣어 주세요)");
}
