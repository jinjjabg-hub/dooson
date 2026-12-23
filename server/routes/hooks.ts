// 착신전환(가상번호) 서비스가 부르는 주소: /hooks/missed-call/:token
// 서비스마다 보내는 모양이 달라서 JSON, 폼, 주소 뒤 값(?from=...) 모두 받고, 흔한 이름의 칸에서 번호를 찾는다.

import { Hono } from "hono";
import { getBranchByHookToken } from "../domain/branches.ts";
import { AppError, type Deps } from "../domain/deps.ts";
import { recordMissedCall } from "../domain/missedCalls.ts";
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

  return hooks;
}
