import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SolapiSms } from "../server/sms/index.ts";

describe("솔라피 발송", () => {
  it("HMAC 서명을 붙여 send-many/fast로 보낸다", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ groupInfo: { groupId: "G4V2026" }, failedMessageList: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    const sms = new SolapiSms("KEY123", "SECRET456", fakeFetch);
    const res = await sms.send({ to: "01012345678", from: "0212345678", text: "안녕하세요" });
    expect(res).toEqual({ ok: true, providerId: "G4V2026" });
    expect(calls[0].url).toBe("https://api.solapi.com/messages/v4/send-many/fast");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ messages: [{ to: "01012345678", from: "0212345678", text: "안녕하세요" }] });

    const auth = (calls[0].init.headers as Record<string, string>).Authorization;
    const m = /^HMAC-SHA256 apiKey=KEY123, date=(.+), salt=([0-9a-f]{32}), signature=([0-9a-f]{64})$/.exec(auth);
    expect(m).not.toBeNull();
    const [, date, salt, signature] = m!;
    expect(signature).toBe(createHmac("sha256", "SECRET456").update(date + salt).digest("hex"));
  });

  it("실패 목록이나 오류 응답을 문구로 돌려준다", async () => {
    const failed = new SolapiSms("k", "s", (async () =>
      new Response(JSON.stringify({ groupInfo: {}, failedMessageList: [{ statusCode: "1062", statusMessage: "발신번호 미등록" }] }), { status: 200 })) as unknown as typeof fetch);
    expect(await failed.send({ to: "01012345678", from: "0212345678", text: "x" })).toEqual({ ok: false, error: "문자 발송 실패: 발신번호 미등록 (1062)" });

    const denied = new SolapiSms("k", "s", (async () =>
      new Response(JSON.stringify({ errorCode: "InvalidAPIKey", errorMessage: "API 키가 올바르지 않습니다" }), { status: 403 })) as unknown as typeof fetch);
    expect(await denied.send({ to: "01012345678", from: "0212345678", text: "x" })).toEqual({ ok: false, error: "문자 발송 실패: API 키가 올바르지 않습니다" });
  });
});
