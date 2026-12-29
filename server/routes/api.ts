// 원장·직원 앱이 쓰는 API. 모든 기록은 로그인한 사람의 지점(branch)으로만 읽고 쓴다.

import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import type { Bootstrap } from "../../shared/types.ts";
import { addMinutes, formatShortDateKo, isValidDate, isValidTime } from "../../shared/time.ts";
import { normalizePhone } from "../../shared/phone.ts";
import { renderTemplate } from "../../shared/sms.ts";
import {
  bookingUrl,
  branchCount,
  branchInfo,
  branchNow,
  branchSettings,
  createShop,
  getBranch,
  rotateHookToken,
  SHOP_TYPES,
  shopPhoneText,
  updateSettings,
} from "../domain/branches.ts";
import {
  addNote,
  createCustomer,
  customerCard,
  deleteCustomer,
  deleteNote,
  exportCustomersCsv,
  findCandidates,
  searchCustomers,
  updateCustomer,
} from "../domain/customers.ts";
import { AppError, type Deps } from "../domain/deps.ts";
import { analyzeRows, commitImport, readTable } from "../domain/importer.ts";
import { createFollowup, deleteFollowup, followupOverview, previewFollowup, updateFollowup } from "../domain/followups.ts";
import { listInquiries, setInquiryStatus } from "../domain/inquiries.ts";
import { clearVoiceToken, quickBook, revertQuickBook, rotateVoiceToken, voiceUrl } from "../domain/quickBook.ts";
import { createMenuItem, menuRows, reorderMenu, toMenuItem, updateMenuItem } from "../domain/menu.ts";
import { monthlyMessages, sendSms } from "../domain/messaging.ts";
import { addExcluded, listExcluded, listMissedCalls, recordMissedCall, removeExcluded, setMissedCallStatus } from "../domain/missedCalls.ts";
import {
  confirmReservation,
  createBlock,
  createDraft,
  createManualReservation,
  deleteBlock,
  deleteDraft,
  getReservation,
  saveDraftAsNote,
  scheduleData,
  setStatus,
  todayData,
  updateReservation,
} from "../domain/reservations.ts";
import { overlapsFor } from "../domain/reservationView.ts";
import { changePassword, createStaff, listUsers, login, logout, toMe, toStaff, updateStaff } from "../domain/users.ts";
import { anyUsableCode, codeOverview, createCode, headShop, stopCode, usableCode } from "../domain/signupCodes.ts";
import {
  clearSessionCookie,
  clientIp,
  intParam,
  limit,
  operatorOnly,
  ownerOnly,
  RateLimiter,
  readJson,
  requireAuth,
  sameOriginJson,
  SESSION_COOKIE,
  setSessionCookie,
  type AppEnv,
} from "./http.ts";

const channel = z.enum(["phone", "naver", "kakao", "web", "visit", "other"]);

const BookingSchema = z.object({
  customerId: z.union([z.number().int().positive(), z.literal("new"), z.null()]),
  name: z.string().max(100),
  phone: z.string().max(40).nullable(),
  date: z.string(),
  time: z.string(),
  durationMin: z.number().int().nullable(),
  menuItemId: z.number().int().positive().nullable(),
  serviceName: z.string().max(100).nullable(),
  staffId: z.number().int().positive().nullable(),
  memo: z.string().max(1000).default(""),
  channel: channel.nullable().optional(),
  sendSms: z.boolean().default(false),
});

const hoursSchema = z.array(z.union([z.null(), z.tuple([z.string(), z.string()])])).length(7);

