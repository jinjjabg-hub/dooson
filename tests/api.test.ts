import { describe, expect, it } from "vitest";
import { addPeriod } from "../server/domain/followups.ts";
import { purgeExpired, runJobs } from "../server/domain/jobs.ts";
import { resetPassword } from "../server/domain/users.ts";
import type { AiResult, Extractor } from "../server/parse/ai.ts";
import { menuId, OWNER, testServer, withShop, type Client } from "./helpers.ts";

function booking(over: Record<string, unknown>) {
  return {
    customerId: null,
    name: "김민지",
    phone: null,
    date: "2026-12-24",
    time: "15:00",
    durationMin: null,
    menuItemId: null,
    serviceName: null,
    staffId: null,
    memo: "",
    sendSms: false,
    ...over,
  };
}

async function addStaff(owner: Client, t: ReturnType<typeof testServer>) {
  const res = await owner.post("/api/staff", { name: "박수진", login: "staff1", password: "password456" });
  expect(res.status).toBe(200);
  const staff = t.client();
  expect((await staff.post("/api/auth/login", { login: "staff1", password: "password456" })).status).toBe(200);
  return { staff, staffId: res.body.id as number };
}

describe("가입과 로그인", () => {
  it("처음 한 번은 코드 없이 샵을 만들고, 그다음은 막는다", async () => {
    const t = testServer();
    expect((await t.client().get("/api/auth/state")).body.setupNeeded).toBe(true);
    const { boot } = await withShop(t);
    expect(boot.me).toMatchObject({ name: "이지은", role: "owner" });
    expect(boot.menu.map((m: any) => m.name)).toContain("반영구 눈썹");
    expect(boot.settings.bookingUrl).toMatch(/^https:\/\/dooson\.test\/b\/[a-z0-9]{5}$/);
    // 겹치는 부르는 말('리터치')은 처음 메뉴에만
    expect(boot.menu.find((m: any) => m.name === "반영구 리터치").aliases).toBe("");

    const other = await t.client().post("/api/auth/signup", { ...OWNER, login: "other" });
    expect(other.status).toBe(403);
  });

  it("가입 코드가 있으면 두 번째 샵도 만들 수 있다", async () => {
    const t = testServer({ env: { SIGNUP_CODE: "open-sesame" } });
    await withShop(t);
    expect((await t.client().post("/api/auth/signup", { ...OWNER, login: "second", code: "wrong" })).status).toBe(403);
    expect((await t.client().post("/api/auth/signup", { ...OWNER, login: "second", code: "open-sesame" })).status).toBe(200);
  });

  it("운영자가 만든 가맹점 코드로 가입하면 브랜드가 묶이고 본점 메뉴를 받지만 고객은 보이지 않는다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    expect(boot.me.operator).toBe(true);
    await owner.patch(`/api/menu/${menuId(boot, "속눈썹 펌")}`, { price: 66000 });
    await owner.patch(`/api/menu/${menuId(boot, "헤어라인")}`, { active: false });
    await owner.post("/api/customers", { name: "김민지", phone: "010-1111-2222" });
    const brandId = (await owner.get("/api/signup-codes")).body.brands[0].id;
    const made = (await owner.post("/api/signup-codes", { brandId, label: "강남점", maxUses: 1 })).body.codes[0];
    expect(made).toMatchObject({ status: "open", brandName: "두손뷰티", url: `https://dooson.test/app/?code=${made.code}` });
    expect(made.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    const shop = t.client();
    expect((await shop.get("/api/auth/state")).body.signupOpen).toBe(true);
    // 줄표 없이 소문자로 적어도 된다
    const typed = made.code.toLowerCase().replace("-", " ");
    expect((await shop.post("/api/auth/signup-code", { code: typed })).body.brandName).toBe("두손뷰티");
    const join = { ...OWNER, shopName: "두손뷰티 강남점", shopTypes: ["nail"], login: "gangnam", code: typed };
    expect((await shop.post("/api/auth/signup", join)).status).toBe(200);
    const b = (await shop.get("/api/bootstrap")).body;
    expect(b.me.operator).toBe(false);
    expect(b.menu.find((m: any) => m.name === "속눈썹 펌").price).toBe(66000);
    expect(b.menu.map((m: any) => m.name)).not.toContain("헤어라인");
    expect(b.menu.map((m: any) => m.name)).not.toContain("젤네일");
    expect((await shop.get("/api/customers?q=")).body).toEqual([]);
    expect((await shop.get("/api/signup-codes")).status).toBe(403);
    expect((await shop.post("/api/signup-codes", { brandId, label: "x", maxUses: 1 })).status).toBe(403);

    // 한 곳만 쓸 수 있는 코드는 다시 못 쓴다
    expect((await t.client().post("/api/auth/signup", { ...join, login: "again" })).status).toBe(403);
    const after = (await owner.get("/api/signup-codes")).body;
    expect(after.codes[0]).toMatchObject({ status: "used", usedCount: 1, shops: ["두손뷰티 강남점"] });
    expect(after.brands).toEqual([{ id: brandId, name: "두손뷰티", shops: ["두손뷰티", "두손뷰티 강남점"] }]);
  });

  it("다른 업체 코드는 별개 브랜드로 가입하고, 실패한 가입은 코드를 쓰지 않는다", async () => {
    const t = testServer();
    const { owner } = await withShop(t);
    const code = (await owner.post("/api/signup-codes", { brandId: null, label: "하나네일", maxUses: 1 })).body.codes[0].code;
    expect((await t.client().post("/api/auth/signup-code", { code })).body.brandName).toBeNull();
    const join = { ...OWNER, shopName: "하나네일", shopTypes: ["nail"], code };
    expect((await t.client().post("/api/auth/signup", join)).status).toBe(409); // 이미 쓰는 아이디
    // 동시에 두 번 보내도 한 곳만 만들어진다
    const both = await Promise.all(["hana1", "hana2"].map((login) => t.client().post("/api/auth/signup", { ...join, login })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 403]);
    const after = (await owner.get("/api/signup-codes")).body;
    expect(after.brands.map((b: any) => b.shops)).toEqual([["두손뷰티"], ["하나네일"]]);
  });

  it("멈추거나 30일이 지난 코드로는 가입할 수 없다", async () => {
    const t = testServer();
    const { owner } = await withShop(t);
    const make = async () => (await owner.post("/api/signup-codes", { brandId: null, label: "업체", maxUses: 5 })).body.codes[0];
    const tryJoin = async (code: string) => (await t.client().post("/api/auth/signup", { ...OWNER, login: "newbie", code })).status;
    const stopped = await make();
    await owner.post(`/api/signup-codes/${stopped.id}/stop`);
    expect(await tryJoin(stopped.code)).toBe(403);
    const old = await make();
    t.setNow("2027-01-22T05:00:01Z");
    expect(await tryJoin(old.code)).toBe(403);
    expect((await t.client().post("/api/auth/signup-code", { code: old.code })).status).toBe(404);
    expect((await t.client().get("/api/auth/state")).body.signupOpen).toBe(false);
  });

  it("비밀번호가 틀리면 401, 로그아웃하면 다시 401", async () => {
    const t = testServer();
    await withShop(t);
    const c = t.client();
    expect((await c.post("/api/auth/login", { login: "owner1", password: "nope-nope" })).status).toBe(401);
    expect((await c.post("/api/auth/login", { login: "OWNER1", password: "password123" })).status).toBe(200);
    expect((await c.get("/api/bootstrap")).status).toBe(200);
    await c.post("/api/auth/logout");
    expect((await c.get("/api/bootstrap")).status).toBe(401);
  });

  it("다른 사이트에서 보낸 요청과 JSON이 아닌 요청은 막는다", async () => {
    const t = testServer();
    const { owner } = await withShop(t);
    const foreign = await owner.raw("POST", "/api/customers", {
      body: JSON.stringify({ name: "x" }),
      headers: { "content-type": "application/json", origin: "https://evil.example" },
    });
    expect(foreign.status).toBe(403);
    const form = await owner.raw("POST", "/api/customers", { body: "name=x", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(form.status).toBe(400);
  });
});

describe("말로 예약 → 확인 → 확정", () => {
  it("초안을 만들고 확정하면 고객이 생기고 원문은 지운다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const draft = await owner.post("/api/parse", { source: "voice", text: "김민지 내일 세 시 속눈썹 연장" });
    expect(draft.status).toBe(200);
    expect(draft.body).toMatchObject({
      status: "draft",
      customerName: "김민지",
      startAt: "2026-12-24T15:00",
      endAt: "2026-12-24T17:00",
      menuItemId: menuId(boot, "속눈썹 연장"),
      rawText: "김민지 내일 세 시 속눈썹 연장",
      channel: "phone",
    });
    expect(draft.body.parse).toMatchObject({ engine: "rules", missing: [], unsure: [] });

    const today = await owner.get("/api/today");
    expect(today.body.pending.map((r: any) => r.id)).toContain(draft.body.id);

    const confirmed = await owner.post(`/api/reservations/${draft.body.id}/confirm`, booking({ menuItemId: menuId(boot, "속눈썹 연장") }));
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.reservation).toMatchObject({ status: "confirmed", rawText: null, parse: null });
    expect(confirmed.body.sms).toBeNull();

    const customers = await owner.get("/api/customers?q=민지");
    expect(customers.body).toHaveLength(1);
    const card = await owner.get(`/api/customers/${customers.body[0].id}`);
    expect(card.body.upcoming).toHaveLength(1);

    // 같은 이름으로 또 말하면 그 고객을 미리 골라 둔다
    const again = await owner.post("/api/parse", { source: "voice", text: "김민지 다음주 화요일 두시 리터치" });
    expect(again.body.customerId).toBe(customers.body[0].id);
    expect(again.body.parse.customerCandidates).toHaveLength(1);
  });

  it("시간을 못 들어도 들은 날짜는 남기고, 고칠 때 겹침을 미리 알려 준다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const draft = await owner.post("/api/parse", { source: "voice", text: "김민지 내일 속눈썹 연장" });
    expect(draft.body.startAt).toBeNull();
    expect(draft.body.parse).toMatchObject({ missing: ["time"], date: "2026-12-24", time: null });

    await owner.post("/api/reservations", booking({ name: "박서연", menuItemId: menuId(boot, "속눈썹 펌") }));
    const hit = await owner.get(`/api/overlaps?date=2026-12-24&time=14:30&durationMin=60&excludeId=${draft.body.id}`);
    expect(hit.body).toMatchObject([{ kind: "reservation", label: "박서연 · 속눈썹 펌", startAt: "2026-12-24T15:00" }]);
    expect((await owner.get("/api/overlaps?date=2026-12-24&time=13:00&durationMin=60")).body).toEqual([]);
    expect((await owner.get("/api/overlaps?date=2026-12-24&time=25:00")).status).toBe(400);
  });

  it("고객 기록(메모)은 고객 카드로 옮긴다", async () => {
    const t = testServer();
    const { owner } = await withShop(t);
    const c = await owner.post("/api/customers", { name: "김민지", phone: "010-1111-2222" });
    const draft = await owner.post("/api/parse", { source: "voice", text: "민지님 C컬 12미리 왼쪽 눈 예민" });
    expect(draft.body.parse.intent).toBe("memo");
    const saved = await owner.post(`/api/reservations/${draft.body.id}/note`, { customerId: c.body.id, body: "C컬 12미리, 왼쪽 눈 예민" });
    expect(saved.status).toBe(200);
    const card = await owner.get(`/api/customers/${c.body.id}`);
    expect(card.body.notes[0]).toMatchObject({ body: "C컬 12미리, 왼쪽 눈 예민", input: "voice" });
    expect((await owner.get(`/api/reservations/${draft.body.id}`)).status).toBe(404);
  });

  it("AI가 없으면 캡처는 붙여넣기를 안내한다", async () => {
    const t = testServer();
    const { owner } = await withShop(t);
    const res = await owner.post("/api/parse", { source: "capture", image: { mediaType: "image/jpeg", base64: "AAAA" } });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/붙여넣기/);
  });

  it("AI가 있으면 캡처를 읽어 초안을 만든다", async () => {
    const fake: Extractor = {
      async extract(): Promise<AiResult> {
        return {
          ok: true,
          data: {
            intent: "booking",
            customer_name: "홍길동",
            customer_phone: "010-9876-5432",
            date: "2026-12-26",
            time: "15:00",
            service: "속눈썹 펌",
            staff: null,
            memo: "처음이에요",
            channel: "naver",
            uncertain: [],
          },
        };
      },
    };
    const t = testServer({ extractor: fake });
    const { owner } = await withShop(t);
    const res = await owner.post("/api/parse", { source: "capture", image: { mediaType: "image/jpeg", base64: "AAAA" } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ customerName: "홍길동", customerPhone: "01098765432", startAt: "2026-12-26T15:00", channel: "naver", rawText: null });
  });
});

