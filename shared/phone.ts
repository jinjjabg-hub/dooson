// 전화번호 정리. 저장은 숫자만('01012345678'), 표시는 하이픈을 넣는다.

export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  let s = String(input).trim().replace(/[^\d+]/g, "");
  if (s.startsWith("+82")) s = "0" + s.slice(3);
  s = s.replace(/\D/g, "");
  if (s.startsWith("82") && s.length >= 11 && s[2] === "1") s = "0" + s.slice(2);
  if (s.length < 8 || s.length > 12) return null;
  return s;
}

/** 휴대폰 번호(010, 011, 016~019)인가. 문자는 휴대폰에만 보낸다. */
export function isMobile(digits: string | null | undefined): boolean {
  return !!digits && /^01[016789]\d{7,8}$/.test(digits);
}

export function formatPhone(digits: string | null | undefined): string {
  if (!digits) return "";
  const d = digits;
  if (/^01[016789]\d{7,8}$/.test(d)) {
    return d.length === 11 ? `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}` : `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  }
  if (d.startsWith("02")) {
    if (d.length === 9) return `02-${d.slice(2, 5)}-${d.slice(5)}`;
    if (d.length === 10) return `02-${d.slice(2, 6)}-${d.slice(6)}`;
  }
  if (/^050\d/.test(d) && d.length === 12) return `${d.slice(0, 4)}-${d.slice(4, 8)}-${d.slice(8)}`;
  if (/^0\d{2}/.test(d)) {
    if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
    if (d.length === 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  }
  if (/^1[5-9]\d{6}$/.test(d)) return `${d.slice(0, 4)}-${d.slice(4)}`;
  return d;
}
