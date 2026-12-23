// 웹 푸시 알림. 직원이 예약을 넣거나 웹 예약 신청·부재중 전화가 오면 원장 폰에 바로 뜬다.
// VAPID 키가 환경 변수에 없으면 처음 켤 때 만들어 DB(app_kv)에 둔다.

import * as webpush from "web-push";
import type { DB } from "../db/index.ts";
import type { Config } from "../config.ts";

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export interface PushService {
  readonly enabled: boolean;
  publicKey(): string | null;
  notifyBranch(branchId: number, payload: PushPayload, exceptUserId?: number | null): void;
}

export class NoopPush implements PushService {
  readonly enabled = false;
  readonly sent: { branchId: number; payload: PushPayload; exceptUserId: number | null }[] = [];
  publicKey(): string | null {
    return null;
  }
  notifyBranch(branchId: number, payload: PushPayload, exceptUserId: number | null = null): void {
    this.sent.push({ branchId, payload, exceptUserId });
  }
}

interface SubscriptionRow {
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export class WebPushService implements PushService {
  readonly enabled = true;
  private db: DB;
  private key: string;

  constructor(db: DB, cfg: Config["push"]) {
    this.db = db;
    let publicKey = cfg.publicKey;
    let privateKey = cfg.privateKey;
    if (!publicKey || !privateKey) {
      const stored = db.prepare("SELECT value FROM app_kv WHERE key = 'vapid'").get() as { value: string } | undefined;
      if (stored) {
        ({ publicKey, privateKey } = JSON.parse(stored.value) as { publicKey: string; privateKey: string });
      } else {
        ({ publicKey, privateKey } = webpush.generateVAPIDKeys());
        db.prepare("INSERT INTO app_kv (key, value) VALUES ('vapid', ?)").run(JSON.stringify({ publicKey, privateKey }));
      }
    }
    webpush.setVapidDetails(cfg.subject, publicKey, privateKey);
    this.key = publicKey;
  }

  publicKey(): string {
    return this.key;
  }

  notifyBranch(branchId: number, payload: PushPayload, exceptUserId: number | null = null): void {
    const subs = this.db
      .prepare(
        `SELECT s.id, s.endpoint, s.p256dh, s.auth FROM push_subscriptions s
         JOIN users u ON u.id = s.user_id
         WHERE s.branch_id = ? AND u.active = 1 AND s.user_id IS NOT ?`,
      )
      .all(branchId, exceptUserId) as SubscriptionRow[];
    const body = JSON.stringify(payload);
    for (const s of subs) {
      webpush
        .sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, { TTL: 3600 })
        .catch((err: unknown) => {
          const status = (err as { statusCode?: number }).statusCode;
          // 구독이 끝난 기기(앱 삭제, 알림 끔)는 지운다.
          if (status === 404 || status === 410) this.db.prepare("DELETE FROM push_subscriptions WHERE id = ?").run(s.id);
          else console.warn("[푸시] 보내지 못함:", status ?? err);
        });
    }
  }
}