describe("예약표와 직원", () => {
  it("직원이 넣은 예약은 원장 폰에 알림이 가고, 겹치는 예약을 알려 준다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const { staff, staffId } = await addStaff(owner, t);
    const v0 = (await owner.get("/api/sync")).body.version;

    const first = await staff.post("/api/reservations", booking({ menuItemId: menuId(boot, "속눈썹 연장"), phone: "010-2222-3333" }));
    expect(first.status).toBe(200);
    expect(t.push.sent.at(-1)).toMatchObject({ payload: { title: "새 예약" }, exceptUserId: staffId });
    expect((await owner.get("/api/sync")).body.version).not.toBe(v0);

    // 서비스하는 사람이 둘이라 담당을 정하지 않은 예약끼리는 겹친다고 본다
    const second = await owner.post("/api/reservations", booking({ name: "박서연", time: "16:00", serviceName: "상담" }));
    expect(second.body.reservation.overlaps).toHaveLength(1);
    expect(second.body.reservation.overlaps[0].label).toContain("김민지");

    const week = await owner.get("/api/schedule?from=2026-12-21&to=2026-12-27");
    expect(week.body.reservations).toHaveLength(2);

    // 직원은 설정을 못 바꾼다
    expect((await staff.patch("/api/settings", { name: "바꾸기" })).status).toBe(403);
    expect((await staff.get("/api/bootstrap")).body.settings).toBeNull();
  });

  it("취소한 예약은 겹침에서 빠지고, 초안이 아닌 예약은 지우지 못한다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const a = await owner.post("/api/reservations", booking({ menuItemId: menuId(boot, "속눈썹 연장") }));
    const b = await owner.post("/api/reservations", booking({ name: "박서연", time: "16:00", menuItemId: menuId(boot, "속눈썹 펌") }));
    expect(b.body.reservation.overlaps).toHaveLength(1);
    expect((await owner.del(`/api/reservations/${a.body.reservation.id}`)).status).toBe(409);
    await owner.post(`/api/reservations/${a.body.reservation.id}/status`, { status: "cancelled" });
    expect((await owner.get(`/api/reservations/${b.body.reservation.id}`)).body.overlaps).toHaveLength(0);
  });

  it("쉬는 시간을 막으면 겹침으로 보인다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    await owner.post("/api/blocks", { staffId: null, date: "2026-12-24", startTime: "15:30", endTime: "16:30", reason: "병원" });
    const r = await owner.post("/api/reservations", booking({ menuItemId: menuId(boot, "속눈썹 연장") }));
    expect(r.body.reservation.overlaps).toMatchObject([{ kind: "block", label: "병원" }]);
  });
});

