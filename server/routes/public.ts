// 샵 고객용 웹 예약 페이지 (/b/:slug). 로그인·설치 없이 쓰고, 자바스크립트 없이도 동작한다.

import { Hono, type Context } from "hono";
import { isValidDate, isValidTime } from "../../shared/time.ts";
import { branchHours, getBranchBySlug, type BranchRow } from "../domain/branches.ts";
import { availableDays, availableSlots, bookableMenu, cancelRequestByToken, createWebRequest, requestByToken } from "../domain/booking.ts";
import { AppError, type Deps } from "../domain/deps.ts";
import { createInquiry } from "../domain/inquiries.ts";
import { smsReady } from "../domain/messaging.ts";
import { menuRows } from "../domain/menu.ts";
import { serviceNameOf } from "../domain/reservationView.ts";
import { askPage, datePage, formPage, privacyPage, requestPage, shopPage, type ServiceView, type ShopView } from "../views/booking.ts";
import { errorPage } from "../views/layout.ts";
import { clientIp, RateLimiter } from "./http.ts";

function shopView(deps: Deps, b: BranchRow): ShopView {
  return {
    name: b.name,
    slug: b.slug,
    phone: b.phone,
    address: b.address,
    notice: b.booking_notice,
    hours: branchHours(b),
    url: `${deps.config.publicUrl}/b/${b.slug}`,
    webBookingEnabled: !!b.web_booking_enabled,
    smsReady: smsReady(deps, b),
  };
}

function services(deps: Deps, b: BranchRow): ServiceView[] {
  return menuRows(deps.db, b.id, true)
    .filter((m) => m.web_bookable)
    .map((m) => ({ id: m.id, name: m.name, durationMin: m.duration_min, price: m.price }));
}

function field(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  return typeof v === "string" ? v : "";
}

