import { describe, expect, it } from "vitest";
import { DEFAULT_TEMPLATES, renderTemplate, smsBytes, smsCostWon, smsTypeOf } from "../shared/sms.ts";
import { formatPhone, isMobile, normalizePhone } from "../shared/phone.ts";
import {
  addDays,
  addMinutes,
  describeHours,
  formatDateKo,
  formatTimeKo,
  formatTimeKoSpoken,
  localNow,
  rangesOverlap,
  relativeDayKo,
  startOfWeek,
  weekdayOf,
} from "../shared/time.ts";
import { HOURS } from "./fixtures.ts";

describe("문자 길이와 요금", () => {
  it("한글은 2바이트, 영문·숫자는 1바이트로 센다", () => {
    expect(smsBytes("abc123")).toBe(6);
    expect(smsBytes("안녕")).toBe(4);
    expect(smsBytes("[두손] 3시")).toBe(10);
  });

  it("90바이트가 넘으면 장문이다", () => {
    expect(smsTypeOf("가".repeat(45))).toBe("SMS");
    expect(smsTypeOf("가".repeat(46))).toBe("LMS");
    expect(smsCostWon("가".repeat(45))).toBe(18);
    expect(smsCostWon("가".repeat(46))).toBe(45);
  });

  it("기본 부재중 문구는 흔한 샵 이름과 링크로 단문에 들어간다", () => {
    const text = renderTemplate(DEFAULT_TEMPLATES.missedCall, {
      샵이름: "두손뷰티",
      예약링크: "https://dooson.kr/b/ab3k9",
    });
    expect(text).toBe("[두손뷰티] 시술 중이라 전화를 못 받았어요. 예약은 여기서: https://dooson.kr/b/ab3k9");
    expect(smsTypeOf(text)).toBe("SMS");
  });

  it("빈 값은 지우고 공백을 정리한다", () => {
    expect(renderTemplate("[{샵이름}] {고객이름} 님 안녕하세요", { 샵이름: "두손" })).toBe("[두손] 님 안녕하세요");
    expect(renderTemplate("{샵이릅} 안내", { 샵이름: "두손" })).toBe("{샵이릅} 안내");
  });
});

describe("전화번호", () => {
  it("숫자만 남기고 +82를 0으로 바꾼다", () => {
    expect(normalizePhone("010-1234-5678")).toBe("01012345678");
    expect(normalizePhone("+82 10 1234 5678")).toBe("01012345678");
    expect(normalizePhone("")).toBeNull();
  });

  it("휴대폰만 문자 대상으로 본다", () => {
    expect(isMobile("01012345678")).toBe(true);
    expect(isMobile("0212345678")).toBe(false);
    expect(isMobile("15881234")).toBe(false);
  });

  it("읽기 좋게 줄표를 넣는다", () => {
    expect(formatPhone("01012345678")).toBe("010-1234-5678");
    expect(formatPhone("0212345678")).toBe("02-1234-5678");
    expect(formatPhone("0311234567")).toBe("031-123-4567");
    expect(formatPhone("15881234")).toBe("1588-1234");
  });
});

describe("날짜와 시간", () => {
  it("달과 해를 넘겨 날짜를 더한다", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(addMinutes("2026-12-31T23:30", 45)).toBe("2027-01-01T00:15");
  });

  it("요일과 주의 시작(월요일)", () => {
    expect(weekdayOf("2026-12-23")).toBe(3);
    expect(startOfWeek("2026-12-23")).toBe("2026-12-21");
    expect(startOfWeek("2026-12-27")).toBe("2026-12-21");
  });

  it("한국 시간으로 지금을 구한다", () => {
    const now = localNow("Asia/Seoul", new Date("2026-12-23T15:30:00Z"));
    expect(now.dateTime).toBe("2026-12-24T00:30");
    expect(now.weekday).toBe(4);
  });

  it("한국어로 보여 준다", () => {
    expect(formatDateKo("2026-12-24")).toBe("12월 24일 (목)");
    expect(formatTimeKo("15:00")).toBe("오후 3:00");
    expect(formatTimeKo("00:30")).toBe("오전 12:30");
    expect(formatTimeKoSpoken("15:30")).toBe("오후 3시 반");
    expect(formatTimeKoSpoken("10:00")).toBe("오전 10시");
    expect(relativeDayKo("2026-12-24", "2026-12-23")).toBe("내일");
    expect(describeHours(HOURS)).toBe("월~토 10:00-20:00, 일 휴무");
  });

  it("끝 시각은 겹침에 넣지 않는다", () => {
    expect(rangesOverlap("2026-12-24T10:00", "2026-12-24T11:00", "2026-12-24T11:00", "2026-12-24T12:00")).toBe(false);
    expect(rangesOverlap("2026-12-24T10:00", "2026-12-24T11:30", "2026-12-24T11:00", "2026-12-24T12:00")).toBe(true);
  });
});