describe("웹 예약 페이지", () => {
  it("시술·시간을 골라 신청하면 확인 대기에 들어가고, 확정하면 문자가 간다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const slug = boot.branch.slug;
    const guest = t.client();
    await owner.patch(`/api/menu/${menuId(boot, "속눈썹 펌")}`, { price: 50000 });

    const home = await guest.raw("GET", `/b/${slug}`);
    const homeHtml = await home.text();
    expect(home.status).toBe(200);
    expect(homeHtml).toContain("속눈썹 펌");
    expect(homeHtml).toContain("50,000원");
    expect(homeHtml).toContain('"@type":"BeautySalon"');
    expect(homeHtml).toContain("다른 용건 남기기");

    const m = menuId(boot, "속눈썹 펌");
    const dayPage = await (await guest.raw("GET", `/b/${slug}/book?m=${m}&d=2026-12-24`)).text();
    expect(dayPage).toContain("오전 10:00");
    // 일요일은 쉰다
    const sundayPage = await (await guest.raw("GET", `/b/${slug}/book?m=${m}&d=2026-12-27`)).text();
    expect(sundayPage).toContain("예약할 수 있는 시간이 없어요");
    // 지금(14:00)부터 2시간 뒤까지는 오늘 예약을 받지 않는다
    const todayPage = await (await guest.raw("GET", `/b/${slug}/book?m=${m}&d=2026-12-23`)).text();
    expect(todayPage).not.toContain("오후 3:30");
    expect(todayPage).toContain("오후 4:00");

    const noConsent = await guest.form(`/b/${slug}/book`, { m: String(m), d: "2026-12-24", t: "10:00", name: "최유리", phone: "010-4444-5555" });
    expect(noConsent.status).toBe(400);

    const sent = await guest.form(`/b/${slug}/book`, { m: String(m), d: "2026-12-24", t: "10:00", name: "최유리", phone: "010-4444-5555", memo: "처음이에요", consent: "1" });
    expect(sent.status).toBe(303);
    const statusUrl = sent.headers.get("location")!;
    expect(statusUrl).toMatch(new RegExp(`^/b/${slug}/r/`));
    expect(await (await guest.raw("GET", statusUrl)).text()).toContain("신청했어요");
    expect(t.push.sent.at(-1)?.payload.title).toBe("웹 예약 신청");

    // 같은 시간은 이제 비어 있지 않다(동시 예약 1명)
    const taken = await guest.form(`/b/${slug}/book`, { m: String(m), d: "2026-12-24", t: "10:00", name: "다른사람", phone: "010-7777-8888", consent: "1" });
    expect(taken.status).toBe(409);

    const pending = (await owner.get("/api/today")).body.pending;
    const req = pending.find((r: any) => r.status === "requested");
    expect(req).toMatchObject({ customerName: "최유리", source: "web", memo: "처음이에요" });

    const confirmed = await owner.post(
      `/api/reservations/${req.id}/confirm`,
      booking({ name: "최유리", phone: "01044445555", date: "2026-12-24", time: "10:00", menuItemId: m, memo: "처음이에요", sendSms: true }),
    );
    expect(confirmed.body.sms).toEqual({ ok: true });
    expect(t.sms.outbox.at(-1)).toMatchObject({ to: "01044445555", from: "0212345678" });
    expect(t.sms.outbox.at(-1)!.text).toBe("[두손뷰티] 12/24(목) 오전 10시 속눈썹 펌 예약이 확정되었어요.");
    expect(await (await guest.raw("GET", statusUrl.split("?")[0])).text()).toContain("예약이 확정됐어요");
  });

  it("문의를 남기면 앱에서 보인다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const guest = t.client();
    const res = await guest.form(`/b/${boot.branch.slug}/ask`, { name: "정하나", phone: "010-3333-4444", body: "반영구 상담 받고 싶어요", consent: "1" });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("문의를 남겼어요");
    const inquiries = (await owner.get("/api/today")).body.inquiries;
    expect(inquiries[0]).toMatchObject({ name: "정하나", phone: "01033334444" });
  });

  it("없는 샵 주소는 안내 페이지를 보여 준다", async () => {
    const t = testServer();
    const res = await t.client().raw("GET", "/b/zzzzz");
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("없는 예약 페이지");
  });
});