export function publicRoutes(deps: Deps, limiter: RateLimiter): Hono {
  const pub = new Hono();

  const branchOf = (c: Context): BranchRow => {
    const b = getBranchBySlug(deps.db, c.req.param("slug") ?? "");
    if (!b) throw new AppError(404, "없는 예약 페이지예요. 주소를 다시 확인해 주세요.");
    return b;
  };

  const tooMany = (c: Context, key: string, max: number): boolean => !limiter.hit(`${key}:${clientIp(c, deps)}`, max, 10 * 60_000);

  pub.get("/:slug", (c) => {
    const b = branchOf(c);
    return c.html(shopPage(shopView(deps, b), services(deps, b)));
  });

  pub.get("/:slug/book", (c) => {
    const b = branchOf(c);
    if (!b.web_booking_enabled) return c.redirect(`/b/${b.slug}`);
    const item = bookableMenu(deps, b, Number(c.req.query("m")));
    const service: ServiceView = { id: item.id, name: item.name, durationMin: item.duration_min, price: item.price };
    const d = c.req.query("d");
    const t = c.req.query("t");
    const date = d && isValidDate(d) ? d : null;
    if (date && t && isValidTime(t)) {
      if (!availableSlots(deps, b, item.duration_min, date).includes(t)) {
        return c.html(datePage(shopView(deps, b), service, availableDays(deps, b, item.duration_min), date, availableSlots(deps, b, item.duration_min, date)));
      }
      return c.html(formPage(shopView(deps, b), service, date, t, { name: "", phone: "", memo: "" }, null));
    }
    const slots = date ? availableSlots(deps, b, item.duration_min, date) : null;
    return c.html(datePage(shopView(deps, b), service, availableDays(deps, b, item.duration_min), date, slots));
  });

  pub.post("/:slug/book", async (c) => {
    const b = branchOf(c);
    const body = await c.req.parseBody();
    const item = bookableMenu(deps, b, Number(field(body, "m")));
    const service: ServiceView = { id: item.id, name: item.name, durationMin: item.duration_min, price: item.price };
    const date = field(body, "d");
    const time = field(body, "t");
    const values = { name: field(body, "name"), phone: field(body, "phone"), memo: field(body, "memo"), adConsent: field(body, "ad_consent") === "1" };
    // 숨긴 칸을 채웠으면 자동 프로그램이다. 받은 척하고 넘긴다.
    if (field(body, "website")) return c.redirect(`/b/${b.slug}`, 303);
    const again = (msg: string, status: 400 | 409 | 429 = 400) => c.html(formPage(shopView(deps, b), service, date, time, values, msg), status);
    if (tooMany(c, `book:${b.id}`, 10)) return again("신청이 너무 많아요. 잠시 뒤 다시 해 주세요.", 429);
    if (field(body, "consent") !== "1") return again("개인정보 수집·이용에 동의해 주세요.");
    try {
      const { token } = createWebRequest(deps, b, { menuItemId: item.id, date, time, ...values });
      return c.redirect(`/b/${b.slug}/r/${token}?new=1`, 303);
    } catch (err) {
      if (err instanceof AppError) return again(err.message, err.status === 409 ? 409 : err.status === 429 ? 429 : 400);
      throw err;
    }
  });

  pub.get("/:slug/r/:token", (c) => {
    const b = branchOf(c);
    const r = requestByToken(deps, b, c.req.param("token"));
    if (!r || !r.start_at) throw new AppError(404, "신청을 찾지 못했어요. 주소를 다시 확인해 주세요.");
    return c.html(
      requestPage(
        shopView(deps, b),
        c.req.param("token"),
        { status: r.status, serviceName: serviceNameOf(r) ?? "시술", startAt: r.start_at, name: r.c_name ?? "" },
        !!b.confirm_sms_default && smsReady(deps, b),
        c.req.query("new") === "1",
        null,
      ),
    );
  });

  pub.post("/:slug/r/:token/cancel", (c) => {
    const b = branchOf(c);
    const token = c.req.param("token");
    if (tooMany(c, `cancel:${b.id}`, 20)) throw new AppError(429, "요청이 너무 많아요. 잠시 뒤 다시 해 주세요.");
    try {
      cancelRequestByToken(deps, b, token);
    } catch (err) {
      const r = requestByToken(deps, b, token);
      if (err instanceof AppError && r?.start_at) {
        return c.html(
          requestPage(
            shopView(deps, b),
            token,
            { status: r.status, serviceName: serviceNameOf(r) ?? "시술", startAt: r.start_at, name: r.c_name ?? "" },
            !!b.confirm_sms_default && smsReady(deps, b),
            false,
            err.message,
          ),
          409,
        );
      }
      throw err;
    }
    return c.redirect(`/b/${b.slug}/r/${token}`, 303);
  });

  pub.get("/:slug/ask", (c) => {
    const b = branchOf(c);
    return c.html(askPage(shopView(deps, b), { name: "", phone: "", memo: "", body: "" }, null, false));
  });

  pub.post("/:slug/ask", async (c) => {
    const b = branchOf(c);
    const body = await c.req.parseBody();
    const values = { name: field(body, "name"), phone: field(body, "phone"), memo: "", body: field(body, "body") };
    if (field(body, "website")) return c.redirect(`/b/${b.slug}`, 303);
    const again = (msg: string, status: 400 | 429 = 400) => c.html(askPage(shopView(deps, b), values, msg, false), status);
    if (tooMany(c, `ask:${b.id}`, 6)) return again("문의가 너무 많아요. 잠시 뒤 다시 해 주세요.", 429);
    if (field(body, "consent") !== "1") return again("개인정보 수집·이용에 동의해 주세요.");
    try {
      createInquiry(deps, b, values);
    } catch (err) {
      if (err instanceof AppError) return again(err.message, err.status === 429 ? 429 : 400);
      throw err;
    }
    return c.html(askPage(shopView(deps, b), values, null, true));
  });

  pub.get("/:slug/privacy", (c) => {
    const b = branchOf(c);
    return c.html(privacyPage(shopView(deps, b), !!deps.extractor));
  });

  pub.onError((err, c) => {
    if (err instanceof AppError) {
      return c.html(errorPage(err.status === 404 ? "찾을 수 없어요" : "다시 해 주세요", err.message), err.status);
    }
    console.error("[웹 예약] 오류", err);
    return c.html(errorPage("잠시 문제가 생겼어요", "잠시 뒤 다시 해 주세요. 급하면 샵에 전화해 주세요."), 500);
  });

  return pub;
}
