import { describe, expect, it } from "vitest";
import { parseInput, type ParseEnv } from "../server/parse/index.ts";
import type { AiExtraction, AiInput, AiResult, Extractor } from "../server/parse/ai.ts";
import { CTX, MENU } from "./fixtures.ts";

class FakeExtractor implements Extractor {
  calls: AiInput[] = [];
  reply: AiResult;
  constructor(reply: AiResult) {
    this.reply = reply;
  }
  async extract(input: AiInput): Promise<AiResult> {
    this.calls.push(input);
    return this.reply;
  }
}

function ai(partial: Partial<AiExtraction>): AiResult {
  return {
    ok: true,
    data: {
      intent: "booking",
      customer_name: null,
      customer_phone: null,
      date: null,
      time: null,
      service: null,
      staff: null,
      memo: null,
      channel: null,
      uncertain: [],
      ...partial,
    },
  };
}

function env(extractor: Extractor | null): ParseEnv {
  return { ...CTX, shopName: "두손뷰티", nowTime: "14:00", menuDetail: MENU, extractor };
}

describe("입력 하나를 예약 초안으로", () => {
  it("규칙으로 다 찾으면 AI를 부르지 않는다", async () => {
    const fake = new FakeExtractor(ai({}));
    const out = await parseInput({ source: "voice", text: "김민지 내일 세 시 속눈썹 연장" }, env(fake));
    expect(fake.calls).toHaveLength(0);
    expect(out.ok && out.draft).toMatchObject({ engine: "rules", channel: "phone", missing: [], unsure: [] });
  });

  it("빠진 칸만 AI 값으로 채우고 규칙이 확실히 찾은 값은 지킨다", async () => {
    const fake = new FakeExtractor(ai({ customer_name: "다른이름", date: "2026-12-30", time: "15:00", service: "속눈썹 연장" }));
    const out = await parseInput({ source: "voice", text: "김민지 내일 세 시 그거" }, env(fake));
    expect(fake.calls).toHaveLength(1);
    expect(out.ok && out.draft).toMatchObject({
      engine: "rules+ai",
      name: "김민지",
      date: "2026-12-24",
      time: "15:00",
      menuItemId: 1,
      missing: [],
    });
  });

  it("AI가 실패해도 규칙 결과는 돌려준다", async () => {
    const fake = new FakeExtractor({ ok: false, reason: "AI 서버에 연결하지 못했어요." });
    const out = await parseInput({ source: "paste", text: "김민지 내일 세 시" }, env(fake));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.draft.name).toBe("김민지");
    expect(out.draft.missing).toEqual(["service"]);
    expect(out.draft.note).toMatch(/AI 확인은 건너뛰었어요/);
    expect(out.draft.channel).toBe("other");
  });

  it("AI가 없으면 규칙만으로 돌려준다", async () => {
    const out = await parseInput({ source: "voice", text: "김민지 내일 세 시" }, env(null));
    expect(out.ok && out.draft.missing).toEqual(["service"]);
  });

  it("캡처는 AI가 있어야 읽는다", async () => {
    const out = await parseInput({ source: "capture", image: { mediaType: "image/jpeg", base64: "AAAA" } }, env(null));
    expect(out.ok).toBe(false);
  });

  it("캡처 결과의 시술 이름을 메뉴에 맞추고 없는 시술은 확인 표시를 한다", async () => {
    const fake = new FakeExtractor(
      ai({ customer_name: "박지수 고객님", date: "2026-12-29", time: "2:00 PM", service: "왁싱", channel: "naver" }),
    );
    const out = await parseInput({ source: "capture", image: { mediaType: "image/png", base64: "AAAA" } }, env(fake));
    expect(out.ok && out.draft).toMatchObject({
      engine: "ai",
      name: "박지수",
      menuItemId: null,
      serviceText: "왁싱",
      channel: "naver",
    });
    expect(out.ok && out.draft.unsure).toContain("service");
  });
});