describe("부재중 문자", () => {
  it("1분 안에 보내고, 같은 번호에는 하루 한 번만, 휴대폰·제외 번호 규칙을 지킨다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const hook = new URL(boot.settings.hookUrl).pathname;

    // 꺼져 있으면 기록만
    let r = await owner.raw("POST", hook, { body: JSON.stringify({ from: "010-5555-6666" }), headers: { "content-type": "application/json" } });
    expect(await r.json()).toMatchObject({ ok: true, smsResult: "skipped_disabled" });

    await owner.patch("/api/settings", { missedCallEnabled: true });
    t.setNow("2026-12-23T05:02:00Z");
    r = await owner.raw("POST", hook, { body: "caller=01055556666", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(await r.json()).toMatchObject({ ok: true, smsResult: "sent" });
    expect(t.sms.outbox.at(-1)!.text).toBe(`[두손뷰티] 시술 중이라 전화를 못 받았어요. 예약은 여기서: https://dooson.test/b/${boot.branch.slug}`);

    // 서비스가 같은 전화를 다시 보내면 무시
    r = await owner.raw("GET", `${hook}?phone=01055556666`);
    expect(await r.json()).toMatchObject({ duplicate: true });

    // 오늘 이미 보냈으면 안 보냄
    t.setNow("2026-12-23T06:00:00Z");
    r = await owner.raw("GET", `${hook}?phone=01055556666`);
    expect(await r.json()).toMatchObject({ smsResult: "skipped_daily" });

    // 다음 날은 다시 보냄 (한국 시간 기준 자정이 지나야)
    t.setNow("2026-12-23T16:00:00Z");
    r = await owner.raw("GET", `${hook}?phone=01055556666`);
    expect(await r.json()).toMatchObject({ smsResult: "sent" });

    r = await owner.raw("GET", `${hook}?phone=02-987-6543`);
    expect(await r.json()).toMatchObject({ smsResult: "skipped_not_mobile" });

    await owner.post("/api/excluded-numbers", { phone: "010-9999-0000", label: "엄마" });
    r = await owner.raw("GET", `${hook}?phone=01099990000`);
    expect(await r.json()).toMatchObject({ smsResult: "skipped_excluded" });

    const calls = (await owner.get("/api/missed-calls")).body;
    expect(calls.length).toBeGreaterThanOrEqual(4);
    expect(t.push.sent.some((p) => p.payload.title === "부재중 전화")).toBe(true);

    expect((await t.client().raw("GET", "/hooks/missed-call/wrong-token?phone=01011112222")).status).toBe(404);
  });

  it("부재중 전화 뒤에 웹 예약을 하면 예약함으로 보인다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    await owner.patch("/api/settings", { missedCallEnabled: true });
    await owner.raw("GET", `${new URL(boot.settings.hookUrl).pathname}?phone=01012340000`);
    t.setNow("2026-12-23T05:05:00Z");
    await t.client().form(`/b/${boot.branch.slug}/book`, {
      m: String(menuId(boot, "속눈썹 펌")),
      d: "2026-12-24",
      t: "11:00",
      name: "새손님",
      phone: "010-1234-0000",
      consent: "1",
    });
    const calls = (await owner.get("/api/missed-calls")).body;
    expect(calls[0]).toMatchObject({ phone: "01012340000", followUp: "booked" });
  });
});

describe("전날 안내 문자", () => {
  it("안내 시각에 내일 확정 예약에만 한 번 보내고, 취소된 예약에는 보내지 않는다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const m = menuId(boot, "속눈썹 연장");
    // 12/23 14:00에 12/25 예약 두 개를 넣고 하나는 취소
    const keep = await owner.post("/api/reservations", booking({ phone: "010-1000-2000", date: "2026-12-25", time: "11:00", menuItemId: m }));
    const cancel = await owner.post("/api/reservations", booking({ name: "박서연", phone: "010-3000-4000", date: "2026-12-25", time: "15:00", menuItemId: m }));
    await owner.post(`/api/reservations/${cancel.body.reservation.id}/status`, { status: "cancelled" });

    // 12/24 09:59 — 아직 안내 시각 전
    t.setNow("2026-12-24T00:59:00Z");
    await runJobs(t.deps);
    expect(t.sms.outbox).toHaveLength(0);

    // 12/24 10:00 — 보냄
    t.setNow("2026-12-24T01:00:00Z");
    await runJobs(t.deps);
    expect(t.sms.outbox).toHaveLength(1);
    expect(t.sms.outbox[0]).toMatchObject({ to: "01010002000" });
    expect(t.sms.outbox[0].text).toBe("[두손뷰티] 내일 오전 11시 속눈썹 연장 예약 안내드려요. 변경은 02-123-4567");

    // 다시 돌아도 또 보내지 않는다
    t.setNow("2026-12-24T01:05:00Z");
    await runJobs(t.deps);
    expect(t.sms.outbox).toHaveLength(1);
    expect((await owner.get(`/api/reservations/${keep.body.reservation.id}`)).body.reminderStatus).toBe("sent");

    // 안내 시각 뒤에 확정된 내일 예약은 방금 예약한 것이라 보내지 않는다
    const late = await owner.post("/api/reservations", booking({ name: "늦은손님", phone: "010-5000-6000", date: "2026-12-25", time: "17:00", menuItemId: m }));
    t.setNow("2026-12-24T03:00:00Z");
    await runJobs(t.deps);
    expect(t.sms.outbox).toHaveLength(1);
    expect((await owner.get(`/api/reservations/${late.body.reservation.id}`)).body.reminderStatus).toBe("skipped");
  });

  it("끝난 예약은 완료로 바뀌고 방문 횟수에 들어간다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const r = await owner.post("/api/reservations", booking({ phone: "010-1000-2000", menuItemId: menuId(boot, "속눈썹 연장") }));
    t.setNow("2026-12-24T08:01:00Z"); // 17:01, 15:00~17:00 예약이 끝남
    await runJobs(t.deps);
    expect((await owner.get(`/api/reservations/${r.body.reservation.id}`)).body.status).toBe("completed");
    const card = (await owner.get(`/api/customers/${r.body.reservation.customerId}`)).body;
    expect(card.stats.visits).toBe(1);
    expect(card.retouchDue).toEqual({ date: "2027-01-14", serviceName: "속눈썹 연장" });
  });
});

