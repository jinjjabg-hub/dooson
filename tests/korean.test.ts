import { describe, expect, it } from "vitest";
import { matchMenu, missingFields, normalizeText, parseBookingText, parseSino, resolveHour } from "../server/parse/korean.ts";
import { CTX, HOURS, MENU, menuName } from "./fixtures.ts";

function parse(text: string) {
  const r = parseBookingText(text, CTX);
  return { ...r, service: menuName(r.menuItemId) };
}

describe("숫자와 글 정리", () => {
  it("한자어 숫자를 읽는다", () => {
    expect(parseSino("오")).toBe(5);
    expect(parseSino("십이")).toBe(12);
    expect(parseSino("이십사")).toBe(24);
    expect(parseSino("삼십")).toBe(30);
    expect(parseSino("십십")).toBeNull();
    expect(parseSino("가")).toBeNull();
  });

  it("전각 숫자와 여러 줄표를 바꾼다", () => {
    expect(normalizeText("１２：３０ 010—1234")).toBe("12:30 010-1234");
  });
});

describe("오전·오후 정하기", () => {
  it("영업시간 안에 드는 쪽을 고른다", () => {
    expect(resolveHour({ hour: 3, minute: 0, period: null }, HOURS, "2026-12-24")).toEqual({ time: "15:00", unsure: false });
    expect(resolveHour({ hour: 11, minute: 30, period: null }, HOURS, "2026-12-24")).toEqual({ time: "11:30", unsure: false });
  });

  it("말한 오전·오후를 따른다", () => {
    expect(resolveHour({ hour: 2, minute: 0, period: "오후" }, HOURS, null).time).toBe("14:00");
    expect(resolveHour({ hour: 12, minute: 0, period: "오전" }, HOURS, null).time).toBe("00:00");
    expect(resolveHour({ hour: 7, minute: 30, period: "저녁" }, HOURS, null).time).toBe("19:30");
  });

  it("영업시간 밖이면 확인 표시를 한다", () => {
    expect(resolveHour({ hour: 8, minute: 0, period: null }, HOURS, "2026-12-24")).toEqual({ time: "08:00", unsure: true });
  });
});

describe("시술 찾기", () => {
  it("이름이나 별칭이 통째로 있으면 확실하다", () => {
    expect(matchMenu("속눈썹 펌", MENU)).toMatchObject({ id: 2, unsure: false });
    expect(matchMenu("리터치", MENU)).toMatchObject({ id: 3, unsure: false });
    expect(matchMenu("피부 관리", MENU)).toMatchObject({ id: 8, unsure: false });
  });

  it("'속눈썹'만 말하면 연장으로 짐작하되 확인 표시를 한다", () => {
    expect(matchMenu("속눈썹", MENU)).toMatchObject({ unsure: true });
  });

  it("긴 이름 안의 짧은 별칭과 다투지 않는다", () => {
    expect(matchMenu("메뉴 : 젤 제거", MENU)).toMatchObject({ id: 7, unsure: false });
  });

  it("없는 시술이면 null", () => {
    expect(matchMenu("왁싱", MENU)).toBeNull();
  });
});

