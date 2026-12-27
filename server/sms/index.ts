// 문자 발송. 개발 중에는 콘솔에 찍기만 하고, 운영에서는 솔라피(SOLAPI)로 보낸다.
// 솔라피 인증: HMAC-SHA256(apiSecret, date + salt). 공식 SDK(solapi)와 같은 방식이다.

import { createHmac, randomBytes } from "node:crypto";
import type { Config } from "../config.ts";

export interface SmsMessage {
  to: string;
  from: string;
  text: string;
}

export type SmsSendResult = { ok: true; providerId: string | null } | { ok: false; error: string };

export interface SmsProvider {
  readonly name: string;
  /** 실제로는 보내지 않는 시험 상태인지. 이때는 화면 어디에서도 보냈다고 말하지 않는다. */
  readonly testMode: boolean;
  send(msg: SmsMessage): Promise<SmsSendResult>;
}

/** 실제로 보내지 않고 기록만 한다. 개발과 테스트용. testMode: false는 자동 테스트에서 진짜로 보낸 것처럼 굴 때만 쓴다. */
export class ConsoleSms implements SmsProvider {
  readonly name: string;
  readonly outbox: SmsMessage[] = [];
  readonly testMode: boolean;
  private quiet: boolean;
  /** 다음 발송을 실패로 만들고 싶을 때(테스트) 오류 문구를 넣는다. */
  failNext: string | null = null;

  constructor(opts: { quiet?: boolean; testMode?: boolean } = {}) {
    this.quiet = !!opts.quiet;
    this.testMode = opts.testMode ?? true;
    this.name = this.testMode ? "console" : "fake";
  }

  async send(msg: SmsMessage): Promise<SmsSendResult> {
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      return { ok: false, error };
    }
    this.outbox.push(msg);
    if (!this.quiet) console.log(`[문자 미발송·개발용] ${msg.from} → ${msg.to}: ${msg.text}`);
    return { ok: true, providerId: null };
  }
}

const SOLAPI_SEND_URL = "https://api.solapi.com/messages/v4/send-many/fast";

export class SolapiSms implements SmsProvider {
  readonly name = "solapi";
  readonly testMode = false;
  private apiKey: string;
  private apiSecret: string;
  private fetchImpl: typeof fetch;

  constructor(apiKey: string, apiSecret: string, fetchImpl: typeof fetch = fetch) {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.fetchImpl = fetchImpl;
  }

  authHeader(date: string = new Date().toISOString(), salt: string = randomBytes(16).toString("hex")): string {
    const signature = createHmac("sha256", this.apiSecret).update(date + salt).digest("hex");
    return `HMAC-SHA256 apiKey=${this.apiKey}, date=${date}, salt=${salt}, signature=${signature}`;
  }

  async send(msg: SmsMessage): Promise<SmsSendResult> {
    let res: Response;
    try {
      // 문자 종류(단문/장문)는 솔라피가 길이를 보고 정한다.
      res = await this.fetchImpl(SOLAPI_SEND_URL, {
        method: "POST",
        headers: { Authorization: this.authHeader(), "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ to: msg.to, from: msg.from, text: msg.text }] }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return { ok: false, error: "문자 서버에 연결하지 못했어요." };
    }
    const body = (await res.json().catch(() => null)) as SolapiResponse | null;
    if (!res.ok) {
      return { ok: false, error: body?.errorMessage ? `문자 발송 실패: ${body.errorMessage}` : `문자 발송 실패 (${res.status})` };
    }
    const failed = body?.failedMessageList?.[0];
    if (failed) {
      return { ok: false, error: `문자 발송 실패: ${failed.statusMessage ?? "알 수 없는 오류"} (${failed.statusCode ?? "?"})` };
    }
    return { ok: true, providerId: body?.groupInfo?.groupId ?? null };
  }
}

interface SolapiResponse {
  errorCode?: string;
  errorMessage?: string;
  groupInfo?: { groupId?: string };
  failedMessageList?: { to?: string; statusCode?: string; statusMessage?: string }[];
}

export function createSmsProvider(cfg: Config["sms"]): SmsProvider {
  if (cfg.provider === "solapi") {
    if (!cfg.solapiApiKey || !cfg.solapiApiSecret) {
      throw new Error("SMS_PROVIDER=solapi 에는 SOLAPI_API_KEY와 SOLAPI_API_SECRET이 필요해요.");
    }
    return new SolapiSms(cfg.solapiApiKey, cfg.solapiApiSecret);
  }
  // 운영 서버 기록에는 손님 번호와 문자 내용을 남기지 않는다.
  return new ConsoleSms({ quiet: process.env.NODE_ENV === "production" });
}