describe("재방문 안내 문자", () => {
  it("기간은 말일을 넘지 않게 더한다", () => {
    expect(addPeriod("2026-12-24", 3, "month")).toBe("2027-03-24");
    expect(addPeriod("2027-01-31", 1, "month")).toBe("2027-02-28");
    expect(addPeriod("2028-02-29", 1, "year")).toBe("2029-02-28");
    expect(addPeriod("2026-12-24", 2, "week")).toBe("2027-01-07");
    expect(addPeriod("2027-03-24", -3, "month")).toBe("2026-12-24");
  });

  it("규칙을 만들고 고치고 지운다. 수신거부 안내 없이는 켤 수 없고, 밤 시간은 고를 수 없다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const m = menuId(boot, "속눈썹 펌");
    const rule = { menuIds: [m], afterAmount: 3, afterUnit: "month", template: "[{샵이름}] {시술} {기간} 지났어요" };

    expect((await owner.post("/api/followups", rule)).status).toBe(400); // 수신거부 안내가 없다
    expect((await owner.patch("/api/settings", { followupTime: "21:30" })).status).toBe(400);
    expect((await owner.patch("/api/settings", { followupTime: "07:59" })).status).toBe(400);
    const set = await owner.patch("/api/settings", { followupTime: "11:00", followupOptout: "무료거부 080-123-4567" });
    expect(set.body).toMatchObject({ followupTime: "11:00", followupOptout: "무료거부 080-123-4567" });

    const created = await owner.post("/api/followups", rule);
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ name: "속눈썹 펌 3개월", menuIds: [m], enabled: true, startDate: "2026-12-23", sentCount: 0 });
    expect((await owner.post("/api/followups", { ...rule, afterAmount: 40 })).status).toBe(400); // 36개월까지
    expect((await owner.post("/api/followups", { ...rule, menuIds: [99999] })).status).toBe(400);

    const id = created.body.id;
    const patched = await owner.patch(`/api/followups/${id}`, { afterAmount: 1, afterUnit: "year", name: "" });
    expect(patched.body).toMatchObject({ name: "속눈썹 펌 1년", afterAmount: 1, afterUnit: "year" });

    const preview = await owner.post("/api/followups/preview", { template: rule.template, afterAmount: 1, afterUnit: "year", menuId: m });
    expect(preview.body.text).toBe("(광고)[두손뷰티] 속눈썹 펌 1년 지났어요\n무료거부 080-123-4567");

    const list = (await owner.get("/api/followups")).body;
    expect(list.rules).toHaveLength(1);
    expect(list).toMatchObject({ consentCount: 0, customerCount: 0 });

    // 직원은 못 본다
    const { staff } = await addStaff(owner, t);
    expect((await staff.get("/api/followups")).status).toBe(403);

    expect((await owner.del(`/api/followups/${id}`)).status).toBe(200);
    expect((await owner.get("/api/followups")).body.rules).toHaveLength(0);
  });

  it("기간이 찬 날 보내는 시각에, 광고에 동의하고 다시 오지 않은 손님에게만 한 번 보낸다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const m = menuId(boot, "속눈썹 연장");
    await owner.patch("/api/settings", { followupOptout: "무료거부 080-123-4567" });
    await owner.post("/api/followups", {
      menuIds: [m],
      afterAmount: 3,
      afterUnit: "month",
      template: "[{샵이름}] {고객이름}님, {시술} 받으신 지 {기간} 지났어요.",
    });
    // 다른 시술 규칙은 이 손님들에게 해당 없다
    await owner.post("/api/followups", { menuIds: [menuId(boot, "속눈썹 펌")], afterAmount: 3, afterUnit: "month", template: "펌 안내" });

    // 12/24에 세 손님이 시술을 받는다. 동의: 김민지(보냄), 박서연(다시 예약함). 정하나는 동의 안 함.
    const a = await owner.post("/api/reservations", booking({ name: "김민지", phone: "010-1000-2000", time: "11:00", menuItemId: m }));
    const b = await owner.post("/api/reservations", booking({ name: "박서연", phone: "010-3000-4000", time: "13:00", menuItemId: m }));
    await owner.post("/api/reservations", booking({ name: "정하나", phone: "010-5000-6000", time: "15:00", menuItemId: m }));
    await owner.patch(`/api/customers/${a.body.reservation.customerId}`, { adConsent: true });
    await owner.patch(`/api/customers/${b.body.reservation.customerId}`, { adConsent: true });
    expect((await owner.get("/api/followups")).body).toMatchObject({ consentCount: 2, customerCount: 3 });

    t.setNow("2026-12-24T09:00:00Z"); // 18:00, 모두 끝나 완료로 바뀜
    await runJobs(t.deps);
    await owner.post(
      "/api/reservations",
      booking({ customerId: b.body.reservation.customerId, name: "박서연", phone: "010-3000-4000", date: "2027-01-20", time: "11:00", menuItemId: m }),
    );
    const before = t.sms.outbox.length;

    t.setNow("2027-03-24T01:59:00Z"); // 3/24 10:59, 보내는 시각(11:00) 전
    await runJobs(t.deps);
    expect(t.sms.outbox.length).toBe(before);

    t.setNow("2027-03-24T02:00:00Z"); // 11:00
    await runJobs(t.deps);
    const sent = t.sms.outbox.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "01010002000" });
    expect(sent[0].text).toBe("(광고)[두손뷰티] 김민지님, 속눈썹 연장 받으신 지 3개월 지났어요.\n무료거부 080-123-4567");

    // 다시 돌아도 또 보내지 않는다
    t.setNow("2027-03-24T02:05:00Z");
    await runJobs(t.deps);
    expect(t.sms.outbox.length).toBe(before + 1);
    // 몇 달이 지나 로그인이 풀렸다. 다시 들어온다.
    expect((await owner.post("/api/auth/login", { login: OWNER.login, password: OWNER.password })).status).toBe(200);
    const rules = (await owner.get("/api/followups")).body.rules;
    expect(rules.find((r: any) => r.menuIds[0] === m).sentCount).toBe(1);
    const log = (await owner.get("/api/messages?month=2027-03")).body;
    expect(log.items[0]).toMatchObject({ kind: "followup", status: "sent" });

    // 동의를 거두면 그 뒤로는 안 간다(고객 카드에 동의한 날이 남았다가 지워진다)
    const card = (await owner.get(`/api/customers/${a.body.reservation.customerId}`)).body;
    expect(card.adConsentAt).toBe("2026-12-23T05:00:00.000Z");
    await owner.patch(`/api/customers/${a.body.reservation.customerId}`, { adConsent: false });
    expect((await owner.get(`/api/customers/${a.body.reservation.customerId}`)).body.adConsentAt).toBeNull();
  });

  it("밤에는 보내지 않고, 놓친 날은 7일 안에만 늦게 보낸다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const m = menuId(boot, "속눈썹 연장");
    await owner.patch("/api/settings", { followupOptout: "무료거부 080-123-4567", followupTime: "20:00" });
    await owner.post("/api/followups", { menuIds: [], afterAmount: 1, afterUnit: "month", template: "안내" });
    const a = await owner.post("/api/reservations", booking({ name: "김민지", phone: "010-1000-2000", menuItemId: m }));
    const b = await owner.post("/api/reservations", booking({ name: "박서연", phone: "010-3000-4000", date: "2026-12-26", time: "11:00", menuItemId: m }));
    for (const r of [a, b]) await owner.patch(`/api/customers/${r.body.reservation.customerId}`, { adConsent: true });
    t.setNow("2026-12-26T09:00:00Z");
    await runJobs(t.deps); // 둘 다 완료
    const before = t.sms.outbox.length;

    // 1/24 21:30: 기간이 찼지만 밤이다
    t.setNow("2027-01-24T12:30:00Z");
    await runJobs(t.deps);
    expect(t.sms.outbox.length).toBe(before);

    // 2/2 20:00: 김민지(1/24 기간 참)는 9일이 지나 보내지 않고, 박서연(1/26)은 7일 안이라 늦게라도 보낸다
    t.setNow("2027-02-02T11:00:00Z");
    await runJobs(t.deps);
    const sent = t.sms.outbox.slice(before);
    expect(sent.map((x) => x.to)).toEqual(["01030004000"]);
  });

  it("웹 예약에서 손님이 고른 광고 동의는 확정할 때 고객 카드로 옮겨진다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const slug = boot.branch.slug;
    const m = menuId(boot, "속눈썹 펌");
    const form = await (await t.client().raw("GET", `/b/${slug}/book?m=${m}&d=2026-12-24&t=10:00`)).text();
    expect(form).toContain('name="ad_consent"');
    const guest = t.client();
    const res = await guest.form(`/b/${slug}/book`, { m: String(m), d: "2026-12-24", t: "10:00", name: "최유리", phone: "010-4444-5555", consent: "1", ad_consent: "1" });
    expect(res.status).toBe(303);
    const req = (await owner.get("/api/today")).body.pending.find((r: any) => r.status === "requested");
    const confirmed = await owner.post(`/api/reservations/${req.id}/confirm`, booking({ name: "최유리", phone: "01044445555", date: "2026-12-24", time: "10:00", menuItemId: m }));
    const card = (await owner.get(`/api/customers/${confirmed.body.reservation.customerId}`)).body;
    expect(card.adConsent).toBe(true);
    expect(card.adConsentAt).toBe("2026-12-23T05:00:00.000Z");
  });
});