describe("말로 예약", () => {
  const cases: [string, string | null, string | null, string | null, string | null][] = [
    ["김민지 내일 세 시 속눈썹 연장", "김민지", "2026-12-24", "15:00", "속눈썹 연장"],
    ["박서연 12월 28일 오후 2시 반 젤네일", "박서연", "2026-12-28", "14:30", "젤네일"],
    ["이수진님 다음 주 화요일 열한 시 반영구 눈썹", "이수진", "2026-12-29", "11:00", "반영구 눈썹"],
    ["모레 오전 10시 30분 최유리 속눈썹 펌", "최유리", "2026-12-25", "10:30", "속눈썹 펌"],
    ["정하나 토요일 4시 젤 제거", "정하나", "2026-12-26", "16:00", "젤 제거"],
    ["금요일 일곱 시 김지은 고객님 피부관리", "김지은", "2026-12-25", "19:00", "피부관리"],
    ["강다은 1월 5일 11시 아이라인", "강다은", "2027-01-05", "11:00", "반영구 아이라인"],
    ["한소희 오늘 다섯 시 반 젤네일", "한소희", "2026-12-23", "17:30", "젤네일"],
    ["서지현님 28일 두 시 펌", "서지현", "2026-12-28", "14:00", "속눈썹 펌"],
    ["김민지 3일 뒤 두시 펌", "김민지", "2026-12-26", "14:00", "속눈썹 펌"],
    ["김민지 12.24(목) 3시 연장", "김민지", "2026-12-24", "15:00", "속눈썹 연장"],
    ["김민지 1/2 10시 연장", "김민지", "2027-01-02", "10:00", "속눈썹 연장"],
  ];
  it.each(cases)("%s", (text, name, date, time, service) => {
    const r = parse(text);
    expect({ name: r.name, date: r.date, time: r.time, service: r.service }).toEqual({ name, date, time, service });
    expect(r.unsure).toEqual([]);
  });

  it("고쳐 말하면 뒤의 시간을 쓴다", () => {
    expect(parse("김민지 내일 세 시 말고 네 시로 속눈썹 연장").time).toBe("16:00");
  });

  it("'세 시간'은 시각이 아니다", () => {
    expect(parse("김민지 내일 세 시간 걸리는 연장").time).toBeNull();
  });

  it("'시술'의 '시'를 시각으로 읽지 않는다", () => {
    const r = parse("네 시술 받으려고요 김민지 내일 네 시");
    expect(r.time).toBe("16:00");
    expect(r.service).toBeNull();
  });

  it("말로 부른 전화번호를 숫자로 바꾼다", () => {
    const r = parse("공일공 일이삼사 오육칠팔 김하은 내일 두 시 젤네일");
    expect(r.phone).toBe("01012345678");
    expect(r.name).toBe("김하은");
  });

  it("적힌 전화번호를 읽는다", () => {
    expect(parse("윤아름 고객님 12/30 오후 1시 속눈썹 연장 010-2345-6789").phone).toBe("01023456789");
  });

  it("조사가 붙은 이름에서 조사를 뗀다", () => {
    const r = parse("김민지가 내일 세시에 온대 속눈썹");
    expect(r.name).toBe("김민지");
    expect(r.unsure).toContain("service");
    expect(r.memo).toBe("");
  });

  it("성 없는 이름은 확인 표시를 한다", () => {
    const r = parse("민지가 내일 세시에 온대 속눈썹 연장");
    expect(r.name).toBe("민지");
    expect(r.unsure).toContain("name");
  });

  it("직원 이름(호칭 포함)을 고객 이름으로 쓰지 않는다", () => {
    const r = parse("수진쌤한테 김민지 내일 세시 속눈썹 연장");
    expect(r.staffId).toBe(2);
    expect(r.name).toBe("김민지");
  });

  it("고객 이름 속 글자를 직원 이름으로 착각하지 않는다", () => {
    const r = parse("이수진님 내일 두 시 펌");
    expect(r.staffId).toBeNull();
    expect(r.name).toBe("이수진");
  });

  it("예약에 도움이 되는 말은 메모로 남긴다", () => {
    const r = parse("김민지 내일 세 시 연장 C컬 0.15 12미리");
    expect(r.memo).toBe("C컬 0.15 12미리");
  });

  it("예약이 아닌 고객 기록은 memo로 본다", () => {
    const r = parse("민지님 C컬 12미리 왼쪽 눈 예민");
    expect(r.intent).toBe("memo");
  });

  it("취소 이야기는 알려 준다", () => {
    expect(parse("김민지 내일 세 시 연장 취소").note).toMatch(/취소/);
  });

  it("빠진 칸을 알려 준다", () => {
    expect(missingFields({ name: "김민지", date: null, time: "15:00", menuItemId: null })).toEqual(["date", "service"]);
  });
});

