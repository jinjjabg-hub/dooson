// 밖에서 부르는 주소.
// - /hooks/missed-call/:token  착신전환(가상번호) 서비스
// - /hooks/voice/:token        시리 단축어: 받아 적은 말을 보내면 예약을 넣고, 읽어 줄 말을 글로 돌려준다
// 서비스마다 보내는 모양이 달라서 JSON, 폼, 주소 뒤 값(?from=...) 모두 받고, 흔한 이름의 칸에서 번호를 찾는다.

import { Hono } from "hono";
import { getBranchByHookToken } from "../domain/branches.ts";
import { AppError, type Deps } from "../domain/deps.ts";
import { recordMissedCall } from "../domain/missedCalls.ts";
import { quickBook, voiceTokenUser } from "../domain/quickBook.ts";
import { RateLimiter } from "./http.ts";

const PHONE_KEYS = ["phone", "from", "caller", "callerNumber", "caller_number", "callerId", "caller_id", "cid", "ani", "number", "tel", "sender"];
const TIME_KEYS = ["calledAt", "called_at", "at", "time", "timestamp", "datetime", "date"];

function pick(data: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = data[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return null;
}

/** 초·밀리초 숫자 시각도 ISO로 바꾼다. */
function toIso(v: string | null): string | null {
  if (!v) return null;
  if (/^\d{10}$/.test(v)) return new Date(Number(v) * 1000).toISOString();
  if (/^\d{13}$/.test(v)) return new Date(Number(v)).toISOString();
  return v;
}

export function hookRoutes(deps: Deps, limiter: RateLimiter): Hono {
  const hooks = new Hono();

  hooks.on(["GET", "POST"], "/missed-call/:token", async (c) => {
    const branch = getBranchByHookToken(deps.db, c.req.param("token"));
    if (!branch) return c.json({ ok: false, error: "unknown hook" }, 404);
    if (!limiter.hit(`hook:${branch.id}`, 120, 60_000)) return c.json({ ok: false, error: "too many requests" }, 429);

    const data: Record<string, unknown> = { ...c.req.query() };
    if (c.req.method === "POST") {
      const ct = c.req.header("content-type") ?? "";
      if (ct.includes("application/json")) Object.assign(data, (await c.req.json().catch(() => ({}))) as object);
      else if (ct.includes("form")) Object.assign(data, await c.req.parseBody().catch(() => ({})));
      else {
        const text = (await c.req.text()).trim();
        if (/^[\d\s+()-]{8,20}$/.test(text)) data.phone = text;
      }
    }
    const phone = pick(data, PHONE_KEYS);
    if (!phone) return c.json({ ok: false, error: "phone missing" }, 400);
    try {
      const { call, duplicate } = await recordMissedCall(deps, branch, { phone, source: "forward", calledAt: toIso(pick(data, TIME_KEYS)) });
      return c.json({ ok: true, duplicate, smsResult: call.smsResult });
    } catch (err) {
      if (err instanceof AppError) return c.json({ ok: false, error: err.message }, err.status);
      throw err;
    }
  });

  hooks.on(["GET", "POST"], "/voice/:token", async (c) => {
    // 단축어의 '말하기'가 바로 읽도록 기본은 글로 답한다. ?format=json이면 JSON.
    const json = c.req.query("format") === "json";
    const reply = (speech: string, status: 200 | 400 | 404 | 429, extra: object = {}) =>
      json ? c.json({ speech, ...extra }, status) : c.text(speech, status);
    const who = voiceTokenUser(deps, c.req.param("token"));
    if (!who) return reply("두손 주소가 바뀌었어요. 앱의 설정에서 새 주소를 넣어 주세요.", 404);
    if (!limiter.hit(`voice:${who.user.id}`, 60, 60 * 60_000)) return reply("너무 많이 불렀어요. 잠시 뒤 다시 해 주세요.", 429);

    let text = c.req.query("text") ?? "";
    if (c.req.method === "POST") {
      const ct = c.req.header("content-type") ?? "";
      if (ct.includes("application/json")) {
        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
        if (typeof body.text === "string") text = body.text;
      } else if (ct.includes("form")) {
        const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
        if (typeof body.text === "string") text = body.text;
      } else {
        text = (await c.req.text()) || text;
      }
    }
    text = text.trim().slice(0, 1000);
    if (!text) return reply("예약 내용을 못 들었어요. 다시 말해 주세요.", 400);
    try {
      const res = await quickBook(deps, who.user, who.branch, text);
      return reply(res.speech, 200, { status: res.status, reservationId: res.reservation.id });
    } catch (err) {
      if (err instanceof AppError) return reply(err.message, 400);
      throw err;
    }
  });

  return hooks;
}