describe("비밀번호를 바꾸면 접속을 끊는다", () => {
  const sub = (n: number) => ({ endpoint: `https://push.test/${n}`, keys: { p256dh: "a", auth: "b" } });
  const setup = async () => {
    const t = testServer();
    const { owner } = await withShop(t);
    const other = t.client();
    await other.post("/api/auth/login", { login: OWNER.login, password: OWNER.password });
    await owner.post("/api/push/subscribe", sub(1));
    await other.post("/api/push/subscribe", sub(2));
    const voicePath = new URL((await owner.post("/api/me/voice", {})).body.url).pathname;
    const say = async () => (await t.app.request(voicePath, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "한소희" }) })).status;
    const endpoints = () => (t.deps.db.prepare("SELECT endpoint FROM push_subscriptions").all() as { endpoint: string }[]).map((x) => x.endpoint);
    return { t, owner, other, say, endpoints };
  };

  it("내 비밀번호: 지금 기기만 남기고 다른 기기, 시리 주소, 다른 기기 알림을 끊는다", async () => {
    const { owner, other, say, endpoints } = await setup();
    // 지금 비밀번호가 틀리면 아무것도 끊지 않는다
    expect((await owner.post("/api/me/password", { current: "wrongpass1", next: "newpassword1" })).status).toBe(400);
    expect((await other.get("/api/bootstrap")).status).toBe(200);
    expect(await say()).toBe(200);

    expect((await owner.post("/api/me/password", { current: OWNER.password, next: "newpassword1", pushEndpoint: sub(1).endpoint })).status).toBe(200);
    expect((await owner.get("/api/bootstrap")).status).toBe(200);
    expect((await other.get("/api/bootstrap")).status).toBe(401);
    expect(await say()).toBe(404);
    expect(endpoints()).toEqual([sub(1).endpoint]);
  });

  it("관리 명령으로 바꾸면 모두 끊는다", async () => {
    const { t, owner, other, say, endpoints } = await setup();
    expect(await resetPassword(t.deps.db, OWNER.login, "newpassword1")).toBe(true);
    expect((await owner.get("/api/bootstrap")).status).toBe(401);
    expect((await other.get("/api/bootstrap")).status).toBe(401);
    expect(await say()).toBe(404);
    expect(endpoints()).toEqual([]);
  });

  it("원장이 직원 비밀번호를 바꾸면 직원만 끊고 원장은 그대로다", async () => {
    const { t, owner } = await setup();
    const made = await owner.post("/api/staff", { name: "박수진", login: "staff1", password: "password123" });
    const staff = t.client();
    await staff.post("/api/auth/login", { login: "staff1", password: "password123" });
    const path = new URL((await staff.post("/api/me/voice", {})).body.url).pathname;
    expect((await owner.patch(`/api/staff/${made.body.id}`, { password: "newpassword1" })).status).toBe(200);
    expect((await staff.get("/api/bootstrap")).status).toBe(401);
    expect((await t.app.request(path, { method: "POST" })).status).toBe(404);
    expect((await owner.get("/api/bootstrap")).status).toBe(200);
  });
});

