// 문자 길이·종류·비용 계산과 문구 틀. 서버(발송)와 웹앱(설정 화면 미리보기)이 같이 쓴다.

export const SMS_MAX_BYTES = 90;
export const LMS_MAX_BYTES = 2000;

/** 솔라피 단가, 부가세 별도 (2026-12-23 확인). 바뀌면 여기만 고친다. */
export const SMS_PRICE_WON = { SMS: 18, LMS: 45 } as const;

export type SmsType = keyof typeof SMS_PRICE_WON;

/** 문자 바이트 수. 통신사 기준(EUC-KR)처럼 영문·숫자·기호는 1바이트, 한글 등은 2바이트로 센다. */
export function smsBytes(text: string): number {
  let n = 0;
  for (const ch of text) n += (ch.codePointAt(0) ?? 0) < 0x80 ? 1 : 2;
  return n;
}

export function smsTypeOf(text: string): SmsType {
  return smsBytes(text) <= SMS_MAX_BYTES ? "SMS" : "LMS";
}

export function smsCostWon(text: string): number {
  return SMS_PRICE_WON[smsTypeOf(text)];
}

export const TEMPLATE_VARS = [
  { key: "샵이름", desc: "샵 이름" },
  { key: "예약링크", desc: "웹 예약 페이지 주소" },
  { key: "매장번호", desc: "매장 전화번호" },
  { key: "고객이름", desc: "고객 이름" },
  { key: "날짜", desc: "예약 날짜, 예: 12/24(목)" },
  { key: "시간", desc: "예약 시간, 예: 오후 3시" },
  { key: "시술", desc: "시술 이름" },
  { key: "기간", desc: "재방문 안내: 지난 기간, 예: 3개월" },
] as const;

export type TemplateVars = Partial<Record<(typeof TEMPLATE_VARS)[number]["key"], string>>;

const KNOWN_VARS: ReadonlySet<string> = new Set(TEMPLATE_VARS.map((v) => v.key));

/** '{샵이름}' 같은 자리를 값으로 바꾼다. 값이 없는 자리는 지우고, 오타처럼 모르는 자리는 그대로 둬서 미리보기에서 보이게 한다. */
export function renderTemplate(template: string, vars: TemplateVars): string {
  return template
    .replace(/\{([가-힣A-Za-z]+)\}/g, (whole, key: string) => {
      if (!KNOWN_VARS.has(key)) return whole;
      return (vars as Record<string, string | undefined>)[key] ?? "";
    })
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** 기본 문구. 샵 이름 4글자, 링크 26자 정도면 단문(90바이트) 안에 들어간다. */
export const DEFAULT_TEMPLATES = {
  missedCall: "[{샵이름}] 시술 중이라 전화를 못 받았어요. 예약은 여기서: {예약링크}",
  reminder: "[{샵이름}] 내일 {시간} {시술} 예약 안내드려요. 변경은 {매장번호}",
  confirm: "[{샵이름}] {날짜} {시간} {시술} 예약이 확정되었어요.",
  followup: "[{샵이름}] {고객이름}님, {시술} 받으신 지 {기간} 지났어요. 예약은 여기서: {예약링크}",
} as const;

export const FOLLOWUP_UNIT_LABEL = { day: "일", week: "주", month: "개월", year: "년" } as const;

/** '3개월', '1년'처럼 문구에 넣는 기간 */
export function followupPeriodText(amount: number, unit: keyof typeof FOLLOWUP_UNIT_LABEL): string {
  return `${amount}${FOLLOWUP_UNIT_LABEL[unit]}`;
}

/**
 * 광고 문자 모양으로 감싼다(정보통신망법): 맨 앞 '(광고)', 끝에 무료 수신거부 안내.
 * 발송과 설정 화면 미리보기가 같은 모양을 쓰도록 여기 둔다.
 */
export function wrapAdMessage(body: string, optout: string): string {
  const b = body.trim();
  return `(광고)${b}\n${optout.trim()}`;
}
