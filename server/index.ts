// 서버 시작: npm start (빌드된 앱 포함) 또는 npm run dev (개발).

import { serve } from "@hono/node-server";
import { loadConfig } from "./config.ts";
import { openDb } from "./db/index.ts";
import { createApp } from "./app.ts";
import { Events } from "./domain/events.ts";
import { startScheduler } from "./domain/jobs.ts";
import { NoopPush, WebPushService, type PushService } from "./domain/push.ts";
import type { Deps } from "./domain/deps.ts";
import { ClaudeExtractor } from "./parse/ai.ts";
import { createSmsProvider } from "./sms/index.ts";

const config = loadConfig();
const db = openDb(config.dbPath);

let push: PushService;
try {
  push = new WebPushService(db, config.push);
} catch (err) {
  console.warn("[푸시] 알림을 켜지 못했어요:", err instanceof Error ? err.message : err);
  push = new NoopPush();
}

const deps: Deps = {
  db,
  config,
  sms: createSmsProvider(config.sms),
  extractor: config.ai.enabled ? new ClaudeExtractor(config.ai) : null,
  push,
  events: new Events(),
  now: () => new Date(),
};

const app = createApp(deps, process.env.SERVE_APP === "0" ? { staticRoot: null } : {});
const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`두손 서버: http://localhost:${info.port} (공개 주소 ${config.publicUrl})`);
  console.log(`  문자: ${deps.sms.name === "console" ? "개발용(실제로 보내지 않음)" : deps.sms.name} · AI: ${deps.extractor ? config.ai.model : "꺼짐(규칙만)"} · 알림: ${push.enabled ? "켜짐" : "꺼짐"}`);
});

const stopJobs = config.jobsEnabled ? startScheduler(deps) : () => {};

function shutdown(): void {
  stopJobs();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