describe("문자 시험 상태", () => {
  it("보내지 않은 문자를 보냈다고 말하거나 요금으로 세지 않는다", async () => {
    const t = testServer({ smsTestMode: true });
    const { owner, boot } = await withShop(t);
    const m = String(menuId(boot, "속눈썹 펌"));
    const guest = t.client();
    const form = await (await guest.raw("GET", `/b/${boot.branch.slug}/book?m=${m}&d=2026-12-24&t=10:00`)).text();
    expect(form).not.toContain("문자를 보내 드려요");
    const sent = await guest.form(`/b/${boot.branch.slug}/book`, { m, d: "2026-12-24", t: "10:00", name: "최유리", phone: "010-4444-5555", consent: "1" });
    const page = await (await guest.raw("GET", sent.headers.get("location")!)).text();
    expect(page).toContain("샵에서 확인한 뒤 연락드려요");
    expect(page).not.toContain("문자로 알려");

    const req = (await owner.get("/api/today")).body.pending[0];
    const confirmed = await owner.post(
      `/api/reservations/${req.id}/confirm`,
      booking({ name: "최유리", phone: "01044445555", date: "2026-12-24", time: "10:00", menuItemId: Number(m), sendSms: true }),
    );
    expect(confirmed.body.sms).toEqual({ ok: true, test: true });
    const spoken = await owner.post("/api/quick-book", { text: "한소희 010-1234-5678 내일 오후 3시 속눈썹 펌" });
    expect(spoken.body.speech).toContain("문자는 시험 상태라 안 나갔어요");
    expect((await owner.post("/api/sms/test", { to: "01012345678" })).body).toEqual({ ok: true, test: true });
    expect((await owner.post("/api/missed-calls", { phone: "01077778888", send: true })).body.smsResult).toBe("test");

    // 전날 안내도 '보냄'으로 남기지 않는다
    t.setNow("2026-12-23T12:00:00Z");
    await owner.post("/api/reservations", booking({ name: "모레손님", phone: "01099990000", date: "2026-12-25", time: "11:00", menuItemId: Number(m) }));
    t.setNow("2026-12-24T11:00:00Z");
    await runJobs(t.deps);
    const r = t.deps.db.prepare("SELECT reminder_status FROM reservations WHERE customer_name = '모레손님'").get();
    expect(r).toEqual({ reminder_status: "skipped" });

    const log = (await owner.get("/api/messages?month=2026-12")).body;
    expect(log).toMatchObject({ sentCount: 0, totalCostWon: 0, count: 5, testCount: 5 });
    expect(log.items.every((x: any) => x.status === "test" && x.costWon === 0)).toBe(true);
  });
});