describe("붙여넣기", () => {
  it("네이버 예약 알림", () => {
    const r = parse(
      [
        "[네이버 예약] 새 예약이 접수되었습니다.",
        "예약자명 : 홍길동",
        "연락처 : 010-9876-5432",
        "이용일시 : 2026.12.26.(토) 오후 3:00~오후 4:00",
        "상품명 : 속눈썹 펌",
        "요청사항 : 처음이에요",
      ].join("\n"),
    );
    expect(r).toMatchObject({
      format: "labeled",
      name: "홍길동",
      phone: "01098765432",
      date: "2026-12-26",
      time: "15:00",
      service: "속눈썹 펌",
      channel: "naver",
      memo: "처음이에요",
    });
    expect(r.unsure).toEqual([]);
  });

  it("라벨 글의 짧은 별칭이 긴 메뉴 이름과 다투지 않는다", () => {
    const r = parse("예약자 : 최수아님 / 예약일시 : 12월 27일 11:30 / 메뉴 : 젤 제거");
    expect(r).toMatchObject({ name: "최수아", date: "2026-12-27", time: "11:30", service: "젤 제거" });
    expect(r.unsure).toEqual([]);
  });

  it("머리말 뒤 같은 줄의 라벨과 라벨 없는 번호", () => {
    const r = parse(["[네이버 예약] 예약자: 강예린 / 010-5555-0166", "이용일시: 2026.12.29.(화) 오전 11:00", "상품: 속눈썹 펌"].join("\n"));
    expect(r).toMatchObject({
      format: "labeled",
      name: "강예린",
      phone: "01055550166",
      date: "2026-12-29",
      time: "11:00",
      service: "속눈썹 펌",
      channel: "naver",
    });
    expect(r.unsure).toEqual([]);
  });

  it("카카오 예약 알림: 한 줄에 라벨 여러 개", () => {
    const r = parse("[카카오톡 예약하기] 이름 : 강예린, 전화번호 : 010-5555-0166, 예약일시 : 12월 29일 오전 11시, 시술 : 속눈썹 펌");
    expect(r).toMatchObject({
      format: "labeled",
      name: "강예린",
      phone: "01055550166",
      date: "2026-12-29",
      time: "11:00",
      service: "속눈썹 펌",
      channel: "kakao",
    });
  });

  it("문자: 라벨은 이름·번호만, 날짜는 문장에서", () => {
    const r = parse(["[Web발신]", "성함: 강예린님", "연락처: 01055550166", "12월 29일 화요일 오전 11시 속눈썹 펌 예약 부탁드려요"].join("\n"));
    expect(r).toMatchObject({ name: "강예린", phone: "01055550166", date: "2026-12-29", time: "11:00", service: "속눈썹 펌" });
  });

  it("라벨 낱말은 이름이 되지 않는다", () => {
    const r = parse("예약자: 강예린 / 010-5555-0166");
    expect(r).toMatchObject({ name: "강예린", phone: "01055550166" });
    expect(r.memo).toBe("");
    // 이름 칸이 비어 있어도 라벨을 이름으로 쓰지 않는다
    const empty = parse("[네이버 예약] 예약자: / 연락처: 010-5555-0166\n이용일시: 12월 29일 오전 11시");
    expect(empty.name).not.toBe("예약자");
    expect(empty.name).not.toBe("연락처");
  });

  it("카카오톡 PC 대화: 마지막에 정한 시간을 쓴다", () => {
    const r = parse(
      [
        "[김민지] [오후 2:31] 안녕하세요 내일 속눈썹 연장 가능할까요?",
        "[두손뷰티] [오후 2:33] 네 내일 3시 가능해요",
        "[김민지] [오후 2:34] 4시는 안될까요? 원장님한테 받고 싶어요",
        "[두손뷰티] [오후 2:35] 네 4시로 잡아드릴게요",
      ].join("\n"),
    );
    expect(r).toMatchObject({
      format: "kakao",
      name: "김민지",
      date: "2026-12-24",
      time: "16:00",
      service: "속눈썹 연장",
      channel: "kakao",
      staffId: 1,
    });
  });

  it("카카오톡 모바일 대화", () => {
    const r = parse(
      [
        "2026년 12월 23일 오후 2:31, 박지수 : 다음주 화요일 2시에 젤네일 되나요?",
        "2026년 12월 23일 오후 2:40, 두손뷰티 : 네 가능해요 연락처 남겨주세요",
        "2026년 12월 23일 오후 2:41, 박지수 : 010-1111-2222 입니다",
      ].join("\n"),
    );
    expect(r).toMatchObject({
      format: "kakao",
      name: "박지수",
      date: "2026-12-29",
      time: "14:00",
      service: "젤네일",
      phone: "01011112222",
    });
  });
});
