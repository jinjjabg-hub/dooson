// 라우터가 같이 쓰는 도우미: 요청 검사, 로그인 확인, 요청 횟수 제한, 손님 IP.

import type { Context, MiddlewareHandler } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { z } from "zod";
import { getBranch, type BranchRow } from "../domain/branches.ts";
import { AppError, type Deps } from "../domain/deps.ts";
import { SESSION_DAYS, sessionUser, type UserRow } from "../domain/users.ts";

export type AppEnv = {
  Variables: {
    user: UserRow;
    branch: BranchRow;
    token: string;
  };
};

export const SESSION_COOKIE = "dooson_session";

export function setSessionCookie(c: Context, deps: Deps, token: string): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: deps.config.secureCookies,
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_DAYS * 86_400,
  });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

/** 로그인한 사용자와 그 지점을 꺼낸다. 모든 기록은 이 지점(branch)으로만 읽고 쓴다. */
export function requireAuth(deps: Deps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (!token) throw new AppError(401, "로그인이 필요해요.");
    const s = sessionUser(deps, token);
    if (!s) {
      clearSessionCookie(c);
      throw new AppError(401, "다시 로그인해 주세요.");
    }
    const branch = getBranch(deps.db, s.user.branch_id);
    if (!branch) throw new AppError(401, "다시 로그인해 주세요.");
    if (s.renewed) setSessionCookie(c, deps, token);
    c.set("user", s.user);
    c.set("branch", branch);
    c.set("token", token);
    await next();
  };
}

export const ownerOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get("user").role !== "owner") throw new AppError(403, "원장만 할 수 있어요.");
  await next();
};

/** 서비스 운영자(처음 만든 샵의 원장)만 */
export const operatorOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get("user").is_operator) throw new AppError(403, "운영자만 할 수 있어요.");
  await next();
};

/**
 * 다른 사이트가 몰래 요청을 보내지 못하게 한다(CSRF).
 * 바꾸는 요청은 JSON으로만 받고(다른 사이트의 폼은 JSON을 보낼 수 없다), Origin이 있으면 우리 주소여야 한다.
 */
export function sameOriginJson(deps: Deps): MiddlewareHandler<AppEnv> {
  const allowed = new URL(deps.config.publicUrl).origin;
  const devHost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
  const isDev = devHost.test(allowed);
  return async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      const ct = c.req.header("content-type") ?? "";
      if (!ct.startsWith("application/json")) throw new AppError(400, "JSON으로 보내 주세요.");
      const origin = c.req.header("origin");
      if (origin && origin !== allowed && origin !== new URL(c.req.url).origin && !(isDev && devHost.test(origin))) {
        throw new AppError(403, "다른 사이트에서 온 요청은 받지 않아요.");
      }
    }
    await next();
  };
}

/** JSON 본문을 읽고 스키마로 검사한다. */
export async function readJson<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new AppError(400, "요청 형식이 올바르지 않아요.");
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path?.length ? ` (${issue.path.join(".")})` : "";
    throw new AppError(400, `입력값을 확인해 주세요${where}.`);
  }
  return parsed.data;
}

export function intParam(c: Context, name: string): number {
  const v = Number(c.req.param(name));
  if (!Number.isInteger(v) || v <= 0) throw new AppError(404, "찾을 수 없어요.");
  return v;
}

export function clientIp(c: Context, deps: Deps): string {
  if (deps.config.trustProxy) {
    const fwd = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    if (fwd) return fwd;
  }
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
}

/** 메모리에 두는 간단한 요청 횟수 제한(한 대의 서버 기준). */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** 허용되면 true. */
  hit(key: string, limit: number, windowMs: number): boolean {
    const t = this.now();
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
    }
    const cur = this.hits.get(key);
    if (!cur || cur.resetAt <= t) {
      this.hits.set(key, { count: 1, resetAt: t + windowMs });
      return true;
    }
    cur.count++;
    return cur.count <= limit;
  }

  reset(key: string): void {
    this.hits.delete(key);
  }
}

export function limit(limiter: RateLimiter, key: string, max: number, windowMs: number, message = "요청이 너무 많아요. 잠시 뒤 다시 해 주세요."): void {
  if (!limiter.hit(key, max, windowMs)) throw new AppError(429, message);
}
