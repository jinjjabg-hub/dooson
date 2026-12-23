// 웹 서버 조립: API(/api), 웹 예약 페이지(/b), 착신전환 웹훅(/hooks), 원장 앱(/app).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { serveStatic } from "@hono/node-server/serve-static";
import { AppError, type Deps } from "./domain/deps.ts";
import { apiRoutes } from "./routes/api.ts";
import { hookRoutes } from "./routes/hooks.ts";
import { RateLimiter } from "./routes/http.ts";
import { publicRoutes } from "./routes/public.ts";

export interface AppOptions {
  /** 빌드된 원장 앱 폴더. null이면 앱 화면을 내보내지 않는다(테스트·개발). */
  staticRoot?: string | null;
  limiter?: RateLimiter;
}

export function createApp(deps: Deps, opts: AppOptions = {}): Hono {
  const app = new Hono();
  const limiter = opts.limiter ?? new RateLimiter();

  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "blob:"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", "data:"],
        manifestSrc: ["'self'"],
        workerSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
      crossOriginEmbedderPolicy: false,
      permissionsPolicy: { microphone: ["self"], geolocation: [] },
      referrerPolicy: "same-origin",
    }),
  );

  const tooBigJson = { onError: (c: import("hono").Context) => c.json({ error: "보낸 내용이 너무 커요." }, 413) };
  app.use("/api/*", bodyLimit({ maxSize: 10 * 1024 * 1024, ...tooBigJson }));
  app.use("/hooks/*", bodyLimit({ maxSize: 16 * 1024, ...tooBigJson }));
  app.use("/b/*", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.text("보낸 내용이 너무 커요.", 413) }));

  app.onError((err, c) => {
    if (err instanceof AppError) return c.json({ error: err.message }, err.status);
    console.error("[서버] 오류", err);
    return c.json({ error: "서버에 문제가 생겼어요. 잠시 뒤 다시 해 주세요." }, 500);
  });

  app.get("/healthz", (c) => c.json({ ok: true }));
  app.route("/api", apiRoutes(deps, limiter));
  app.route("/hooks", hookRoutes(deps, limiter));
  app.route("/b", publicRoutes(deps, limiter));
  app.get("/", (c) => c.redirect("/app/"));
  app.get("/app", (c) => c.redirect("/app/"));

  const root = opts.staticRoot === undefined ? join(process.cwd(), "dist", "web") : opts.staticRoot;
  if (root && existsSync(join(root, "index.html"))) {
    app.use(
      "/app/*",
      serveStatic({
        root,
        rewriteRequestPath: (p) => p.replace(/^\/app/, ""),
        onFound: (path, c) => {
          // 이름에 해시가 붙은 파일은 오래 저장해도 되고, 나머지(index.html, sw.js 등)는 늘 새로 확인한다.
          c.header("Cache-Control", /[\\/]assets[\\/]/.test(path) ? "public, max-age=31536000, immutable" : "no-cache");
        },
      }),
    );
    // 앱 안의 주소(/app/customers/3 등)는 모두 index.html로
    const indexHtml = readFileSync(join(root, "index.html"), "utf8");
    app.get("/app/*", (c) => {
      c.header("Cache-Control", "no-cache");
      return c.html(indexHtml);
    });
  } else if (root !== null) {
    app.get("/app/*", (c) => c.text("앱 화면을 아직 만들지 않았어요. 'npm run build' 뒤에 다시 켜거나, 개발 중이면 'npm run dev'로 여세요.", 503));
  }

  app.notFound((c) => c.json({ error: "찾을 수 없어요." }, 404));
  return app;
}
