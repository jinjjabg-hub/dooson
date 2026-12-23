// 웹 예약 페이지의 '다른 용건 남기기'. 부재중 문자에 답장한 내용은 원장 폰으로 가므로, 앱에 남길 문의는 여기로 받는다.

import type { Inquiry } from "../../shared/types.ts";
import { formatPhone, isMobile } from "../../shared/phone.ts";
import type { BranchRow } from "./branches.ts";
import { findByPhone, validName, validPhone } from "./customers.ts";
import { AppError, type Deps } from "./deps.ts";

interface InquiryRow {
  id: number;
  name: string;
  phone: string;
  body: string;
  customer_id: number | null;
  status: "open" | "done";
  created_at: string;
}

function toInquiry(r: InquiryRow): Inquiry {
  return { id: r.id, name: r.name, phone: r.phone, body: r.body, customerId: r.customer_id, status: r.status, createdAt: r.created_at };
}

export function listInquiries(deps: Deps, branch: BranchRow, status: "open" | "all"): Inquiry[] {
  const rows = deps.db
    .prepare(`SELECT * FROM inquiries WHERE branch_id = ? ${status === "open" ? "AND status = 'open'" : ""} ORDER BY created_at DESC LIMIT 100`)
    .all(branch.id) as InquiryRow[];
  return rows.map(toInquiry);
}

export function createInquiry(deps: Deps, branch: BranchRow, input: { name: string; phone: string; body: string }): void {
  const name = validName(input.name);
  const phone = validPhone(input.phone);
  if (!phone || !isMobile(phone)) throw new AppError(400, "연락받을 휴대폰 번호를 써 주세요.");
  const body = input.body.trim();
  if (!body) throw new AppError(400, "남길 내용을 써 주세요.");
  if (body.length > 1000) throw new AppError(400, "내용이 너무 길어요. 1000자 안으로 써 주세요.");
  const open = (deps.db.prepare("SELECT COUNT(*) AS n FROM inquiries WHERE branch_id = ? AND phone = ? AND status = 'open'").get(branch.id, phone) as { n: number }).n;
  if (open >= 5) throw new AppError(429, "이미 남긴 문의가 많아요. 샵에서 연락드릴 때까지 기다려 주세요.");
  const customer = findByPhone(deps.db, branch.id, phone);
  deps.db
    .prepare("INSERT INTO inquiries (branch_id, name, phone, body, customer_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(branch.id, name, phone, body, customer?.id ?? null, deps.now().toISOString());
  deps.events.bump(branch.id);
  deps.push.notifyBranch(branch.id, { title: "새 문의", body: `${name} (${formatPhone(phone)}) · ${body.slice(0, 60)}`, url: "/app/", tag: "inquiry" });
}

export function setInquiryStatus(deps: Deps, branch: BranchRow, id: number, status: "open" | "done"): void {
  if (!deps.db.prepare("UPDATE inquiries SET status = ? WHERE id = ? AND branch_id = ?").run(status, id, branch.id).changes) {
    throw new AppError(404, "없는 문의예요.");
  }
  deps.events.bump(branch.id);
}
