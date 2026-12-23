// 고객 명단 가져오기: 엑셀(.xlsx), CSV(UTF-8 또는 한글 엑셀의 EUC-KR), 붙여 넣은 표.
// 미리보기에서 새 고객·이미 있는 고객·파일 안 중복·잘못된 줄을 보여 주고, 원장이 확인하면 새 고객만 넣는다.
// 같은 파일을 두 번 가져와도 중복이 생기지 않는다.

import { readSheet } from "read-excel-file/node";
import type { ImportRow } from "../../shared/types.ts";
import { normalizePhone } from "../../shared/phone.ts";
import type { BranchRow } from "./branches.ts";
import { AppError, type Deps } from "./deps.ts";

const NAME_KEYS = ["이름", "성명", "고객명", "고객이름", "회원명", "회원이름", "예약자", "name"];
const PHONE_KEYS = ["휴대폰", "핸드폰", "전화", "연락처", "번호", "phone", "mobile", "tel"];
const MEMO_KEYS = ["메모", "비고", "특이", "참고", "기록", "memo", "note"];

export interface ImportSource {
  filename?: string;
  base64?: string;
  text?: string;
}

/** 파일이나 글을 줄과 칸으로 나눈다. */
export async function readTable(src: ImportSource): Promise<string[][]> {
  if (src.base64) {
    const buf = Buffer.from(src.base64, "base64");
    if (buf.length > 5 * 1024 * 1024) throw new AppError(413, "파일이 너무 커요. 5MB 안으로 올려 주세요.");
    const name = (src.filename ?? "").toLowerCase();
    if (name.endsWith(".xlsx") || buf.subarray(0, 2).toString("latin1") === "PK") {
      try {
        const rows = (await readSheet(buf)) as unknown[][];
        return rows.map((r) => r.map(cellText));
      } catch {
        throw new AppError(400, "엑셀 파일을 읽지 못했어요. 첫 번째 시트에 명단이 있는지 확인해 주세요.");
      }
    }
    if (name.endsWith(".xls")) {
      throw new AppError(400, "예전 엑셀 파일(.xls)은 읽지 못해요. 엑셀에서 '다른 이름으로 저장'으로 .xlsx나 CSV로 저장해 주세요.");
    }
    return splitDelimited(decodeText(buf));
  }
  return splitDelimited(src.text ?? "");
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(v);
  return String(v).trim();
}

/** UTF-8로 읽어 보고 깨지면 한글 윈도우 인코딩(EUC-KR/CP949)으로 읽는다. */
export function decodeText(buf: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^\uFEFF/, "");
  } catch {
    return new TextDecoder("euc-kr").decode(buf);
  }
}

/** CSV(따옴표 포함), 탭, 또는 공백으로 나뉜 글. */
export function splitDelimited(text: string): string[][] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const sample = lines.slice(0, 20).join("\n");
  const delim = sample.includes("\t") ? "\t" : sample.includes(",") ? "," : null;
  if (!delim) {
    // '김민지 010-1234-5678 메모' 처럼 공백으로 나뉜 줄
    return lines
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const m = /^(.*?)\s*((?:\+82[\s-]?|0)1[016789][\s-]?\d{3,4}[\s-]?\d{4})\s*(.*)$/.exec(l);
        return m ? [m[1].trim(), m[2], m[3].trim()] : [l];
      });
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
      continue;
    }
    if (ch === '"' && cell === "") quoted = true;
    else if (ch === delim) {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell.trim());
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c !== ""));
}

/** 엑셀이 앞자리 0을 지운 번호(1012345678)도 되살린다. */
function phoneOf(s: string): string | null {
  const digits = s.replace(/\D/g, "");
  if (/^1[016789]\d{7,8}$/.test(digits)) return "0" + digits;
  return normalizePhone(s);
}

function looksLikePhone(s: string): boolean {
  return !!s && /^[\d\s\-+()]+$/.test(s) && !!phoneOf(s);
}

interface Columns {
  name: number;
  phone: number;
  memo: number[];
  headerRow: boolean;
}