export function apiRoutes(deps: Deps, limiter: RateLimiter): Hono<AppEnv> {
  const api = new Hono<AppEnv>();
  api.use("*", sameOriginJson(deps));

  // ------------------------------------------------------------ 로그인 전

  api.get("/auth/state", (c) =>
    c.json({
      setupNeeded: branchCount(deps.db) === 0,
      signupOpen: branchCount(deps.db) === 0 || !!deps.config.signupCode || anyUsableCode(deps),
      shopTypes: Object.entries(SHOP_TYPES).map(([id, t]) => ({ id, label: t.label })),
    }),
  );

  api.post("/auth/signup", async (c) => {
    // 가맹점 교육처럼 한 와이파이에서 여러 샵이 같이 가입할 수 있다.
    limit(limiter, `signup:${clientIp(c, deps)}`, 20, 60 * 60_000);
    const body = await readJson(
      c,
      z.object({
        shopName: z.string().max(100),
        shopTypes: z.array(z.string()).max(10),
        ownerName: z.string().max(100),
        login: z.string().max(100),
        password: z.string().max(200),
        phone: z.string().max(40).nullable().optional(),
        code: z.string().max(200).optional(),
      }),
    );
    const firstRun = branchCount(deps.db) === 0;
    const sharedCode = !!deps.config.signupCode && body.code === deps.config.signupCode;
    if (!firstRun && !sharedCode && !usableCode(deps, body.code ?? "")) {
      throw new AppError(403, "가입 코드가 맞지 않거나 기한이 지났어요. 코드를 준 분께 확인해 주세요.");
    }
    const { userId } = await createShop(deps, { ...body, code: firstRun || sharedCode ? undefined : body.code });
    const result = await login(deps, body.login, body.password);
    if (!result || result.user.id !== userId) throw new Error("가입 직후 로그인 실패");
    setSessionCookie(c, deps, result.token);
    return c.json({ ok: true });
  });

  /** 가입 화면에서 코드를 넣으면 어느 브랜드의 가맹점인지 미리 보여 준다. */
  api.post("/auth/signup-code", async (c) => {
    limit(limiter, `signup-code:${clientIp(c, deps)}`, 60, 60 * 60_000);
    const body = await readJson(c, z.object({ code: z.string().max(200) }));
    const code = usableCode(deps, body.code);
    if (!code && (!deps.config.signupCode || body.code !== deps.config.signupCode)) {
      throw new AppError(404, "가입 코드가 맞지 않거나 기한이 지났어요. 코드를 준 분께 확인해 주세요.");
    }
    return c.json({ brandName: code?.brand_id ? (headShop(deps.db, code.brand_id)?.name ?? null) : null });
  });

  api.post("/auth/login", async (c) => {
    const body = await readJson(c, z.object({ login: z.string().max(100), password: z.string().max(200) }));
    const ipKey = `login-ip:${clientIp(c, deps)}`;
    const idKey = `login-id:${body.login.trim().toLowerCase()}`;
    limit(limiter, ipKey, 20, 10 * 60_000, "로그인 시도가 너무 많아요. 10분 뒤 다시 해 주세요.");
    limit(limiter, idKey, 8, 10 * 60_000, "로그인 시도가 너무 많아요. 10분 뒤 다시 해 주세요.");
    const result = await login(deps, body.login, body.password);
    if (!result) throw new AppError(401, "아이디 또는 비밀번호가 맞지 않아요.");
    limiter.reset(idKey);
    setSessionCookie(c, deps, result.token);
    return c.json({ ok: true });
  });

  api.post("/auth/logout", async (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) logout(deps, token);
    clearSessionCookie(c);
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------ 로그인 후

  api.use("*", requireAuth(deps));

  api.get("/bootstrap", (c) => {
    const user = c.get("user");
    const branch = c.get("branch");
    const owner = user.role === "owner";
    const data: Bootstrap = {
      me: toMe(user),
      branch: branchInfo(deps.config, branch),
      settings: owner ? branchSettings(deps.config, branch) : null,
      menu: menuRows(deps.db, branch.id, false).map(toMenuItem),
      staff: listUsers(deps.db, branch.id).map((u) => toStaff(u, owner)),
      today: branchNow(deps, branch).date,
      version: deps.events.version(branch.id),
      features: { ai: !!deps.extractor, push: deps.push.enabled, smsProvider: deps.sms.name },
    };
    return c.json(data);
  });

  api.get("/sync", (c) => c.json({ version: deps.events.version(c.get("branch").id), today: branchNow(deps, c.get("branch")).date }));

  // ------------------------------------------------------------ 가입 코드(운영자)

  api.get("/signup-codes", operatorOnly, (c) => c.json(codeOverview(deps)));

  api.post("/signup-codes", operatorOnly, async (c) => {
    const body = await readJson(c, z.object({ brandId: z.number().int().positive().nullable(), label: z.string().max(200), maxUses: z.number().int() }));
    createCode(deps, c.get("user").id, body);
    return c.json(codeOverview(deps));
  });

  api.post("/signup-codes/:id/stop", operatorOnly, (c) => {
    stopCode(deps, intParam(c, "id"));
    return c.json(codeOverview(deps));
  });

  api.post("/me/password", async (c) => {
    const body = await readJson(c, z.object({ current: z.string().max(200), next: z.string().max(200), pushEndpoint: z.string().max(1000).optional() }));
    await changePassword(deps, c.get("user"), body.current, body.next, { sessionToken: getCookie(c, SESSION_COOKIE), pushEndpoint: body.pushEndpoint });
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------ 빠른 입력 → 초안

  api.post("/parse", async (c) => {
    const branch = c.get("branch");
    const body = await readJson(
      c,
      z.object({
        source: z.enum(["voice", "paste", "capture"]),
        text: z.string().max(8000).optional(),
        image: z
          .object({ mediaType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]), base64: z.string().max(7_000_000) })
          .optional(),
      }),
    );
    limit(limiter, `parse:${branch.id}`, 300, 60 * 60_000, "한 시간에 입력할 수 있는 횟수를 넘었어요. 잠시 뒤 다시 해 주세요.");
    return c.json(await createDraft(deps, c.get("user"), branch, body));
  });

  /** 손 안 대고 넣기: 확실하면 바로 확정, 애매하면 초안 */
  api.post("/quick-book", async (c) => {
    const branch = c.get("branch");
    const body = await readJson(c, z.object({ text: z.string().max(1000) }));
    limit(limiter, `parse:${branch.id}`, 300, 60 * 60_000, "한 시간에 입력할 수 있는 횟수를 넘었어요. 잠시 뒤 다시 해 주세요.");
    return c.json(await quickBook(deps, c.get("user"), branch, body.text));
  });

  /** 바로 넣은 예약을 초안으로 되돌린다(고치기) */
  api.post("/quick-book/:id/revert", (c) => {
    const branch = c.get("branch");
    revertQuickBook(deps, c.get("user"), branch, intParam(c, "id"));
    return c.json(getReservation(deps, branch, intParam(c, "id")));
  });

  /** 시리 단축어가 부를 내 주소 */
  api.get("/me/voice", (c) => c.json({ url: voiceUrl(deps, c.get("user")) }));
  api.post("/me/voice", (c) => c.json({ url: rotateVoiceToken(deps, c.get("user")) }));
  api.delete("/me/voice", (c) => {
    clearVoiceToken(deps, c.get("user"));
    return c.json({ url: null });
  });

  // ------------------------------------------------------------ 오늘·예약표·예약

  api.get("/today", (c) => c.json(todayData(deps, c.get("branch"))));

  api.get("/schedule", (c) => {
    const from = c.req.query("from") ?? "";
    const to = c.req.query("to") ?? from;
    return c.json(scheduleData(deps, c.get("branch"), from, to));
  });

  /** 확인 카드에서 날짜·시간·담당을 바꿀 때 겹침을 미리 본다. */
  api.get("/overlaps", (c) => {
    const date = c.req.query("date") ?? "";
    const time = c.req.query("time") ?? "";
    const duration = Number(c.req.query("durationMin") ?? 60);
    if (!isValidDate(date) || !isValidTime(time) || !Number.isInteger(duration) || duration < 5 || duration > 720) {
      throw new AppError(400, "날짜와 시간을 확인해 주세요.");
    }
    const staffId = Number(c.req.query("staffId")) || null;
    const excludeId = Number(c.req.query("excludeId")) || null;
    const startAt = `${date}T${time}`;
    return c.json(overlapsFor(deps.db, c.get("branch").id, { excludeId, staffId, startAt, endAt: addMinutes(startAt, duration) }));
  });

  api.get("/reservations/:id", (c) => c.json(getReservation(deps, c.get("branch"), intParam(c, "id"))));

  api.post("/reservations", async (c) => {
    const body = await readJson(c, BookingSchema);
    return c.json(await createManualReservation(deps, c.get("user"), c.get("branch"), body));
  });

  api.patch("/reservations/:id", async (c) => {
    const body = await readJson(
      c,
      z.object({
        date: z.string().optional(),
        time: z.string().optional(),
        durationMin: z.number().int().optional(),
        menuItemId: z.number().int().positive().nullable().optional(),
        serviceName: z.string().max(100).nullable().optional(),
        staffId: z.number().int().positive().nullable().optional(),
        memo: z.string().max(1000).optional(),
        name: z.string().max(100).nullable().optional(),
        phone: z.string().max(40).nullable().optional(),
        customerId: z.number().int().positive().nullable().optional(),
      }),
    );
    return c.json(updateReservation(deps, c.get("user"), c.get("branch"), intParam(c, "id"), body));
  });

  api.post("/reservations/:id/confirm", async (c) => {
    const body = await readJson(c, BookingSchema);
    return c.json(await confirmReservation(deps, c.get("user"), c.get("branch"), intParam(c, "id"), body));
  });

  api.post("/reservations/:id/status", async (c) => {
    const body = await readJson(c, z.object({ status: z.enum(["confirmed", "completed", "no_show", "cancelled"]) }));
    return c.json(setStatus(deps, c.get("user"), c.get("branch"), intParam(c, "id"), body.status));
  });

  api.post("/reservations/:id/note", async (c) => {
    const body = await readJson(
      c,
      z.object({
        customerId: z.union([z.number().int().positive(), z.literal("new")]),
        name: z.string().max(100).nullable().optional(),
        phone: z.string().max(40).nullable().optional(),
        body: z.string().max(4000),
      }),
    );
    return c.json(saveDraftAsNote(deps, c.get("user"), c.get("branch"), intParam(c, "id"), body));
  });

  api.delete("/reservations/:id", (c) => {
    deleteDraft(deps, c.get("branch"), intParam(c, "id"));
    return c.json({ ok: true });
  });

  api.post("/blocks", async (c) => {
    const body = await readJson(
      c,
      z.object({
        staffId: z.number().int().positive().nullable(),
        date: z.string(),
        startTime: z.string().nullable(),
        endTime: z.string().nullable(),
        reason: z.string().max(100).default(""),
      }),
    );
    createBlock(deps, c.get("user"), c.get("branch"), body);
    return c.json({ ok: true });
  });

  api.delete("/blocks/:id", (c) => {
    deleteBlock(deps, c.get("branch"), intParam(c, "id"));
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------ 고객

  api.get("/customers", (c) => c.json(searchCustomers(deps, c.get("branch"), c.req.query("q") ?? "")));

  api.get("/customers/candidates", (c) => {
    const raw = c.req.query("phone") ?? "";
    const digits = raw.replace(/\D/g, "");
    return c.json(
      findCandidates(deps.db, c.get("branch").id, {
        name: c.req.query("name")?.trim() || null,
        phone: normalizePhone(raw),
        phoneTail: digits.length >= 4 ? digits.slice(-4) : null,
      }),
    );
  });

  api.post("/customers", async (c) => {
    const body = await readJson(c, z.object({ name: z.string().max(100), phone: z.string().max(40).nullable().optional() }));
    const created = createCustomer(deps, c.get("branch").id, { ...body, source: "manual" });
    deps.events.bump(c.get("branch").id);
    return c.json({ id: created.id });
  });

  api.get("/customers/:id", (c) => c.json(customerCard(deps, c.get("branch"), intParam(c, "id"))));

  api.patch("/customers/:id", async (c) => {
    const body = await readJson(
      c,
      z.object({
        name: z.string().max(100).optional(),
        phone: z.string().max(40).nullable().optional(),
        smsOptOut: z.boolean().optional(),
        adConsent: z.boolean().optional(),
      }),
    );
    updateCustomer(deps, c.get("branch").id, intParam(c, "id"), body);
    return c.json(customerCard(deps, c.get("branch"), intParam(c, "id")));
  });

  api.delete("/customers/:id", ownerOnly, (c) => {
    deleteCustomer(deps, c.get("branch").id, intParam(c, "id"));
    return c.json({ ok: true });
  });

  api.post("/customers/:id/notes", async (c) => {
    const body = await readJson(c, z.object({ body: z.string().max(4000), input: z.enum(["text", "voice"]).default("text") }));
    return c.json(addNote(deps, c.get("branch").id, intParam(c, "id"), c.get("user").id, body.body, body.input));
  });

  api.delete("/notes/:id", (c) => {
    deleteNote(deps, c.get("branch").id, intParam(c, "id"));
    return c.json({ ok: true });
  });

  api.post("/import/preview", ownerOnly, async (c) => {
    const body = await readJson(
      c,
      z.object({ filename: z.string().max(200).optional(), base64: z.string().max(7_500_000).optional(), text: z.string().max(2_000_000).optional() }),
    );
    if (!body.base64 && !body.text) throw new AppError(400, "파일을 고르거나 명단을 붙여 넣어 주세요.");
    const rows = analyzeRows(deps, c.get("branch"), await readTable(body));
    return c.json({ rows });
  });

  api.post("/import/commit", ownerOnly, async (c) => {
    const body = await readJson(
      c,
      z.object({
        rows: z
          .array(
            z.object({
              name: z.string().max(100),
              phone: z.string().max(40).nullable(),
              memo: z.string().max(2000),
              status: z.enum(["new", "duplicate_existing", "duplicate_in_file", "invalid"]),
            }),
          )
          .max(20_000),
      }),
    );
    return c.json(commitImport(deps, c.get("branch"), body.rows, c.get("user").id));
  });

  api.get("/export/customers.csv", ownerOnly, (c) => {
    const branch = c.get("branch");
    const date = branchNow(deps, branch).date;
    c.header("Content-Type", "text/csv; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="customers-${date}.csv"; filename*=UTF-8''${encodeURIComponent(`고객명단-${date}.csv`)}`);
    return c.body(exportCustomersCsv(deps, branch));
  });

  // ------------------------------------------------------------ 부재중 전화·문의

  api.get("/missed-calls", (c) => {
    const days = Math.min(Math.max(Number(c.req.query("days") ?? 7) || 7, 1), 60);
    return c.json(listMissedCalls(deps, c.get("branch"), days));
  });

  api.post("/missed-calls", async (c) => {
    const body = await readJson(c, z.object({ phone: z.string().max(40), send: z.boolean().default(true) }));
    const { call } = await recordMissedCall(deps, c.get("branch"), { phone: body.phone, source: "manual", send: body.send });
    return c.json(call);
  });

  api.post("/missed-calls/:id/status", async (c) => {
    const body = await readJson(c, z.object({ status: z.enum(["open", "done"]) }));
    return c.json(setMissedCallStatus(deps, c.get("branch"), intParam(c, "id"), body.status));
  });

  api.get("/inquiries", (c) => c.json(listInquiries(deps, c.get("branch"), c.req.query("status") === "all" ? "all" : "open")));

  api.post("/inquiries/:id/status", async (c) => {
    const body = await readJson(c, z.object({ status: z.enum(["open", "done"]) }));
    setInquiryStatus(deps, c.get("branch"), intParam(c, "id"), body.status);
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------ 설정 (원장)

  api.patch("/settings", ownerOnly, async (c) => {
    const body = await readJson(
      c,
      z.object({
        name: z.string().max(100).optional(),
        phone: z.string().max(40).nullable().optional(),
        address: z.string().max(400).optional(),
        hours: hoursSchema.optional(),
        slotMinutes: z.number().int().optional(),
        bookingCapacity: z.number().int().optional(),
        bookingLeadMinutes: z.number().int().optional(),
        bookingDaysAhead: z.number().int().optional(),
        bookingNotice: z.string().max(1000).optional(),
        webBookingEnabled: z.boolean().optional(),
        smsSender: z.string().max(40).nullable().optional(),
        missedCallEnabled: z.boolean().optional(),
        missedCallTemplate: z.string().max(2000).optional(),
        reminderEnabled: z.boolean().optional(),
        reminderTime: z.string().optional(),
        reminderTemplate: z.string().max(2000).optional(),
        confirmSmsDefault: z.boolean().optional(),
        confirmTemplate: z.string().max(2000).optional(),
        followupTime: z.string().optional(),
        followupOptout: z.string().max(100).optional(),
      }),
    );
    const branch = c.get("branch");
    updateSettings(deps, branch.id, body);
    return c.json(branchSettings(deps.config, getBranch(deps.db, branch.id)!));
  });

  api.post("/settings/rotate-hook", ownerOnly, (c) => {
    const branch = c.get("branch");
    rotateHookToken(deps, branch.id);
    return c.json(branchSettings(deps.config, getBranch(deps.db, branch.id)!));
  });

  /** 문구 미리보기: 실제 값으로 채운 문자와 길이·요금 */
  api.post("/settings/preview", ownerOnly, async (c) => {
    const body = await readJson(c, z.object({ template: z.string().max(2000) }));
    const branch = c.get("branch");
    const today = branchNow(deps, branch).date;
    const sample = renderTemplate(body.template, {
      샵이름: branch.name,
      예약링크: bookingUrl(deps.config, branch),
      매장번호: shopPhoneText(deps.config, branch),
      고객이름: "김민지",
      날짜: formatShortDateKo(today),
      시간: "오후 3시",
      시술: menuRows(deps.db, branch.id, true)[0]?.name ?? "시술",
    });
    return c.json({ text: sample });
  });

  // ------------------------------------------------------------ 재방문 안내 문자 (원장)

  const followupUnit = z.enum(["day", "week", "month", "year"]);
  const followupFields = {
    name: z.string().max(100).optional(),
    menuIds: z.array(z.number().int().positive()).max(100).optional(),
    template: z.string().max(2000).optional(),
    enabled: z.boolean().optional(),
  };

  api.get("/followups", ownerOnly, (c) => c.json(followupOverview(deps, c.get("branch"))));

  api.post("/followups", ownerOnly, async (c) => {
    const body = await readJson(
      c,
      z.object({ ...followupFields, afterAmount: z.number().int(), afterUnit: followupUnit, template: z.string().max(2000) }),
    );
    return c.json(createFollowup(deps, c.get("branch"), body));
  });

  api.patch("/followups/:id", ownerOnly, async (c) => {
    const body = await readJson(c, z.object({ ...followupFields, afterAmount: z.number().int().optional(), afterUnit: followupUnit.optional() }));
    return c.json(updateFollowup(deps, c.get("branch"), intParam(c, "id"), body));
  });

  api.delete("/followups/:id", ownerOnly, (c) => {
    deleteFollowup(deps, c.get("branch"), intParam(c, "id"));
    return c.json({ ok: true });
  });

  /** 재방문 안내 미리보기: '(광고)'와 수신거부 안내까지 붙인 실제 모양 */
  api.post("/followups/preview", ownerOnly, async (c) => {
    const body = await readJson(
      c,
      z.object({ template: z.string().max(2000), afterAmount: z.number().int().min(1).max(730), afterUnit: followupUnit, menuId: z.number().int().positive().nullable().default(null) }),
    );
    return c.json({ text: previewFollowup(deps, c.get("branch"), body.template, body.afterAmount, body.afterUnit, body.menuId) });
  });

  api.post("/menu", ownerOnly, async (c) => {
    const body = await readJson(
      c,
      z.object({
        name: z.string().max(100),
        durationMin: z.number().int(),
        price: z.number().int().nullable().optional(),
        retouchDays: z.number().int().nullable().optional(),
        aliases: z.string().max(400).optional(),
        webBookable: z.boolean().optional(),
      }),
    );
    return c.json(createMenuItem(deps, c.get("branch").id, body));
  });

  api.patch("/menu/:id", ownerOnly, async (c) => {
    const body = await readJson(
      c,
      z.object({
        name: z.string().max(100).optional(),
        durationMin: z.number().int().optional(),
        price: z.number().int().nullable().optional(),
        retouchDays: z.number().int().nullable().optional(),
        aliases: z.string().max(400).optional(),
        webBookable: z.boolean().optional(),
        active: z.boolean().optional(),
      }),
    );
    return c.json(updateMenuItem(deps, c.get("branch").id, intParam(c, "id"), body));
  });

  api.post("/menu/reorder", ownerOnly, async (c) => {
    const body = await readJson(c, z.object({ ids: z.array(z.number().int().positive()).max(500) }));
    reorderMenu(deps, c.get("branch").id, body.ids);
    return c.json({ ok: true });
  });

  api.post("/staff", ownerOnly, async (c) => {
    const body = await readJson(
      c,
      z.object({
        name: z.string().max(100),
        login: z.string().max(100),
        password: z.string().max(200),
        color: z.string().max(20).optional(),
        doesService: z.boolean().optional(),
      }),
    );
    return c.json(toStaff(await createStaff(deps, c.get("branch").id, body), true));
  });

  api.patch("/staff/:id", ownerOnly, async (c) => {
    const body = await readJson(
      c,
      z.object({
        name: z.string().max(100).optional(),
        color: z.string().max(20).optional(),
        doesService: z.boolean().optional(),
        active: z.boolean().optional(),
        password: z.string().max(200).optional(),
      }),
    );
    return c.json(toStaff(await updateStaff(deps, c.get("user"), intParam(c, "id"), body, { sessionToken: getCookie(c, SESSION_COOKIE) }), true));
  });

  api.get("/excluded-numbers", ownerOnly, (c) => c.json(listExcluded(deps, c.get("branch"))));

  api.post("/excluded-numbers", ownerOnly, async (c) => {
    const body = await readJson(c, z.object({ phone: z.string().max(40), label: z.string().max(100).default("") }));
    addExcluded(deps, c.get("branch"), body.phone, body.label);
    return c.json(listExcluded(deps, c.get("branch")));
  });

  api.delete("/excluded-numbers/:id", ownerOnly, (c) => {
    removeExcluded(deps, c.get("branch"), intParam(c, "id"));
    return c.json(listExcluded(deps, c.get("branch")));
  });

  api.get("/messages", ownerOnly, (c) => {
    const branch = c.get("branch");
    const month = c.req.query("month") ?? branchNow(deps, branch).date.slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new AppError(400, "달이 올바르지 않아요.");
    return c.json(monthlyMessages(deps.db, branch, month));
  });

  api.post("/sms/test", ownerOnly, async (c) => {
    const body = await readJson(c, z.object({ to: z.string().max(40) }));
    const branch = c.get("branch");
    limit(limiter, `smstest:${branch.id}`, 10, 60 * 60_000);
    const res = await sendSms(deps, branch, { kind: "test", to: body.to, body: `[${branch.name}] 문자 연결 시험이에요. 이 문자가 왔다면 잘 연결된 거예요.` });
    return c.json(res.ok ? { ok: true, ...(res.test && { test: true }) } : { ok: false, error: res.error });
  });

  // ------------------------------------------------------------ 푸시 알림

  api.get("/push/key", (c) => c.json({ key: deps.push.publicKey() }));

  api.post("/push/subscribe", async (c) => {
    const body = await readJson(
      c,
      z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }),
    );
    if (!/^https:\/\//.test(body.endpoint)) throw new AppError(400, "알림 주소가 올바르지 않아요.");
    const user = c.get("user");
    deps.db
      .prepare(
        `INSERT INTO push_subscriptions (user_id, branch_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, branch_id = excluded.branch_id, p256dh = excluded.p256dh, auth = excluded.auth`,
      )
      .run(user.id, user.branch_id, body.endpoint, body.keys.p256dh, body.keys.auth);
    return c.json({ ok: true });
  });

  api.post("/push/unsubscribe", async (c) => {
    const body = await readJson(c, z.object({ endpoint: z.string().max(1000) }));
    deps.db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").run(body.endpoint, c.get("user").id);
    return c.json({ ok: true });
  });

  return api;
}
