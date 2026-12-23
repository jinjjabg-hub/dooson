// 입력(말, 붙여넣기, 캡처) 하나를 예약 초안으로 만든다.
// 글은 규칙으로 먼저 읽고, 빠지거나 애매한 칸이 있을 때만 AI에 묻는다. 캡처는 AI만 읽을 수 있다.

import type { Channel, ParseField } from "../../shared/types.ts";
import { describeHours, isValidDate, isValidTime, WEEKDAYS_KO, weekdayOf } from "../../shared/time.ts";
import { normalizePhone } from "../../shared/phone.ts";
import { matchMenu, missingFields, parseBookingText, type ParseContext, type RuleParse } from "./korean.ts";
import type { AiExtraction, AiInput, AiShopContext, Extractor } from "./ai.ts";

export interface Draft {
  intent: "booking" | "memo";
  name: string | null;
  phone: string | null;
  phoneTail: string | null;
  date: string | null;
  time: string | null;
  menuItemId: number | null;
  serviceText: string | null;
  staffId: number | null;
  memo: string;
  channel: Channel | null;
  missing: ParseField[];
  unsure: ParseField[];
  engine: "rules" | "ai" | "rules+ai";
  note: string | null;
}

export interface ParseEnv extends ParseContext {
  shopName: string;
  nowTime: string;
  menuDetail: { id: number; name: string; aliases: string; durationMin: number }[];
  extractor: Extractor | null;
}

export type ParseOutcome = { ok: true; draft: Draft } | { ok: false; error: string };

function aiContext(env: ParseEnv): AiShopContext {
  return {
    today: env.today,
    weekdayKo: WEEKDAYS_KO[weekdayOf(env.today)],
    nowTime: env.nowTime,
    shopName: env.shopName,
    hoursText: describeHours(env.hours),
    menu: env.menuDetail.map(({ name, aliases, durationMin }) => ({ name, aliases, durationMin })),
    staff: env.staff.map((s) => `${s.name}(${s.role === "owner" ? "원장" : "직원"})`),
  };
}

function normalizeTime(t: string | null): string | null {
  if (!t) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(t.trim());
  if (!m) return null;
  const time = `${m[1].padStart(2, "0")}:${m[2]}`;
  return isValidTime(time) ? time : null;
}

function cleanName(name: string | null): string | null {
  if (!name) return null;
  const n = name.replace(/\s*(고객님|고객|회원님|님|씨)$/, "").trim();
  return n.length > 0 && n.length <= 30 ? n : null;
}

function fromRules(r: RuleParse): Draft {
  return {
    intent: r.intent,
    name: r.name,
    phone: r.phone,
    phoneTail: r.phoneTail,
    date: r.date,
    time: r.time,
    menuItemId: r.menuItemId,
    serviceText: r.serviceText,
    staffId: r.staffId,
    memo: r.memo,
    channel: r.channel,
    missing: missingFields(r),
    unsure: r.unsure,
    engine: "rules",
    note: r.note,
  };
}

export function fromAi(ai: AiExtraction, env: ParseEnv): Draft {
  const unsure = new Set<ParseField>(ai.uncertain);
  const menuHit = ai.service ? matchMenu(ai.service, env.menu) : null;
  if (ai.service && (!menuHit || menuHit.unsure)) unsure.add("service");
  const staffName = ai.staff?.replace(/\s*(원장님|원장|쌤|선생님|실장님|님)$/, "").trim();
  const staff = staffName
    ? env.staff.find((s) => s.name === staffName || (staffName.length >= 2 && s.name.endsWith(staffName)))
    : undefined;
  const draft: Draft = {
    intent: ai.intent === "memo" ? "memo" : "booking",
    name: cleanName(ai.customer_name),
    phone: normalizePhone(ai.customer_phone),
    phoneTail: null,
    date: ai.date && isValidDate(ai.date) ? ai.date : null,
    time: normalizeTime(ai.time),
    menuItemId: menuHit?.id ?? null,
    serviceText: menuHit ? null : (ai.service ?? null),
    staffId: staff?.id ?? null,
    memo: ai.memo?.trim() ?? "",
    channel: ai.channel,
    missing: [],
    unsure: [...unsure],
    engine: "ai",
    note: null,
  };
  draft.missing = missingFields(draft);
  return draft;
}

/** 규칙이 확실히 찾은 칸은 그대로 두고, 빠졌거나 애매한 칸만 AI 값으로 채운다. */
export function mergeDrafts(rules: Draft, ai: Draft): Draft {
  const rUnsure = new Set(rules.unsure);
  const aUnsure = new Set(ai.unsure);
  const unsure = new Set<ParseField>();
  function pick<T>(field: ParseField, r: T | null, a: T | null): T | null {
    if (r !== null && !rUnsure.has(field)) return r;
    if (a !== null) {
      if (aUnsure.has(field)) unsure.add(field);
      return a;
    }
    if (r !== null) unsure.add(field);
    return r;
  }
  const merged: Draft = {
    intent: rules.intent === "memo" || (ai.intent === "memo" && !rules.date && !rules.time) ? "memo" : "booking",
    name: pick("name", rules.name, ai.name),
    phone: rules.phone ?? ai.phone,
    phoneTail: rules.phoneTail,
    date: pick("date", rules.date, ai.date),
    time: pick("time", rules.time, ai.time),
    menuItemId: pick("service", rules.menuItemId, ai.menuItemId),
    serviceText: rules.serviceText ?? ai.serviceText,
    staffId: rules.staffId ?? ai.staffId,
    memo: rules.memo || ai.memo,
    channel: rules.channel ?? ai.channel,
    missing: [],
    unsure: [],
    engine: "rules+ai",
    note: rules.note ?? ai.note,
  };
  if (merged.menuItemId !== null) merged.serviceText = null;
  merged.unsure = [...unsure];
  merged.missing = missingFields(merged);
  return merged;
}

export async function parseInput(input: AiInput, env: ParseEnv): Promise<ParseOutcome> {
  if (input.source === "capture") {
    if (!input.image) return { ok: false, error: "사진이 없어요." };
    if (!env.extractor) {
      return { ok: false, error: "사진 인식은 AI 설정이 필요해요. 글자를 길게 눌러 복사한 뒤 붙여넣기로 넣어 주세요." };
    }
    const res = await env.extractor.extract(input, aiContext(env));
    if (!res.ok) return { ok: false, error: res.reason };
    const draft = fromAi(res.data, env);
    if (!draft.channel) draft.channel = "other";
    return { ok: true, draft };
  }

  const text = (input.text ?? "").trim();
  if (!text) return { ok: false, error: "내용이 비어 있어요." };
  const withChannel = (d: Draft): Draft => ({ ...d, channel: d.channel ?? (input.source === "voice" ? "phone" : "other") });
  const rules = fromRules(parseBookingText(text, env));

  const complete = rules.intent === "memo" ? !!rules.name || !!rules.phone : rules.missing.length === 0;
  if (!env.extractor || (complete && rules.unsure.length === 0)) return { ok: true, draft: withChannel(rules) };

  const res = await env.extractor.extract({ source: input.source, text }, aiContext(env));
  if (!res.ok) {
    return { ok: true, draft: withChannel({ ...rules, note: rules.note ?? `AI 확인은 건너뛰었어요: ${res.reason}` }) };
  }
  return { ok: true, draft: withChannel(mergeDrafts(rules, fromAi(res.data, env))) };
}
