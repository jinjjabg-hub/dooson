// 화면에 보이는 날짜·시간·번호·금액 모양.

import { formatPhone, normalizePhone } from "../../../shared/phone.ts";
import { formatDateKo, formatTimeKo, relativeDayKo, splitDateTime } from "../../../shared/time.ts";

export function timeKo(dateTime: string | null): string {
  return dateTime ? formatTimeKo(splitDateTime(dateTime).time) : "";
}

/** '오후', '3:00' 으로 나눠서 (목록에서 크게 보일 때) */
export function timeParts(dateTime: string): { ampm: string; hm: string } {
  const [ampm, hm] = formatTimeKo(splitDateTime(dateTime).time).split(" ");
  return { ampm, hm };
}

/** '내일 · 12월 24일 (목)' */
export function dateKo(date: string, today: string): string {
  const rel = relativeDayKo(date, today);
  return rel ? `${rel} · ${formatDateKo(date)}` : formatDateKo(date);
}

export function durationKo(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m}분`;
  return m ? `${h}시간 ${m}분` : `${h}시간`;
}

export function won(n: number | null | undefined): string {
  return n == null ? "" : `${n.toLocaleString("ko-KR")}원`;
}

export function phoneKo(p: string | null | undefined): string {
  return formatPhone(normalizePhone(p ?? "") ?? p ?? "");
}

/** ISO 시각 → '12월 1일' 또는 '오늘 오후 2:05' */
export function agoKo(iso: string, today: string, tz: string): string {
  const local = new Intl.DateTimeFormat("sv-SE", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .format(new Date(iso))
    .replace(" ", "T");
  const { date, time } = splitDateTime(local);
  const rel = relativeDayKo(date, today);
  if (rel === "오늘" || rel === "어제") return `${rel} ${formatTimeKo(time)}`;
  const [, m, d] = date.split("-").map(Number);
  return `${m}월 ${d}일`;
}

export function initial(name: string | null | undefined): string {
  const s = (name ?? "").trim();
  return s ? s.slice(0, 1) : "?";
}