function findColumns(rows: string[][]): Columns {
  const first = rows[0] ?? [];
  const match = (cell: string, keys: string[]) => keys.some((k) => cell.replace(/\s/g, "").toLowerCase().includes(k));
  const nameIdx = first.findIndex((c) => match(c, NAME_KEYS));
  const phoneIdx = first.findIndex((c) => match(c, PHONE_KEYS));
  if (nameIdx !== -1 || phoneIdx !== -1) {
    const memo = first.map((c, i) => (match(c, MEMO_KEYS) && i !== nameIdx && i !== phoneIdx ? i : -1)).filter((i) => i !== -1);
    return { name: nameIdx, phone: phoneIdx, memo, headerRow: true };
  }
  // 머리글이 없으면 내용으로 짐작한다.
  const width = Math.max(...rows.slice(0, 50).map((r) => r.length));
  const sample = rows.slice(0, 50);
  let phone = -1;
  let name = -1;
  for (let i = 0; i < width; i++) {
    const cells = sample.map((r) => r[i] ?? "").filter(Boolean);
    if (!cells.length) continue;
    const phoneRatio = cells.filter(looksLikePhone).length / cells.length;
    if (phone === -1 && phoneRatio > 0.6) phone = i;
    else if (name === -1 && cells.filter((c) => /[가-힣a-zA-Z]/.test(c) && c.length <= 20).length / cells.length > 0.6) name = i;
  }
  const memo = phone !== -1 && name !== -1 ? [...Array(width).keys()].filter((i) => i !== name && i !== phone) : [];
  return { name, phone, memo, headerRow: false };
}

export function analyzeRows(deps: Deps, branch: BranchRow, table: string[][]): ImportRow[] {
  if (!table.length) throw new AppError(400, "명단이 비어 있어요.");
  if (table.length > 20_001) throw new AppError(413, "한 번에 2만 명까지 가져올 수 있어요.");
  const cols = findColumns(table);
  if (cols.name === -1) throw new AppError(400, "이름 칸을 찾지 못했어요. 첫 줄에 '이름', '전화번호' 머리글을 넣어 주세요.");
  const body = cols.headerRow ? table.slice(1) : table;

  const byPhone = deps.db.prepare("SELECT 1 FROM customers WHERE branch_id = ? AND phone = ?");
  const byNameNoPhone = deps.db.prepare("SELECT 1 FROM customers WHERE branch_id = ? AND name = ? AND phone IS NULL");
  const seenPhones = new Set<string>();
  const seenNames = new Set<string>();
  return body.map((r): ImportRow => {
    const name = (r[cols.name] ?? "").trim().replace(/\s*(고객님|님)$/, "");
    const rawPhone = cols.phone === -1 ? "" : (r[cols.phone] ?? "").trim();
    const phone = rawPhone ? phoneOf(rawPhone) : null;
    const memo = cols.memo
      .map((i) => (r[i] ?? "").trim())
      .filter(Boolean)
      .join(" / ")
      .slice(0, 500);
    if (!name) return { name, phone, memo, status: "invalid", reason: "이름 없음" };
    if (name.length > 30) return { name: name.slice(0, 30), phone, memo, status: "invalid", reason: "이름이 너무 김" };
    if (rawPhone && !phone) return { name, phone: null, memo, status: "invalid", reason: `번호를 읽지 못함 (${rawPhone})` };
    if (phone) {
      if (seenPhones.has(phone)) return { name, phone, memo, status: "duplicate_in_file" };
      seenPhones.add(phone);
      if (byPhone.get(branch.id, phone)) return { name, phone, memo, status: "duplicate_existing" };
    } else {
      if (seenNames.has(name)) return { name, phone, memo, status: "duplicate_in_file" };
      seenNames.add(name);
      if (byNameNoPhone.get(branch.id, name)) return { name, phone, memo, status: "duplicate_existing" };
    }
    return { name, phone, memo, status: "new" };
  });
}

/** 미리보기에서 'new'였던 줄만 넣는다. 그사이 생긴 중복은 건너뛴다. */
export function commitImport(deps: Deps, branch: BranchRow, rows: ImportRow[], userId: number): { added: number; skipped: number } {
  const now = deps.now().toISOString();
  const insert = deps.db.prepare("INSERT INTO customers (branch_id, name, phone, source, created_at, updated_at) VALUES (?, ?, ?, 'import', ?, ?)");
  const note = deps.db.prepare("INSERT INTO customer_notes (branch_id, customer_id, body, input, created_by, created_at) VALUES (?, ?, ?, 'text', ?, ?)");
  const byPhone = deps.db.prepare("SELECT 1 FROM customers WHERE branch_id = ? AND phone = ?");
  let added = 0;
  let skipped = 0;
  deps.db.transaction(() => {
    for (const r of rows) {
      if (r.status !== "new") continue;
      const name = r.name.trim();
      const phone = r.phone ? normalizePhone(r.phone) : null;
      if (!name || name.length > 30 || (phone && byPhone.get(branch.id, phone))) {
        skipped++;
        continue;
      }
      const id = Number(insert.run(branch.id, name, phone, now, now).lastInsertRowid);
      if (r.memo) note.run(branch.id, id, r.memo.slice(0, 2000), userId, now);
      added++;
    }
  })();
  deps.events.bump(branch.id);
  return { added, skipped };
}