describe("손 안 대고 예약 넣기", () => {
  it("시리 주소로 말을 보내면, 확실한 예약은 바로 예약표에 넣고 읽어 줄 말을 돌려준다", async () => {
    const t = testServer();
    const { owner } = await withShop(t);
    expect((await owner.get("/api/me/voice")).body.url).toBeNull();
    const url: string = (await owner.post("/api/me/voice", {})).body.url;
    expect(url).toMatch(/^https:\/\/dooson\.test\/hooks\/voice\/[A-Za-z0-9_-]{20,}$/);
    const path = url.replace("https://dooson.test", "");
    const say = async (text: string, init: { json?: boolean } = {}) => {
      const res = await t.app.request(init.json ? `${path}?format=json` : path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      return { status: res.status, body: init.json ? await res.json() : await res.text() };
    };

    // 다 알아들음 → 바로 확정. 번호가 있으면 확정 문자도 간다.
    const ok = await say("최유리 010-1234-5678 내일 오후 3시 속눈썹 펌");
    expect(ok).toEqual({ status: 200, body: "12월 24일 목요일 오후 3시, 최유리 님 속눈썹 펌을 넣었어요. 확정 문자도 보냈어요." });
    const day = (await owner.get("/api/schedule?from=2026-12-24&to=2026-12-24")).body;
    const booked = day.reservations.find((r: any) => r.customerName === "최유리");
    expect(booked).toMatchObject({ status: "confirmed", source: "voice", channel: "phone", startAt: "2026-12-24T15:00" });
    expect(t.sms.outbox.at(-1)).toMatchObject({ to: "01012345678" });

    // 같은 시간 → 초안으로 남기고 까닭을 말한다
    const clash = await say("박서연 내일 오후 3시 속눈썹 연장", { json: true });
    expect(clash.body).toMatchObject({ status: "check", speech: "그 시간에 최유리 님 예약이 있어요. 앱에 넣어 뒀으니 확인해 주세요." });
    const missing = await say("정하나 금요일 속눈썹 펌");
    expect(missing.body).toBe("시간을 못 알아들었어요. 앱에 넣어 뒀으니 확인해 주세요.");
    const drafts = (await owner.get("/api/today")).body.pending.filter((r: any) => r.status === "draft");
    expect(drafts.map((r: any) => r.customerName).sort()).toEqual(["박서연", "정하나"]);

    // 지난 시간은 넣지 않는다
    expect((await say("김하늘 오늘 오전 10시 속눈썹 펌")).body).toContain("이미 지난 시간이에요");

    // 주소를 새로 만들면 옛 주소는 못 쓴다
    await owner.post("/api/me/voice", {});
    expect((await say("한소희 내일 오전 11시 속눈썹 펌")).status).toBe(404);
  });

  it("같은 이름 고객이 둘이면 바로 넣지 않고, 한 명이면 그 고객으로 넣는다", async () => {
    const t = testServer();
    const { owner } = await withShop(t);
    await owner.post("/api/customers", { name: "김민지", phone: "010-1111-2222" });
    const one = await owner.post("/api/quick-book", { text: "김민지 내일 오전 11시 속눈썹 펌" });
    expect(one.body.status).toBe("booked");
    expect(one.body.reservation.customerPhone).toBe("01011112222");
    await owner.post("/api/customers", { name: "김민지", phone: "010-3333-4444" });
    const two = await owner.post("/api/quick-book", { text: "김민지 내일 오후 5시 속눈썹 펌" });
    expect(two.body).toMatchObject({ status: "check", reasons: ["김민지 님이 여러 명이에요"] });
  });

  it("취소·변경 이야기는 다 알아들어도 새 예약으로 확정하지 않는다", async () => {
    const t = testServer();
    const { owner } = await withShop(t);
    const cancel = [
      "박서연 내일 다섯 시 속눈썹 펌 취소해 줘",
      "이수진 모레 두 시 속눈썹 펌 취소됐어",
      "김하늘 내일 오전 11시 속눈썹 펌 캔슬",
      "정하나 내일 오후 1시 속눈썹 펌 못 온대요",
      "정하나 내일 오후 1시 속눈썹 펌 안 오신대",
      "정하나 내일 오후 1시 속눈썹 펌 못 와",
    ];
    const change = [
      "최지우 모레 네 시 속눈썹 펌으로 변경",
      "정하나 모레 다섯 시에서 여섯 시로 속눈썹 펌 옮겨 줘",
      "한소희 모레 오전 11시 속눈썹 펌으로 미뤄 줘",
      "한소희 모레 오전 11시로 속눈썹 펌 당겨 달래",
      "한소희 모레 오전 11시로 속눈썹 펌 바꿔 줘",
    ];
    for (const [list, reason] of [
      [cancel, "예약 취소 이야기 같아요"],
      [change, "예약 변경 이야기 같아요"],
    ] as const) {
      for (const text of list) {
        const r = await owner.post("/api/quick-book", { text });
        expect(r.body, text).toMatchObject({ status: "check", reasons: [reason], reservation: { status: "draft" } });
      }
    }
    // 이름에 '안'이 있거나 평범한 예약은 그대로 바로 넣는다
    for (const text of ["김예안 내일 오후 3시 속눈썹 펌", "안가은 내일 오후 5시 속눈썹 펌", "안온유 모레 오전 10시 속눈썹 펌"]) {
      expect((await owner.post("/api/quick-book", { text })).body.status, text).toBe("booked");
    }
  });

  it("바로 넣은 예약은 15분 안에 고치기로 초안으로 되돌린다", async () => {
    const t = testServer();
    const { owner } = await withShop(t);
    const a = await owner.post("/api/quick-book", { text: "한소희 내일 오전 11시 속눈썹 펌" });
    expect(a.body.status).toBe("booked");
    const back = await owner.post(`/api/quick-book/${a.body.reservation.id}/revert`, {});
    expect(back.body).toMatchObject({ status: "draft", customerName: "한소희" });
    const b = await owner.post("/api/quick-book", { text: "한소희 내일 오후 1시 속눈썹 펌" });
    t.setNow("2026-12-23T05:16:00Z");
    expect((await owner.post(`/api/quick-book/${b.body.reservation.id}/revert`, {})).status).toBe(409);
    // 말로 넣지 않은 예약(직접 넣기)은 되돌리지 못한다
    const manual = await owner.post("/api/reservations", booking({ name: "직접손님", date: "2026-12-26", time: "11:00", serviceName: "상담" }));
    expect((await owner.post(`/api/quick-book/${manual.body.reservation.id}/revert`, {})).status).toBe(409);
  });
});

describe("고객 명단 가져오기", () => {
  it("엑셀식 CSV(EUC-KR)를 읽고, 다시 가져와도 중복이 생기지 않는다", async () => {
    const t = testServer();
    const { owner } = await withShop(t);
    const csv = "고객명,휴대폰번호,메모\n김민지,010-1111-2222,C컬\n박서연,1033334444,\n김민지,01011112222,중복\n이름없음번호,,\n,010-0000-1111,\n";
    const euckr = Buffer.from(new TextEncoder().encode(csv)); // UTF-8로도 시험
    let preview = await owner.post("/api/import/preview", { filename: "list.csv", base64: euckr.toString("base64") });
    expect(preview.status).toBe(200);
    expect(preview.body.rows.map((r: any) => r.status)).toEqual(["new", "new", "duplicate_in_file", "new", "invalid"]);
    expect(preview.body.rows[1].phone).toBe("01033334444");

    const done = await owner.post("/api/import/commit", { rows: preview.body.rows });
    expect(done.body).toEqual({ added: 3, skipped: 0 });

    preview = await owner.post("/api/import/preview", { filename: "list.csv", base64: euckr.toString("base64") });
    expect(preview.body.rows.filter((r: any) => r.status === "new")).toHaveLength(0);

    const pasted = await owner.post("/api/import/preview", { text: "최유리 010-5555-6666 첫방문\n김민지 010-1111-2222" });
    expect(pasted.body.rows.map((r: any) => [r.name, r.status])).toEqual([
      ["최유리", "new"],
      ["김민지", "duplicate_existing"],
    ]);

    const exported = await owner.raw("GET", "/api/export/customers.csv");
    const bytes = new Uint8Array(await exported.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // 엑셀이 한글을 알아보는 BOM
    expect(new TextDecoder().decode(bytes)).toContain("김민지,01011112222");
  });

  it("한글 윈도우(EUC-KR) 파일도 읽는다", async () => {
    const t = testServer();
    const { owner } = await withShop(t);
    // '이름,전화\n김민지,01011112222' 를 EUC-KR로 직접 적은 바이트
    const bytes = Buffer.from([0xc0, 0xcc, 0xb8, 0xa7, 0x2c, 0xc0, 0xfc, 0xc8, 0xad, 0x0a, 0xb1, 0xe8, 0xb9, 0xce, 0xc1, 0xf6, 0x2c, ...Buffer.from("01011112222")]);
    const preview = await owner.post("/api/import/preview", { filename: "고객.csv", base64: bytes.toString("base64") });
    expect(preview.body.rows).toEqual([{ name: "김민지", phone: "01011112222", memo: "", status: "new" }]);
  });

  it("고객을 지우면 지난 예약의 이름과 번호도 지운다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const r = await owner.post("/api/reservations", booking({ phone: "010-1000-2000", menuItemId: menuId(boot, "속눈썹 연장") }));
    expect((await owner.del(`/api/customers/${r.body.reservation.customerId}`)).status).toBe(200);
    const after = (await owner.get(`/api/reservations/${r.body.reservation.id}`)).body;
    expect(after).toMatchObject({ customerName: "삭제된 고객", customerPhone: null, customerId: null });
  });
});

describe("보관 기간", () => {
  it("마지막 예약에서 3년이 지난 고객만 지우고, 최근 고객은 남긴다", async () => {
    const t = testServer();
    const { owner, boot } = await withShop(t);
    const m = menuId(boot, "속눈썹 연장");
    const old = await owner.post("/api/reservations", booking({ name: "오래된손님", phone: "010-1111-0000", date: "2026-12-24", menuItemId: m }));
    await owner.post("/api/reservations", booking({ name: "최근손님", phone: "010-2222-0000", date: "2029-12-01", time: "11:00", menuItemId: m }));
    await owner.post("/api/missed-calls", { phone: "010-3333-0000", send: false });

    t.setNow("2029-12-20T05:00:00Z"); // 첫 예약에서 3년이 아직 안 됐다
    expect(purgeExpired(t.deps)).toBe(0);

    t.setNow("2030-01-10T05:00:00Z"); // 3년 지남
    expect(purgeExpired(t.deps)).toBe(1);
    // 3년이 지나 로그인도 끝났으니 DB를 바로 본다.
    const db = t.deps.db;
    expect(db.prepare("SELECT name FROM customers").all()).toEqual([{ name: "최근손님" }]);
    expect(db.prepare("SELECT customer_name, customer_phone FROM reservations WHERE id = ?").get(old.body.reservation.id)).toEqual({
      customer_name: "삭제된 고객",
      customer_phone: null,
    });
    expect(db.prepare("SELECT COUNT(*) AS n FROM missed_calls").get()).toEqual({ n: 0 });
  });
});
