// API 테스트용 서버: 메모리 DB, 가짜 문자·알림, 원하는 대로 바꿀 수 있는 시계.

import type { Hono } from "hono";
import { createApp } from "../server/app.ts";
import { loadConfig } from "../server/config.ts";
import { openDb } from "../server/db/index.ts";
import type { Deps } from "../server/domain/deps.ts";
import { Events } from "../server/domain/events.ts";
import { NoopPush } from "../server/domain/push.ts";
import type { Extractor } from "../server/parse/ai.ts";
import { RateLimiter } from "../server/routes/http.ts";
import { ConsoleSms } from "../server/sms/index.ts";

export const ORIGIN = "https://dooson.test";

export class Client {
  cookie = "";
  private app: Hono;
  constructor(app: Hono) {
    this.app = app;
  }
  async raw(method: string, path: string, init: { body?: string; headers?: Record<string, string> } = {}): Promise<Response> {
    const res = await this.app.request(path, {
      method,
      headers: { origin: ORIGIN, ...(this.cookie ? { cookie: this.cookie } : {}), ...init.headers },
      body: init.body,
    });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = /Max-Age=0/i.test(set) ? "" : set.split(";")[0];
    return res;
  }
  async call<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await this.raw(method, path, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
    const text = await res.text();
    return { status: res.status, body: (text && res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text) as T };
  }
  get<T = any>(path: string) {
    return this.call<T>("GET", path);
  }
  post<T = any>(path: string, body: unknown = {}) {
    return this.call<T>("POST", path, body);
  }
  patch<T = any>(path: string, body: unknown) {
    return this.call<T>("PATCH", path, body);
  }
  del<T = any>(path: string) {
    return this.call<T>("DELETE", path, {});
  }
  /** 웹 예약 폼처럼 보낸다. */
  async form(path: string, fields: Record<string, string>): Promise<Response> {
    return this.raw("POST", path, { body: new URLSearchParams(fields).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } });
  }
}

export interface TestServer {
  deps: Deps;
  app: Hono;
  sms: ConsoleSms;
  push: NoopPush;
  setNow: (iso: string) => void;
  client: () => Client;
}

/** 기본 시각: 2026-12-23(수) 14:00 한국 시간 */
export function testServer(opts: { extractor?: Extractor | null; smsTestMode?: boolean; env?: Record<string, string> } = {}): TestServer {
  let now = new Date("2026-12-23T05:00:00Z");
  const sms = new ConsoleSms({ quiet: true, testMode: opts.smsTestMode ?? false });
  const push = new NoopPush();
  const deps: Deps = {
    db: openDb(":memory:"),
    config: loadConfig({ PUBLIC_URL: ORIGIN, SMS_DEFAULT_SENDER: "0212345678", ...opts.env }),
    sms,
    extractor: opts.extractor ?? null,
    push,
    events: new Events(),
    now: () => now,
  };
  const app = createApp(deps, { staticRoot: null, limiter: new RateLimiter(() => now.getTime()) });
  return {
    deps,
    app,
    sms,
    push,
    setNow: (iso) => {
      now = new Date(iso);
    },
    client: () => new Client(app),
  };
}

export const OWNER = { shopName: "두손뷰티", shopTypes: ["lash", "brow"], ownerName: "이지은", login: "owner1", password: "password123", phone: "02-123-4567" };

/** 샵을 만들고 원장으로 로그인한 클라이언트 */
export async function withShop(t: TestServer): Promise<{ owner: Client; boot: any }> {
  const owner = t.client();
  const res = await owner.post("/api/auth/signup", OWNER);
  if (res.status !== 200) throw new Error(`가입 실패: ${JSON.stringify(res.body)}`);
  const boot = (await owner.get("/api/bootstrap")).body;
  return { owner, boot };
}

export function menuId(boot: any, name: string): number {
  const m = boot.menu.find((x: any) => x.name === name);
  if (!m) throw new Error(`메뉴 없음: ${name}`);
  return m.id;
}
