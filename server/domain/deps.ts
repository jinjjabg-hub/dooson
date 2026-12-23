import type { DB } from "../db/index.ts";
import type { Config } from "../config.ts";
import type { SmsProvider } from "../sms/index.ts";
import type { Extractor } from "../parse/ai.ts";
import type { PushService } from "./push.ts";
import type { Events } from "./events.ts";

/** 서버 기능이 함께 쓰는 것들. 테스트에서는 가짜 문자·AI·시계를 넣는다. */
export interface Deps {
  db: DB;
  config: Config;
  sms: SmsProvider;
  extractor: Extractor | null;
  push: PushService;
  events: Events;
  now: () => Date;
}

/** 사용자에게 보여 줄 오류. 라우터가 HTTP 상태와 함께 그대로 돌려준다. */
export class AppError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429;
  constructor(status: 400 | 401 | 403 | 404 | 409 | 413 | 429, message: string) {
    super(message);
    this.status = status;
  }
}
